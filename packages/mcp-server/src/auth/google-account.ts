import { fetchWithTimeout } from '../lib/http.js';
import { getStoredTokens, saveTokens } from './google-token-store.js';

/**
 * id_token(JWT) payload 의 email. 토큰 엔드포인트가 TLS 로 직접 준 값이라 서명 검증 없이
 * 표시용으로만 읽는다. 형식이 다르거나 email 이 없으면 undefined.
 */
export function emailFromIdToken(idToken: string | null | undefined): string | undefined {
  const payload = idToken?.split('.')[1];
  if (!payload) return undefined;
  try {
    const json = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as { email?: unknown };
    return typeof json.email === 'string' && json.email ? json.email : undefined;
  } catch {
    // 표시용 email 일 뿐 — 형식이 다른 id_token 은 '모름'으로 둔다
    return undefined;
  }
}

/**
 * 저장된 로그인이 어느 Google 계정인지. 로그인 때 기록한 값을 우선 쓰고, 기록이 없는 구 토큰은
 * tokeninfo 로 한 번 조회해 저장한다(다음부터 네트워크 없음). 조회 실패·email 스코프 미부여면 null —
 * 상태 표시가 이것 때문에 실패하면 안 되므로 절대 throw 하지 않는다.
 *
 * 호출 전에 ensureFreshAccessToken() 으로 access_token 을 갱신해 두는 것이 호출자 책임이다.
 */
export async function resolveAccountEmail(profile?: string): Promise<string | null> {
  const tokens = getStoredTokens(profile);
  if (!tokens) return null;
  if (tokens.accountEmail) return tokens.accountEmail;
  if (!tokens.access_token) return null;
  try {
    // 상태 표시용 — 느린 네트워크에서 status 가 매달리지 않게 5초 1회만 시도한다.
    const res = await fetchWithTimeout(
      `https://oauth2.googleapis.com/tokeninfo?access_token=${encodeURIComponent(tokens.access_token)}`,
      {},
      { timeoutMs: 5_000, maxAttempts: 1 },
    );
    if (!res.ok) return null;
    const info = (await res.json()) as { email?: unknown };
    const email = typeof info.email === 'string' && info.email ? info.email : null;
    if (!email) return null;
    // 조회 사이에 다른 계정으로 재로그인됐으면 옛 계정 이메일을 새 토큰에 붙이지 않는다.
    const current = getStoredTokens(profile);
    if (current && current.refresh_token === tokens.refresh_token && !current.accountEmail) {
      saveTokens({ ...current, accountEmail: email }, profile);
    }
    return email;
  } catch {
    // 상태 표시용 이메일 조회 — 네트워크·응답 실패는 '모름'으로 두며 인증 자체에는 영향이 없다
    return null;
  }
}
