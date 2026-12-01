import { requireApiKey, parseJsonResponse, LOCALE_NAMES, AI_MODEL } from './client.js';
import { detectReviewSentiment, REVIEW_REPLY_MAX_TOKENS, type ReviewSentiment, type ReviewTone } from '#core/ai.js';
import { catalog } from '#core/lang.js';
import type { FixClaim, FixEvidence } from './review-evidence.js';

// Output framing only. The prompt text below stays Korean: the reply language is chosen by the `language` param.
const M = catalog(
  {
    note: '이 답변은 AI가 생성한 초안입니다. 게시 전 반드시 검토하세요.',
    header: '💬 AI 리뷰 답변 초안\n',
    suggested: (tone: string, language: string) => `─── 제안 답변 (${tone} / ${language}) ───`,
    approval: '게시 요청이 있으면 원래 스토어에서 해당 리뷰의 미리보기를 보여주고 명시 승인을 받으세요.',
    evidenceHeader: '─── 수정 근거 ───',
    claim: {
      none: '허용한 표현: 수정 · 일정 언급 없음',
      rolling_out: '허용한 표현: 수정이 든 버전이 순차 배포 중',
      shipped: '허용한 표현: 수정이 든 버전이 배포됨 (해결 단정은 아님)',
      reviewer_has_fix: '허용한 표현: 다시 살펴보겠다는 안내 (업데이트로 해결된다고 쓰지 않음)',
    } satisfies Record<FixClaim, string>,
    observed: (text: string) => `스토어 확인: ${text}`,
    attested: (fixedIn: string) => `사용자 진술(확인 안 됨): 수정이 ${fixedIn}에 들어 있음`,
  },
  {
    note: 'This reply is an AI-generated draft. You must review it before posting.',
    header: '💬 AI review reply draft\n',
    suggested: (tone: string, language: string) => `─── Suggested reply (${tone} / ${language}) ───`,
    approval: 'If asked to post it, show a preview of that review from the original store and get explicit approval.',
    evidenceHeader: '─── Fix evidence ───',
    claim: {
      none: 'Allowed wording: no mention of a fix or a timeline',
      rolling_out: 'Allowed wording: the version with the fix is rolling out',
      shipped: 'Allowed wording: the version with the fix has shipped (not that the problem is solved)',
      reviewer_has_fix: 'Allowed wording: say you will look into it again (not that updating fixes it)',
    },
    observed: (text: string) => `Store check: ${text}`,
    attested: (fixedIn: string) => `User-stated, not verified: the fix is in ${fixedIn}`,
  },
);

export interface ReviewReplyResult {
  suggested: string;
  tone: string;
  language: string;
  note: string;
  evidence?: FixEvidence;
}

const TONE_GUIDES: Record<string, string> = {
  friendly:     '친근하고 따뜻하게. 이모지 1~2개 사용. 감사 인사로 시작.',
  professional: '정중하고 공식적으로. 문제를 인정하고 해결책을 제시.',
  empathetic:   '공감을 먼저 표현. 불편을 충분히 인정한 후 해결 의지를 보여줌.',
  brief:        '2~3문장으로 간결하게. 핵심 응답만.',
} satisfies Record<ReviewTone, string>;

const SENTIMENT_PROMPTS: Record<string, string> = {
  positive:        '긍정적인 리뷰입니다. 감사 인사와 함께 앞으로도 좋은 경험을 제공하겠다는 의지를 표현하세요.',
  negative:        '부정적인 리뷰입니다. 먼저 불편을 사과하고, 문제 해결 의지를 보여주세요. 가능하면 지원 채널로 유도하세요.',
  neutral:         '중립적인 리뷰입니다. 피드백에 감사하고 개선 노력을 약속하세요.',
  bug_report:      '버그 리포트입니다. 제보에 감사하고 살펴보겠다고 알리세요. 수정했다거나 언제 고쳐진다고는 쓰지 마세요.',
  feature_request: '기능 요청입니다. 피드백에 감사하고, 검토하겠다고 약속하세요.',
} satisfies Record<ReviewSentiment, string>;

/**
 * 스토어에서 확인한 근거에 따라 수정에 대해 말해도 되는 범위. 감정 지침보다 뒤에 붙여 우선하게 한다 —
 * 근거가 없으면 부정 · 버그 리뷰 어느 쪽이든 수정을 약속하지 않는다.
 */
