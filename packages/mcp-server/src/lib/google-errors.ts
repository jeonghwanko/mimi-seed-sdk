// Google API 에러 친절화 (Firebase / Cloud Resource Manager / 공용 OAuth).
// raw GaxiosError dump 대신 "무엇을 어떻게 고칠지"를 즉시 보여준다.
// 인식 못 한 에러는 원본을 그대로 보존한다.

import { catalog } from '#core/lang.js';
import type { AuthCaller } from './auth-caller.js';

const M = catalog(
  {
    reauth: '터미널에서 재로그인:\n  npx -y @yoonion/mimi-seed-mcp mimi-seed-auth',
    authExpired: '❌ Google 인증이 만료됐거나 권한이 부족해요.',
    apiDisabled: '❌ 필요한 Google API가 비활성화돼 있어요.',
    activate: (url: string) => `→ 활성화: ${url}`,
    activateInConsole: '→ Google Cloud Console에서 해당 API를 활성화한 뒤 다시 시도하세요.',
    billingDisabled: '❌ 결제(billing)가 비활성화된 프로젝트예요.\n→ Google Cloud Console → 결제 에서 결제 계정을 연결하세요.',
    alreadyExists:
      '❌ 이미 사용 중인 ID예요 (GCP 프로젝트 ID는 전역에서 유일해야 함).\n→ 다른 projectId로 다시 시도하거나, firebase_get_project 로 소유권을 확인하세요.',
    notFound: '❌ 프로젝트/리소스를 찾을 수 없어요.\n→ firebase_list_projects 로 유효한 projectId를 확인하세요.',
    forbidden: '❌ 권한 부족 — 이 Google 계정이 해당 프로젝트에 접근 권한이 있는지 확인하세요.',
    reason: (detail: string) => `Google 사유: ${detail}`,
    callerSa: (email: string) => `호출 계정: 서비스 계정 ${email}`,
    callerSaUnknown: '호출 계정: 서비스 계정 (이메일 모름)',
    callerOauth: (email: string) => `호출 계정: Google 로그인 ${email} (OAuth)`,
    callerOauthUnknown: '호출 계정: Google 로그인 계정 (OAuth, 이메일 모름)',
  },
  {
    reauth: 'Sign in again in a terminal:\n  npx -y @yoonion/mimi-seed-mcp mimi-seed-auth',
    authExpired: '❌ Google authentication has expired or lacks the required permissions.',
    apiDisabled: '❌ A required Google API is disabled.',
    activate: (url: string) => `→ Enable it: ${url}`,
    activateInConsole: '→ Enable the API in Google Cloud Console, then try again.',
    billingDisabled: '❌ Billing is disabled for this project.\n→ Link a billing account in Google Cloud Console → Billing.',
    alreadyExists:
      '❌ This ID is already in use (GCP project IDs must be globally unique).\n→ Try again with a different projectId, or check ownership with firebase_get_project.',
    notFound: '❌ Project/resource not found.\n→ Check for a valid projectId with firebase_list_projects.',
    forbidden: '❌ Insufficient permissions — check that this Google account has access to the project.',
    reason: (detail: string) => `Google reason: ${detail}`,
    callerSa: (email: string) => `Called as: service account ${email}`,
    callerSaUnknown: 'Called as: a service account (email unknown)',
    callerOauth: (email: string) => `Called as: Google sign-in ${email} (OAuth)`,
    callerOauthUnknown: 'Called as: the signed-in Google account (OAuth, email unknown)',
  },
);

export function extractHttpStatus(e: unknown): number | undefined {
  if (e && typeof e === 'object') {
    const any = e as { code?: unknown; status?: unknown; response?: { status?: unknown } };
    if (typeof any.code === 'number') return any.code;
    if (typeof any.status === 'number') return any.status;
    if (any.response && typeof any.response.status === 'number') return any.response.status;
  }
  return undefined;
}

export function rawMessage(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === 'string') return e;
  try {
    return JSON.stringify(e);
  } catch {
    return String(e);
  }
}

/**
 * Google API 에러에서 구조화된 실제 사유를 추출한다. GaxiosError는
 * `response.data.error.{message,errors[].reason}` 에 진짜 원인을 담는데,
 * 친절화 레이어가 이를 버리고 일반 메시지("권한 없음")로 덮으면, 권한이 멀쩡한데도
 * 권한 문제로 오진하게 된다 (예: 같은 SA로 이미지 업로드는 되는데 listings.update만 403).
 * 추출 실패 시 undefined.
 */
export function googleErrorDetail(e: unknown): string | undefined {
  if (!e || typeof e !== 'object') return undefined;
  const any = e as {
    errors?: Array<{ reason?: string; message?: string }>;
    response?: { data?: { error?: { message?: unknown; errors?: Array<{ reason?: string; message?: string }> } } };
  };
  const apiErr = any.response?.data?.error;
  const parts: string[] = [];
  // Google 이 message 에 객체를 넣어 보내는 경우가 있다 — String() 이면 '[object Object]'.
  if (apiErr?.message) {
    parts.push(typeof apiErr.message === 'string' ? apiErr.message : JSON.stringify(apiErr.message));
  }
  const reasons = apiErr?.errors ?? any.errors;
  if (Array.isArray(reasons)) {
    for (const r of reasons) {
      const bit = [r?.reason, r?.message].filter(Boolean).join(': ');
      if (bit && !parts.some((p) => p.includes(bit))) parts.push(bit);
    }
  }
  const joined = parts.join(' | ').trim();
  return joined.length ? joined : undefined;
}

