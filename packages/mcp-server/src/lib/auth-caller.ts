// 403 안내에 "누가 호출했는지"를 싣기 위한 헬퍼.
//
// 같은 403 이라도 어느 주체(서비스 계정 / 로그인 계정)로 나갔는지 모르면 원인을 못 좁힌다 —
// 특히 Play 는 전용 SA 가 없는 패키지를 기본 SA 로 조용히 호출하므로, 새 앱을 추가했을 때
// "권한 없음"만 보고는 다른 앱용 SA 가 쓰였다는 사실을 알 길이 없었다.
// 주체는 다시 추측하지 않고, 실제로 요청에 쓰인 auth 객체에서 읽는다 (선택 로직과 어긋날 수 없게).

import { emailFromIdToken, getStoredTokens } from '../auth/google-auth.js';

export interface AuthCaller {
  kind: 'service-account' | 'oauth';
  /** 알 수 없으면 undefined — 안내는 이메일 없이도 나간다. */
  email?: string;
}

/**
 * googleapis 호출에 넘긴 auth 객체가 누구인지. 서비스 계정 JWT 는 `email` 을 들고 있고,
 * OAuth2Client 는 id_token 이나 저장된 로그인 기록에서 이메일을 찾는다. auth 객체가 아니면 undefined.
 * 에러 경로에서만 쓰이므로 절대 throw 하지 않고, 네트워크도 쓰지 않는다.
 */
export function describeAuthCaller(auth: unknown): AuthCaller | undefined {
  if (!auth || typeof auth !== 'object') return undefined;
  const a = auth as {
    email?: unknown;
    key?: unknown;
    credentials?: { id_token?: unknown; refresh_token?: unknown };
    getAccessToken?: unknown;
  };
  if (typeof a.getAccessToken !== 'function') return undefined;
  // google-auth-library JWT: email(서비스 계정 client_email) + key. OAuth2Client 에는 email 필드가 없다.
  if (typeof a.email === 'string' && a.email) return { kind: 'service-account', email: a.email };
  try {
    const idToken = typeof a.credentials?.id_token === 'string' ? a.credentials.id_token : undefined;
    const fromIdToken = emailFromIdToken(idToken);
    if (fromIdToken) return { kind: 'oauth', email: fromIdToken };
    // 기본 로그인(tokens.json)과 같은 refresh_token 일 때만 그 기록의 이메일을 쓴다 — 프로필 클라이언트에
    // 기본 계정 이메일을 붙이면 엉뚱한 계정을 가리키게 된다.
    const stored = getStoredTokens();
    const rt = a.credentials?.refresh_token;
    if (stored?.accountEmail && typeof rt === 'string' && rt && stored.refresh_token === rt) {
      return { kind: 'oauth', email: stored.accountEmail };
    }
  } catch {
    // 표시용 정보일 뿐 — 못 읽으면 이메일 없이 안내한다
  }
  return { kind: 'oauth' };
}
