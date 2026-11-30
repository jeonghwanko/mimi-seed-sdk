import { catalog } from '#core/lang.js';

const M = catalog(
  {
    http: (status: number, body: string) => `원스토어 API 오류 (HTTP ${status}): ${body}`,
    token: (detail: string) => `원스토어 액세스 토큰을 발급받지 못했습니다: ${detail}`,
    expired: '원스토어 액세스 토큰이 만료되었습니다. 재시도합니다.',
  },
  {
    http: (status: number, body: string) => `ONE store API error (HTTP ${status}): ${body}`,
    token: (detail: string) => `Failed to issue a ONE store access token: ${detail}`,
    expired: 'The ONE store access token has expired. Retrying.',
  },
);

export interface OnestoreApiErrorBody {
  error?: { code?: string; message?: string };
  result?: { code?: string; message?: string };
}

export function formatOnestoreError(status: number, text: string): string {
  let code = '';
  let message = text.slice(0, 500);
  try {
    const parsed = JSON.parse(text) as OnestoreApiErrorBody;
    const err = parsed.error ?? parsed.result;
    if (err?.code) code = err.code;
    if (err?.message) message = err.message;
  } catch {
    // 본문이 JSON이 아니면 앞부분을 그대로 보여 준다
  }
  const detail = code ? `${code}: ${message}` : message;
  return M().http(status, detail);
}

export function formatTokenError(detail: string): string {
  return M().token(detail);
}

export function errorCodeOf(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as OnestoreApiErrorBody;
    return parsed.error?.code ?? parsed.result?.code;
  } catch {
    // 본문이 JSON이 아니면 error code 를 추출할 수 없다
    return undefined;
  }
}
