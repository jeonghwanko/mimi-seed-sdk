import type { ToolRegistrar } from '../lib/tool-registrar.js';
import { z } from 'zod';
import { generateReleaseNotesFromCommits, formatGeneratedNotes } from '../ai/notes.js';
import { generateReviewReply, formatReviewReply } from '../ai/review.js';
import { errorResult, textResult } from '../lib/mcp-response.js';
import { androidPackageName } from '../lib/package-name.js';
import { checkAppStoreFix, checkPlayFix } from '../ai/review-evidence.js';
import { appStorePlatformSchema } from '../appstore/release-target.js';
import { catalog } from '#core/lang.js';

const E = catalog(
  {
    oneStore: 'fixedInVersionCode(Play)와 fixedInVersion(App Store) 중 하나만 주세요 — 리뷰는 한 스토어에 속합니다.',
    playPair: 'Play 수정 근거는 packageName 과 fixedInVersionCode 를 함께 주세요. reviewVersionCode 는 fixedInVersionCode 와 같이 씁니다.',
    applePair: 'App Store 수정 근거는 appId 와 fixedInVersion 을 함께 주세요. appStorePlatform 은 fixedInVersion 과 같이 씁니다.',
  },
  {
    oneStore: 'Pass only one of fixedInVersionCode (Play) and fixedInVersion (App Store) — a review belongs to one store.',
    playPair: 'Play fix evidence needs both packageName and fixedInVersionCode. reviewVersionCode goes with fixedInVersionCode.',
    applePair: 'App Store fix evidence needs both appId and fixedInVersion. appStorePlatform goes with fixedInVersion.',
  },
);

export function registerAiTools(server: ToolRegistrar) {
  server.tool(
    'generate_release_notes_from_commits',
    [
      'git 커밋 내역을 받아 Claude AI로 앱 스토어용 릴리즈 노트를 생성합니다.',
      '3가지 톤(간결/상세/마케팅)과 다국어 버전을 동시에 생성합니다.',
      'ANTHROPIC_API_KEY 환경변수가 필요합니다.',
      'commits: [{ message, author?, date? }] 형태로 전달하세요. 앞에서부터 최대 50개만 분석하며, 넘으면 결과에 잘렸다고 표시합니다.',
      'locales: 다국어 생성할 로케일 배열 (예: ["ko", "en-US", "ja"])',
      '초안을 반환합니다. 적용 요청은 대상 스토어와 버전, 문안을 확인하고 승인받은 뒤 처리합니다.',
    ].join(' '),
    {
      commits: z.array(z.object({
        message: z.string(),
        hash: z.string().optional(),
        author: z.string().optional(),
        date: z.string().optional(),
      })).describe('git 커밋 배열'),
      appName: z.string().optional().describe('앱 이름 (프롬프트 맥락용)'),
      locales: z.array(z.string()).optional().describe('다국어 로케일 목록 (예: ["ko", "en-US", "ja"])'),
    },
    async ({ commits, appName, locales }) => {
      const result = await generateReleaseNotesFromCommits(commits, {
        appName,
        locales: locales ?? [],
      });
      const text = formatGeneratedNotes(result);
      return textResult(text);
    },
  );

  server.tool(
    'generate_review_reply',
    [
      'Play Store / App Store 리뷰에 대한 AI 답변 초안을 생성합니다.',
      'ANTHROPIC_API_KEY 환경변수가 필요합니다.',
      'tone: friendly(친근) / professional(정중) / empathetic(공감) / brief(간결) — 기본: friendly',
      'language: ko / en / ja / zh 등 — 기본: ko',
      '⚠ 생성된 답변은 초안입니다. 게시 전 반드시 검토하세요.',
      '게시 요청은 해당 리뷰가 속한 스토어에서 미리보기와 명시 승인을 거쳐 처리합니다.',
      '수정 버전을 주면(Play: packageName + fixedInVersionCode, App Store: appId + fixedInVersion) 스토어에서 그 버전의 배포 상태를 직접 확인하고, 확인된 만큼만 수정에 대해 쓰게 합니다. 주지 않으면 수정 · 일정을 언급하지 않습니다.',
    ].join(' '),
    {
      reviewText: z.string().describe('리뷰 원문'),
      rating: z.number().min(1).max(5).optional().describe('별점 (1~5)'),
      appName: z.string().optional().describe('앱 이름'),
      tone: z.enum(['friendly', 'professional', 'empathetic', 'brief']).optional().describe('답변 톤'),
      language: z.string().optional().describe('답변 언어 코드 (기본: ko)'),
      developerName: z.string().optional().describe('개발자/팀 이름'),
      packageName: androidPackageName.optional().describe('Play 리뷰일 때 패키지명. fixedInVersionCode 와 함께 씁니다.'),
      fixedInVersionCode: z.coerce.number().int().positive().optional().describe('수정이 들어간 Play versionCode (사용자 진술). 도구가 프로덕션 트랙 배포 여부를 확인합니다.'),
      reviewVersionCode: z.coerce.number().int().positive().optional().describe('리뷰를 쓴 빌드의 versionCode (playstore_list_reviews 의 appVersionCode).'),
      appId: z.string().trim().min(1).optional().describe('App Store 리뷰일 때 앱 ID. fixedInVersion 과 함께 씁니다.'),
      fixedInVersion: z.string().trim().min(1).optional().describe('수정이 들어간 App Store 버전명 (사용자 진술, 예: 1.4.9). 도구가 판매 중인지 확인합니다.'),
      appStorePlatform: appStorePlatformSchema.optional().describe('같은 버전명이 여러 Apple 플랫폼에 있을 때 확인할 플랫폼.'),
    },
    async ({ reviewText, rating, appName, tone, language, developerName, packageName, fixedInVersionCode, reviewVersionCode, appId, fixedInVersion, appStorePlatform }) => {
      const play = fixedInVersionCode !== undefined;
      const apple = fixedInVersion !== undefined;
      if (play && apple) return errorResult(E().oneStore);
      // 짝이 맞지 않는 인자는 조용히 무시하지 않는다 — 근거 없이 생성되면 호출자는 확인된 줄 안다.
      if (play !== !!packageName || (reviewVersionCode !== undefined && !play)) return errorResult(E().playPair);
      if (apple !== !!appId || (appStorePlatform && !apple)) return errorResult(E().applePair);
      const evidence = play ? await checkPlayFix(packageName!, fixedInVersionCode, reviewVersionCode)
        : apple ? await checkAppStoreFix(appId!, fixedInVersion, appStorePlatform)
        : undefined;
      const result = await generateReviewReply({
        reviewText,
        rating,
        appName,
        tone: tone ?? 'friendly',
        language: language ?? 'ko',
        developerName,
        evidence,
      });
      const text = formatReviewReply(result);
      return textResult(text);
    },
  );
}
