// Play 서비스 계정 JSON 검증.
// playstore/tools.ts 가 이 모듈을 그대로 re-export 한다 — 호출부는 tools.js 경로를 계속 쓴다.

import { newJWT } from '../lib/google-auth-lite.js';
import { publisher } from './edits.js';
import { apiDisabledMessage, errorSearchText, googleErrorDetail } from '../lib/google-errors.js';
import { catalog } from '#core/lang.js';

// API 단계 실패 안내 — apiDisabledMessage 가 현재 언어로 나오므로 이 문장도 같은 언어로 맞춘다.
const M = catalog(
  {
    reason: (detail: string) => `Google 사유: ${detail}`,
    who: (email: string, project: string) => `서비스 계정 ${email} (GCP 프로젝트 ${project})`,
    disabled: (email: string, project: string) =>
      `GCP 프로젝트 ${project}(서비스 계정 ${email} 소속)에 Google Play Android Developer API가 꺼져 있어요.`,
    denied: (who: string, email: string) =>
      `${who}로 인증은 됐지만 권한이 없어요. Google Play Console → 사용자 및 권한에서 ${email}을 초대하고, 이 앱에 "View financial data, orders, and cancellation survey responses" 권한을 주세요.`,
    notFound: (packageName: string) => `패키지 "${packageName}"를 찾을 수 없거나 이 개발자 계정 소유가 아니에요.`,
  },
  {
    reason: (detail: string) => `Google reason: ${detail}`,
    who: (email: string, project: string) => `service account ${email} (GCP project ${project})`,
    disabled: (email: string, project: string) =>
      `The Google Play Android Developer API is not enabled in GCP project ${project} (which service account ${email} belongs to).`,
    denied: (who: string, email: string) =>
      `${who} authenticated but lacks permission. In Google Play Console → Users and permissions, invite ${email} and grant "View financial data, orders, and cancellation survey responses" on the app.`,
    notFound: (packageName: string) => `package "${packageName}" not found or not owned by this developer account.`,
  },
);

// ─── 서비스 계정 JSON 검증 ───
// onesub 같은 서버가 Play 영수증을 백그라운드로 검증하려면 OAuth 토큰 대신
// service account JSON이 필요. 이 헬퍼는 붙여넣은 JSON으로 실제 Play
// Developer API를 호출해서 유효성 + 'View financial data' 권한까지 한 번에 확인.

export type ServiceAccountVerifyResult =
  | { ok: true; clientEmail: string; projectId: string }
  | { ok: false; stage: 'parse' | 'auth' | 'api'; httpStatus?: number; message: string };

export async function verifyServiceAccountJson(
  serviceAccountJson: string,
  packageName: string,
): Promise<ServiceAccountVerifyResult> {
  let parsed: {
    type?: string;
    client_email?: string;
    private_key?: string;
    project_id?: string;
  };
  try {
    parsed = JSON.parse(serviceAccountJson);
  } catch (err) {
    return { ok: false, stage: 'parse', message: `Invalid JSON: ${(err as Error).message}` };
  }

  for (const field of ['type', 'client_email', 'private_key', 'project_id'] as const) {
    if (!parsed[field]) {
      return { ok: false, stage: 'parse', message: `Missing required field: ${field}` };
    }
  }
  if (parsed.type !== 'service_account') {
    return {
      ok: false,
      stage: 'parse',
      message: `Expected type="service_account", got "${parsed.type}" — make sure you downloaded a service account key, not an OAuth client.`,
    };
  }

  const jwt = newJWT({
    email: parsed.client_email,
    key: parsed.private_key,
    scopes: ['https://www.googleapis.com/auth/androidpublisher'],
  });

  try {
    await jwt.authorize();
  } catch (err) {
    return {
      ok: false,
      stage: 'auth',
      message: `OAuth token request failed: ${(err as Error).message}`,
    };
  }

  // `monetization.subscriptions.list`는 'View financial data' 권한이 있어야
  // 호출 가능. 권한 없이 androidpublisher scope만 있으면 403.
  try {
    await publisher().monetization.subscriptions.list({
      auth: jwt,
      packageName,
      pageSize: 1,
    });
  } catch (err) {
    const e = err as { code?: number; status?: number; message?: string };
    const httpStatus = e.code ?? e.status;
    const m = M();
    let hint = e.message ?? 'unknown error';
    const detail = googleErrorDetail(err);
    if (detail && !hint.includes(detail)) hint += ` (${m.reason(detail)})`;
    // 어느 SA·어느 GCP 프로젝트가 막혔는지 — 없으면 "권한 없음"만 보고 엉뚱한 SA 를 의심하게 된다.
    const who = m.who(parsed.client_email!, parsed.project_id!);
    const searchText = errorSearchText(err);
    // API 비활성화도 403 으로 온다 — 재무 권한 안내보다 먼저 가른다 (Play 에선 "is disabled" 는 앱 상태와 겹쳐 제외).
    if (/SERVICE_DISABLED|has not been used in project|accessNotConfigured/i.test(searchText)) {
      hint += ` — ${m.disabled(parsed.client_email!, parsed.project_id!)}\n${apiDisabledMessage(searchText)}`;
    } else if (httpStatus === 401 || httpStatus === 403) {
      hint += ` — ${m.denied(who, parsed.client_email!)}`;
    } else if (httpStatus === 404) {
      hint += ` — ${m.notFound(packageName)}`;
    }
    return { ok: false, stage: 'api', httpStatus, message: hint };
  }

  return {
    ok: true,
    clientEmail: parsed.client_email!,
    projectId: parsed.project_id!,
  };
}
