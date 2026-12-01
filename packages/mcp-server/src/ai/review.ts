import { requireApiKey, parseJsonResponse, LOCALE_NAMES, AI_MODEL } from './client.js';
import { detectReviewSentiment, REVIEW_REPLY_MAX_TOKENS, type ReviewSentiment, type ReviewTone } from '#core/ai.js';
import { catalog } from '#core/lang.js';

// Output framing only. The prompt text below stays Korean: the reply language is chosen by the `language` param.
const M = catalog(
  {
    note: '이 답변은 AI가 생성한 초안입니다. 게시 전 반드시 검토하세요.',
    header: '💬 AI 리뷰 답변 초안\n',
    suggested: (tone: string, language: string) => `─── 제안 답변 (${tone} / ${language}) ───`,
    approval: '게시 요청이 있으면 원래 스토어에서 해당 리뷰의 미리보기를 보여주고 명시 승인을 받으세요.',
  },
  {
    note: 'This reply is an AI-generated draft. You must review it before posting.',
    header: '💬 AI review reply draft\n',
    suggested: (tone: string, language: string) => `─── Suggested reply (${tone} / ${language}) ───`,
    approval: 'If asked to post it, show a preview of that review from the original store and get explicit approval.',
  },
);

export interface ReviewReplyResult {
  suggested: string;
  tone: string;
  language: string;
  note: string;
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

export async function generateReviewReply(opts: {
  reviewText: string;
  rating?: number;
  appName?: string;
  tone?: string;
  language?: string;
  developerName?: string;
}): Promise<ReviewReplyResult> {
  const client = await requireApiKey();
  const { reviewText, rating, appName = '앱', tone = 'friendly', language = 'ko', developerName } = opts;

  const sentiment = detectReviewSentiment(reviewText);
  const langName = LOCALE_NAMES[language] ?? language;

  const response = await client.messages.create({
    model: AI_MODEL,
    max_tokens: REVIEW_REPLY_MAX_TOKENS,
    system: `앱 개발자를 대신해 스토어 리뷰에 답변하는 전문가입니다. ${langName}로 150자 이내로 답변하세요. ${TONE_GUIDES[tone] ?? TONE_GUIDES.friendly} 개발자 이름: ${developerName ?? '개발팀'}`,
    messages: [{
      role: 'user',
      content: `앱: ${appName}\n${rating !== undefined ? `별점: ${'★'.repeat(rating)}${'☆'.repeat(5 - rating)} (${rating}/5)\n` : ''}리뷰: "${reviewText}"\n\n지침: ${SENTIMENT_PROMPTS[sentiment] ?? SENTIMENT_PROMPTS.neutral}\n\nJSON으로만 응답: { "reply": "답변 텍스트" }`,
    }],
  });

  const text = response.content[0].type === 'text' ? response.content[0].text : '';
  const parsed = parseJsonResponse<{ reply: string }>(text);

  return {
    suggested: parsed.reply,
    tone,
    language,
    note: M().note,
  };
}

export function formatReviewReply(result: ReviewReplyResult): string {
  return [
    M().header,
    M().suggested(result.tone, result.language),
    result.suggested,
    '',
    `⚠ ${result.note}`,
    '',
    M().approval,
  ].join('\n');
}
