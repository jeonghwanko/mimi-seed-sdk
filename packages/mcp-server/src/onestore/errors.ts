import { catalog } from '#core/lang.js';

const M = catalog(
  {
    http: (status: number) => `원스토어 API 오류 (HTTP ${status})`,
    token: '원스토어 액세스 토큰을 발급받지 못했습니다.',
    transport: '원스토어 응답을 받지 못했습니다.',
    unknownWrite: ' 다시 요청하기 전에 구매 상태를 확인하세요.',
    version: '원스토어 앱 버전 조회 응답 형식이 올바르지 않습니다.',
  },
  {
    http: (status: number) => `ONE store API error (HTTP ${status})`,
    token: 'Failed to issue a ONE store access token.',
    transport: 'No response received from ONE store.',
    unknownWrite: ' Check the purchase state before retrying.',
    version: 'Invalid ONE store app version response.',
  },
);

interface OnestoreApiErrorBody {
  error?: { code?: unknown };
  result?: { code?: unknown };
}

export function formatOnestoreError(status: number, text: string): string {
  const code = errorCodeOf(text);
  return code ? `${M().http(status)}: ${code}` : M().http(status);
}

export function formatTokenError(detail?: string): string {
  return detail ? `${M().token} ${detail}` : M().token;
}

export function formatTransportError(write: boolean): string {
  return M().transport + (write ? M().unknownWrite : '');
}

export function formatVersionError(status: number, code?: string, description?: string): string {
  if (!code || !/^\d{3}$/.test(code)) return M().version;
  return [M().http(status), code, description?.slice(0, 300)].filter(Boolean).join(': ');
}

export function errorCodeOf(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as OnestoreApiErrorBody | null;
    const code = parsed?.error?.code ?? parsed?.result?.code;
    return typeof code === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(code) ? code : undefined;
  } catch {
    // 본문이 JSON이 아니면 error code 를 추출할 수 없다
    return undefined;
  }
}