function claimPrompt(evidence: FixEvidence | undefined): string {
  if (!evidence) return NO_FIX_CLAIM;
  // Play 의 versionCode 는 사용자가 보지 못하는 내부 번호라 답글에는 "최신 버전"으로 쓰게 한다.
  const v = evidence.store === 'playstore' ? '최신 버전' : evidence.fixedIn;
  switch (evidence.claim) {
    case 'shipped':
      return `수정이 든 버전(${v})이 스토어에 배포됐습니다. 그 버전에 수정이 포함됐다고 알리고 업데이트를 권해도 됩니다. 이 사용자의 문제가 해결됐다고 단정하지는 마세요.`;
    case 'rolling_out':
      return `수정이 든 버전(${v})이 순차 배포 중입니다. 그 버전에 수정이 포함돼 순차적으로 배포되고 있다고까지만 쓰고, 해결됐다고 단정하지 마세요.`;
    case 'reviewer_has_fix':
      return `리뷰어는 이미 수정이 든 버전(${v}) 이상을 쓰고 있습니다. 업데이트하면 해결된다고 쓰지 말고, 문제를 다시 살펴보겠다고 하세요.`;
    default:
      return NO_FIX_CLAIM;
  }
}

const NO_FIX_CLAIM = '수정이 배포됐다는 근거가 없습니다. 수정했다거나 언제 고쳐진다고 쓰지 마세요.';

/** 근거가 있으면 버그 리포트 지침에서 "수정 · 일정을 쓰지 말라"는 문장을 빼고 근거 지침에 맡긴다 — 둘이 부딪치지 않게. */
const BUG_REPORT_WITH_EVIDENCE = '버그 리포트입니다. 제보에 감사하세요.';

export async function generateReviewReply(opts: {
  reviewText: string;
  rating?: number;
  appName?: string;
  tone?: string;
  language?: string;
  developerName?: string;
  /** 도구가 스토어에서 확인한 수정 근거 (review-evidence.ts). 없으면 수정에 대해 말하지 않는다. */
  evidence?: FixEvidence;
}): Promise<ReviewReplyResult> {
  const client = await requireApiKey();
  const { reviewText, rating, appName = '앱', tone = 'friendly', language = 'ko', developerName } = opts;

  const sentiment = detectReviewSentiment(reviewText);
  const sentimentGuide = SENTIMENT_PROMPTS[sentiment] ?? SENTIMENT_PROMPTS.neutral;
  // 근거 지침은 감정과 상관없이 늘 붙인다 — 부정 리뷰 · professional 톤도 근거 없이 "고쳤다"고 쓰지 않게.
  const baseGuide = opts.evidence && sentiment === 'bug_report' ? BUG_REPORT_WITH_EVIDENCE : sentimentGuide;
  const guidance = `${baseGuide} ${claimPrompt(opts.evidence)}`;
  const langName = LOCALE_NAMES[language] ?? language;

  const response = await client.messages.create({
    model: AI_MODEL,
    max_tokens: REVIEW_REPLY_MAX_TOKENS,
    system: `앱 개발자를 대신해 스토어 리뷰에 답변하는 전문가입니다. ${langName}로 150자 이내로 답변하세요. ${TONE_GUIDES[tone] ?? TONE_GUIDES.friendly} 개발자 이름: ${developerName ?? '개발팀'}`,
    messages: [{
      role: 'user',
      content: `앱: ${appName}\n${rating !== undefined ? `별점: ${'★'.repeat(rating)}${'☆'.repeat(5 - rating)} (${rating}/5)\n` : ''}리뷰: "${reviewText}"\n\n지침: ${guidance}\n\nJSON으로만 응답: { "reply": "답변 텍스트" }`,
    }],
  });

  const text = response.content[0].type === 'text' ? response.content[0].text : '';
  const parsed = parseJsonResponse<{ reply: string }>(text);

  return {
    suggested: parsed.reply,
    tone,
    language,
    note: M().note,
    ...(opts.evidence ? { evidence: opts.evidence } : {}),
  };
}

export function formatReviewReply(result: ReviewReplyResult): string {
  return [
    M().header,
    M().suggested(result.tone, result.language),
    result.suggested,
    '',
    `⚠ ${result.note}`,
    ...(result.evidence ? [
      '',
      M().evidenceHeader,
      M().claim[result.evidence.claim],
      M().observed(result.evidence.observed),
      M().attested(result.evidence.fixedIn),
    ] : []),
    '',
    M().approval,
  ].join('\n');
}
