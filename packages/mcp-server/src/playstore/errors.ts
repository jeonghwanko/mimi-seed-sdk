// Google Play (Android Publisher / Developer Reporting) 에러 친절화.
// App Store 의 friendlyAppStoreError 와 대칭 — Play 쪽엔 없던 친절화 레이어.
// 신규 사용자가 가장 자주 막히는 두 케이스(서비스 계정 권한 403, edit 세션 충돌)에
// 구체적 복구 단계를 붙인다. 인식 못 한 에러(도메인 에러 포함)는 원본 보존.

import { catalog } from '#core/lang.js';
import {
  extractHttpStatus, authReauthMessage, withCause, googleErrorDetail,
  callerLine, apiDisabledMessage, errorSearchText,
} from '../lib/google-errors.js';
import type { AuthCaller } from '../lib/auth-caller.js';

/**
 * 403 안내용 호출 주체. service-account 일 때 source 는 어느 SA 파일이 쓰였는지 —
 * 'default' 는 이 패키지 전용 SA 가 없어 기본 SA 로 넘어간 경우(새 앱 추가 때 가장 흔한 함정).
 */
export interface PlayCaller extends AuthCaller {
  source?: 'package' | 'default';
}

// 403 안내. raw Google 사유를 먼저 보여주고, 권한이 멀쩡한데 특정 작업만 거부되는
// 케이스(같은 SA로 이미지 업로드는 되는데 listings.update만 403 등)를 위해
// "다른 쓰기가 되면 권한 문제가 아니다"라는 단서를 붙인다. detail 은 googleErrorDetail() 결과.
const M = catalog(
  {
    denied: '❌ Google Play 403 — 요청이 거부됐어요.',
    reason: (detail: string) => `Google 사유: ${detail}`,
    notPermission:
      '⚠️ 같은 계정/서비스 계정으로 다른 쓰기(예: 이미지 업로드)가 된다면 권한 문제가 아닐 수 있어요 — 위 Google 사유 또는 앱 상태·정책·작업별 제한을 먼저 확인하세요.',
    steps: [
      '정말 권한 문제라면:',
      '1. Play Console → 사용자 및 권한(Users and permissions)',
      '2. 이 Google 계정(또는 서비스 계정 이메일)을 초대 / 권한 부여',
      '3. 앱 권한에 "앱 정보 관리"(Manage store presence) 부여',
      '4. 권한 적용까지 ~5분 대기 후 재시도',
    ],
    defaultSa: (packageName: string) =>
      `→ ${packageName} 전용 서비스 계정이 없어서 기본 서비스 계정으로 호출했어요. 새로 추가한 앱이라면 위 이메일이 Play Console → 사용자 및 권한에서 이 앱에 초대돼 있는지 먼저 확인하세요. 이 앱에 다른 서비스 계정을 쓰려면 playstore_register_service_account 로 이 패키지 전용 계정을 등록하세요.`,
    packageSa: (packageName: string) => `(${packageName} 전용 서비스 계정)`,
    defaultSaTag: '(기본 서비스 계정)',
    inviteCaller: (email: string) => `2. 위 호출 계정(${email})을 초대 / 권한 부여`,
    apiDisabledWhere: '→ 서비스 계정으로 호출했다면, 켜야 하는 곳은 그 서비스 계정이 속한 GCP 프로젝트예요.',
    notFound: (packageName?: string) =>
      `❌ 패키지${packageName ? ` (${packageName})` : ''}를 이 개발자 계정에서 찾을 수 없어요.\n→ packageName 철자와 계정 권한을 확인하세요.`,
    editConflict:
      '❌ Play edit 세션 충돌 — 같은 요청에서 edit 세션을 여러 번 열었을 수 있어요.\n→ 작업을 하나의 withEdit 트랜잭션으로 묶고, 잠시 후 재시도하세요.',
  },
  {
    denied: '❌ Google Play 403 — the request was denied.',
    reason: (detail: string) => `Google reason: ${detail}`,
    notPermission:
      '⚠️ If other writes (e.g. image uploads) succeed with the same account/service account, this may not be a permission problem — check the Google reason above, or the app state, policy, and per-operation limits first.',
    steps: [
      'If it really is a permission problem:',
      '1. Play Console → Users and permissions',
      '2. Invite this Google account (or the service account email) / grant permissions',
      '3. Grant "Manage store presence" in the app permissions',
      '4. Wait ~5 minutes for the permissions to apply, then retry',
    ],
    defaultSa: (packageName: string) =>
      `→ ${packageName} has no service account of its own, so the default service account was used. If you just added this app, first check that the email above is invited to this app in Play Console → Users and permissions. To use a different service account for this app, register one for this package with playstore_register_service_account.`,
    packageSa: (packageName: string) => `(the service account registered for ${packageName})`,
    defaultSaTag: '(the default service account)',
    inviteCaller: (email: string) => `2. Invite the account above (${email}) / grant permissions`,
    apiDisabledWhere: '→ If a service account made the call, enable it in the GCP project that service account belongs to.',
    notFound: (packageName?: string) =>
      `❌ Package${packageName ? ` (${packageName})` : ''} not found in this developer account.\n→ Check the packageName spelling and the account permissions.`,
    editConflict:
      '❌ Play edit session conflict — the same request may have opened an edit session more than once.\n→ Group the operations into a single withEdit transaction and retry shortly.',
  },
);