/** invalid_grant / 만료 refresh_token / 부족 scope → 재로그인 안내 메시지. 아니면 null. */
export function authReauthMessage(text: string): string | null {
  if (/invalid_grant|invalid_rapt|rapt_required|unauthorized_client|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient.*scope/i.test(text)) {
    return [M().authExpired, '', M().reauth].join('\n');
  }
  return null;
}

function extractActivationUrl(text: string): string | undefined {
  const m = text.match(/https?:\/\/console\.(?:developers|cloud)\.google\.com\/\S+/);
  // 따옴표를 \u0027/\u0022 로 쓴 이유: i18n 스캐너(#core/i18n-scan.js)는 정규식 리터럴 안의 ' " 를 문자열 시작으로 읽는다.
  return m?.[0]?.replace(/[).,\u0027\u0022]+$/, '');
}

export function withCause(err: Error, cause: unknown): Error {
  (err as Error & { cause?: unknown }).cause = cause;
  return err;
}

/** "호출 계정: …" 한 줄. caller 가 없으면 undefined. */
export function callerLine(caller?: AuthCaller): string | undefined {
  if (!caller) return undefined;
  const m = M();
  if (caller.kind === 'service-account') return caller.email ? m.callerSa(caller.email) : m.callerSaUnknown;
  return caller.email ? m.callerOauth(caller.email) : m.callerOauthUnknown;
}

/**
 * Google API 가 꺼져 있을 때의 안내(활성화 링크 포함). 어떤 문구로 판정할지는 호출자가 정한다 —
 * Play 는 "is disabled" 처럼 넓은 문구가 앱/상품 상태 에러와 겹치므로 더 좁게 본다.
 */
export function apiDisabledMessage(text: string, detail?: string): string {
  const url = extractActivationUrl(text);
  // Google 사유가 어느 API·어느 프로젝트인지 짚는다 — 링크를 못 뽑으면 그게 유일한 단서다.
  return [M().apiDisabled, detail ? M().reason(detail) : '', url ? M().activate(url) : M().activateInConsole]
    .filter((l) => l !== '').join('\n');
}

/** API 비활성화 판정에 쓸 텍스트 — Gaxios message 에 없으면 response.data 의 실제 사유에 들어 있다. */
export function errorSearchText(e: unknown): string {
  const detail = googleErrorDetail(e);
  const text = rawMessage(e);
  return detail && !text.includes(detail) ? `${text}\n${detail}` : text;
}

/**
 * 일부 호출자(예: firebase_create_project)는 "이미 부분적으로 완료된 작업이 있다"는
 * 사실을 에러 객체에 `partialFailureNote`로 남겨둔다 — 어떤 분기로 친절화되든
 * (또는 인식 못 해 원본 그대로 통과하든) 그 경고가 사라지지 않도록 항상 앞에 붙인다.
 */
function withPartialNote(e: unknown, message: string): string {
  const note = (e as { partialFailureNote?: string } | null | undefined)?.partialFailureNote;
  return note ? `${note}\n\n${message}` : message;
}

/**
 * Firebase / GCP 에러를 친절 메시지로 변환. 신규 사용자가 가장 자주 만나는
 * 'API 미활성화 / 프로젝트 없음 / billing / 권한' 케이스에 다음 행동을 붙인다.
 */
export function friendlyGoogleError(e: unknown, caller?: AuthCaller): Error {
  const text = rawMessage(e);
  const status = extractHttpStatus(e);

  const reauth = authReauthMessage(text);
  if (reauth) return withCause(new Error(withPartialNote(e, reauth)), e);

  // 판정 순서: API 꺼짐의 구체적 토큰(중첩 Google 사유까지) → 결제 → 넓은 "is disabled"(raw 메시지만).
  // "Billing account … is disabled" 가 넓은 패턴에 먼저 걸리면 결제 안내 대신 "API를 켜세요"가 나간다.
  const searchText = errorSearchText(e);
  const apiDisabled = () =>
    withCause(new Error(withPartialNote(e, apiDisabledMessage(searchText, googleErrorDetail(e)))), e);
  if (/SERVICE_DISABLED|has not been used in project|accessNotConfigured/i.test(searchText)) return apiDisabled();
  if (/BILLING_DISABLED|billing.*(disabled|not enabled|required)/i.test(text)) {
    return withCause(
      new Error(
        withPartialNote(e, M().billingDisabled),
      ),
      e,
    );
  }
  if (/is disabled/i.test(text)) return apiDisabled();
  if (/ALREADY_EXISTS|already exists|already in use/i.test(text)) {
    return withCause(
      new Error(
        withPartialNote(e, M().alreadyExists),
      ),
      e,
    );
  }
  if (status === 404 || /NOT_FOUND|not found/i.test(text)) {
    return withCause(
      new Error(
        withPartialNote(e, M().notFound),
      ),
      e,
    );
  }
  if (status === 403 || /PERMISSION_DENIED|forbidden|permission/i.test(text)) {
    // 고정 문구만 내면 "권한 없음"과 실제 원인을 구분할 수 없다 — Google 사유와 호출 주체를 함께 싣는다.
    const detail = googleErrorDetail(e);
    const lines = [M().forbidden, detail ? M().reason(detail) : '', callerLine(caller) ?? ''];
    return withCause(new Error(withPartialNote(e, lines.filter((l) => l !== '').join('\n'))), e);
  }
  const note = (e as { partialFailureNote?: string } | null | undefined)?.partialFailureNote;
  if (note) return withCause(new Error(`${note}\n\n${text}`), e);
  return e instanceof Error ? e : new Error(text);
}
