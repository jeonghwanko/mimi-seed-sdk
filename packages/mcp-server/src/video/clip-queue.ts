import { z } from 'zod';
import { sanitizeExternalText } from './providers.js';
import { clipMessages as M } from './clip-messages.js';

export const QUEUE_ORIGIN = 'https://queue.fal.run';

export function apiKey(): string {
  const value = process.env.FAL_KEY?.trim();
  if (!value) throw new Error(M().envRequired);
  return value;
}

/** fal 이 돌려준 큐 URL 만 키와 함께 호출한다. */
export function assertQueueUrl(value: string): URL {
  const url = new URL(value);
  if (url.origin !== QUEUE_ORIGIN) throw new Error(M().badQueueUrl(sanitizeExternalText(value, 200)));
  return url;
}

export const queueStatus = z.object({
  status: z.string().optional(),
  request_id: z.string().optional(),
  status_url: z.string().optional(),
  response_url: z.string().optional(),
  error: z.string().nullish(),
  error_type: z.string().nullish(),
});

export async function readBody(response: Response): Promise<{ text: string; json: unknown }> {
  const text = await response.text();
  try {
    return { text, json: JSON.parse(text) as unknown };
  } catch {
    // 오류 응답은 HTML·평문일 수 있다 — 본문 텍스트로 메시지를 만들고 JSON 형식 검사는 호출부가 한다.
    return { text, json: undefined };
  }
}