function callerSummary(caller: PlayCaller | undefined, packageName?: string): string | undefined {
  const line = callerLine(caller);
  if (!line || caller?.kind !== 'service-account' || !caller.source) return line;
  const m = M();
  const tag = caller.source === 'package' && packageName ? m.packageSa(packageName) : m.defaultSaTag;
  return `${line} ${tag}`;
}

function permission403Message(detail?: string, caller?: PlayCaller, packageName?: string): string {
  const m = M();
  const fellBackToDefault = caller?.kind === 'service-account' && caller.source === 'default' && packageName;
  // 체크리스트 2단계는 "이 계정"이 누구인지 실제 이메일로 짚는다 — 막연한 "서비스 계정 이메일"이 원인을 가렸다.
  const steps = caller?.email
    ? m.steps.map((s) => (s.startsWith('2.') ? m.inviteCaller(caller.email!) : s))
    : m.steps;
  return [
    m.denied,
    detail ? m.reason(detail) : '',
    callerSummary(caller, packageName) ?? '',
    fellBackToDefault ? m.defaultSa(packageName) : '',
    m.notPermission,
    '',
    ...steps,
  ].filter((l) => l !== '').join('\n');
}

export function friendlyPlayError(e: unknown, packageName?: string, caller?: PlayCaller): Error {
  const text = e instanceof Error ? e.message : String(e);
  const status = extractHttpStatus(e);

  const reauth = authReauthMessage(text);
  if (reauth) return withCause(new Error(reauth), e);

  // API 비활성화도 403 으로 온다 — 권한 체크리스트보다 먼저 가른다. "is disabled" 는 앱·상품 상태
  // 에러와 겹쳐서 Play 에서는 쓰지 않는다.
  const searchText = errorSearchText(e);
  if (/SERVICE_DISABLED|has not been used in project|accessNotConfigured/i.test(searchText)) {
    const lines = [
      apiDisabledMessage(searchText, googleErrorDetail(e)),
      callerSummary(caller, packageName) ?? '',
      // OAuth 로 호출한 게 확실하면 서비스 계정 프로젝트 안내는 맞지 않는다.
      caller?.kind === 'oauth' ? '' : M().apiDisabledWhere,
    ];
    return withCause(new Error(lines.filter((l) => l !== '').join('\n')), e);
  }

  if (status === 403 || /PERMISSION_DENIED|insufficient permission|forbidden/i.test(text)) {
    return withCause(new Error(permission403Message(googleErrorDetail(e), caller, packageName)), e);
  }
  if (status === 404 || /NOT_FOUND|not found/i.test(text)) {
    return withCause(
      new Error(M().notFound(packageName)),
      e,
    );
  }
  if (/This Edit has been deleted|editAlreadyCommitted|edit.*(deleted|expired|not found)/i.test(text)) {
    return withCause(
      new Error(M().editConflict),
      e,
    );
  }
  // 인식 못 한 에러(이미 친절한 도메인 에러 포함)는 원본 보존
  return e instanceof Error ? e : new Error(text);
}
