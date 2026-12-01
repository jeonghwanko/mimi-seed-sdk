import { requireApiKey, parseJsonResponse, LOCALE_NAMES, AI_MODEL } from './client.js';
import { RELEASE_NOTES_MAX_TOKENS, RELEASE_NOTE_TONES, type ReleaseNoteTone } from '#core/ai.js';
import { catalog } from '#core/lang.js';

// Output framing only. The prompt text below stays Korean on purpose (the MCP generator is Korean-first; see #core/ai.js).
const M = catalog(
  {
    toneLabels: { concise: '간결한 버전', detailed: '상세 버전', marketing: '마케팅 버전' } satisfies Record<ReleaseNoteTone, string>,
    header: (n: number) => `🤖 AI 릴리즈 노트 생성 완료 (커밋 ${n}개 분석)\n`,
    truncated: (used: number, given: number) =>
      `⚠ 받은 커밋 ${given}개 중 앞 ${used}개만 분석했습니다. 나머지 ${given - used}개는 이 초안에 반영되지 않았습니다.\n`,
    localized: '─── 다국어 ───',
  },
  {
    toneLabels: { concise: 'Concise', detailed: 'Detailed', marketing: 'Marketing' },
    header: (n: number) => `🤖 AI release notes generated (${n} commits analyzed)\n`,
    truncated: (used: number, given: number) =>
      `⚠ Only the first ${used} of ${given} commits were analyzed. The other ${given - used} are not reflected in this draft.\n`,
    localized: '─── Localized ───',
  },
);

/** 프롬프트에 넣는 커밋 상한. 넘으면 앞쪽(호출자가 준 순서)만 쓰고, 결과에 잘렸다고 표시한다. */
export const MAX_RELEASE_NOTE_COMMITS = 50;

export interface CommitEntry {
  hash?: string;
  message: string;
  author?: string;
  date?: string;
}

export interface ReleaseNotesTone {
  name: string;
  text: string;
}

export interface GeneratedReleaseNotes {
  tones: ReleaseNotesTone[];
  localized: Record<string, string>;
  rawCommitsUsed: number;
  /** 호출자가 넘긴 커밋 수. `rawCommitsUsed` 보다 크면 잘린 것이다 (없으면 잘리지 않은 것으로 본다). */
  rawCommitsGiven?: number;
}

const TONE_DESCRIPTIONS: Record<string, string> = {
  concise: '간결한 버전 (3줄 이내, 불릿 포인트, 사용자 혜택 중심)',
  detailed: '상세 버전 (주요 변경사항 5~8개, 불릿 포인트, 구체적 기능 설명)',
  marketing: '마케팅 버전 (감탄사 포함, 가치 제안 강조, 업데이트를 기대하게 만드는 톤)',
} satisfies Record<ReleaseNoteTone, string>;

function commitsToText(commits: CommitEntry[]): string {
  return commits
    .map((c) => {
      const meta = [c.author, c.date?.slice(0, 10)].filter(Boolean).join(', ');
      return `- ${c.message}${meta ? ` (${meta})` : ''}`;
    })
    .join('\n');
}

export async function generateReleaseNotesFromCommits(
  commits: CommitEntry[],
  opts: { appName?: string; tones?: string[]; locales?: string[]; maxTokens?: number } = {},
): Promise<GeneratedReleaseNotes> {
  const client = await requireApiKey();
  const { appName = '앱', tones = [...RELEASE_NOTE_TONES], locales = [], maxTokens = RELEASE_NOTES_MAX_TOKENS } = opts;

  const usedCommits = commits.slice(0, MAX_RELEASE_NOTE_COMMITS);
  const commitsText = commitsToText(usedCommits);
  const localeList = locales.length > 0
    ? locales.map((l) => `"${l}": "${LOCALE_NAMES[l] ?? l}로 번역된 간결한 버전"`).join(',\n    ')
    : '';

  const prompt = `다음은 "${appName}" 앱의 git 커밋 내역입니다.
사용자 친화적인 릴리즈 노트를 작성해주세요. 기술 용어 대신 사용자 경험 위주로 서술하세요.

커밋 내역:
${commitsText}

다음 JSON 형식으로 응답하세요 (한국어 기본):
{
  "tones": [
    ${tones.map((t) => `{ "name": "${t}", "text": "${TONE_DESCRIPTIONS[t] ?? t}" }`).join(',\n    ')}
  ]${localeList ? `,\n  "localized": {\n    ${localeList}\n  }` : ''}
}

각 tone의 "text" 필드에 실제 릴리즈 노트 내용을 채워주세요.`;

  const response = await client.messages.create({
    model: AI_MODEL,
    max_tokens: maxTokens,
    system: '앱 스토어 릴리즈 노트 전문 카피라이터입니다. 커밋 내역을 사용자 친화적인 언어로 변환합니다. 항상 유효한 JSON으로만 응답하세요.',
    messages: [{ role: 'user', content: prompt }],
  });

  const text = response.content[0].type === 'text' ? response.content[0].text : '';
  const parsed = parseJsonResponse<{ tones?: ReleaseNotesTone[]; localized?: Record<string, string> }>(text);

  return {
    tones: parsed.tones ?? [],
    localized: parsed.localized ?? {},
    rawCommitsUsed: usedCommits.length,
    rawCommitsGiven: commits.length,
  };
}

export function formatGeneratedNotes(result: GeneratedReleaseNotes): string {
  const toneLabels: Record<string, string> = M().toneLabels;
  const lines: string[] = [M().header(result.rawCommitsUsed)];
  const given = result.rawCommitsGiven ?? result.rawCommitsUsed;
  if (given > result.rawCommitsUsed) lines.push(M().truncated(result.rawCommitsUsed, given));

  for (const tone of result.tones) {
    lines.push(`─── ${toneLabels[tone.name] ?? tone.name} ───`);
    lines.push(tone.text);
    lines.push('');
  }

  if (Object.keys(result.localized).length > 0) {
    lines.push(M().localized);
    for (const [locale, text] of Object.entries(result.localized)) {
      lines.push(`[${locale}]`);
      lines.push(text);
      lines.push('');
    }
  }

  return lines.join('\n');
}
