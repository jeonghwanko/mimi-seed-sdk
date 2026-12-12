import { catalog } from '#core/lang.js';
import type { ManifestService } from '#core/project-manifest.js';

/** 출력 문구 — 도구별로 묶었다. 호출 시점에 언어를 읽는다 (`authMessages()`). */
export const authMessages = catalog(
  {
    // ── 공통: tokens.json 갱신 시각 · 매니페스트 줄 ──
    refresh: {
      mtimeFailed: '(파일 mtime 조회 실패)',
      daysAgo: (days: number, hours: number) => `${days}d ${hours}h 전 갱신`,
      hoursAgo: (hours: number) => `${hours}h 전 갱신`,
      over14: `⚠️ 14일 이상 미사용 — Google 정책상 refresh_token revoke 위험. 안전을 위해 'mimi_seed_auth_start' 로 재인증 권장.`,
      over7: `ℹ️ 7일 이상 미사용 — 한 번 더 갱신하지 않으면 곧 revoke 가능. 다음 도구 호출이 자동 갱신해주지만, 장기 미사용 예정이면 미리 인증 갱신 권장.`,
    },
    manifestFix: {
      oauth: () => 'mimi_seed_auth_start  (Google 로그인 — Firebase/AdMob/Play/GSC/GA4)',
      bigquery: () => 'npx -y @yoonion/mimi-seed-mcp mimi-seed-bigquery-auth  (서비스 계정 권장)',
      playstore: (svc: ManifestService) =>
        svc.packageName
          ? `setup_playstore_connection(packageName="${svc.packageName}")`
          : 'setup_playstore_connection(packageName=...)',
      onestore: (svc: ManifestService) =>
        svc.clientId
          ? `mimi-seed auth onestore --client-id ${svc.clientId}`
          : 'mimi-seed auth onestore',
      appstore: () => 'npx -y @yoonion/mimi-seed-mcp mimi-seed-appstore-auth',
      jenkins: () => 'claude mcp add <your-jenkins-mcp> -s user  (개인 자격증명 — .mcp.json 금지)',
    },
    manifest: {
      connected: (label: string, suffix: string) => `✅ ${label} — 연결됨${suffix}`,
      optional: (label: string, suffix: string, note: string) => `ℹ️  ${label} — (선택)${suffix}${note}`,
      missing: (label: string, suffix: string, fix: string, noteLine: string) =>
        `❌ ${label} — 미설정${suffix}\n     → ${fix}${noteLine}`,
    },
    // ── mimi_seed_status ──
    status: {
      measurement: "선택적 CLI·MCP 사용량 측정은 기본 꺼짐입니다. 사용자가 직접 확인하려면 npx mimi-seed telemetry --help를 실행하세요.",
      header: (version: string) => `🌱 Mimi Seed 연결 상태 — local-stdio (@yoonion/mimi-seed-mcp v${version})`,
      accountUnknown: '계정 확인 불가 — 재로그인하면 기록됨',
      oauthOk: (account: string, min: number, label: string) =>
        `✅ Google OAuth      — 연결됨 (${account}, ${min}분 남음, ${label})`,
      oauthMissing: '❌ Google OAuth      — 미연결 → mimi_seed_auth_start',
      youtubeUpload: '✅ YouTube           — 업로드·상태 관리 권한 연결됨',
      youtubeRead: '✅ YouTube           — 채널·영상 읽기 권한 연결됨',
      youtubeMissing: 'YouTube — 신규 OAuth 연결 미지원',
      youtubeProfiles: (list: string) =>
        `✅ YouTube           — 업로드 권한 연결됨 (프로필 ${list})`,
      playOk: (count: number, detail: string) => `✅ Play Store SA     — ${count}개 등록 (${detail})`,
      playBroken: (broken: number, total: number, names: string) =>
        `⚠️  Play Store SA     — ${total}개 중 ${broken}개를 읽을 수 없음 (${names}) — 그 패키지는 SA 로 동작하지 않는다. setup_playstore_connection 으로 다시 등록`,
      playMissing: '⚠️  Play Store SA     — 미설정 (선택 — 로컬은 OAuth 로 가능, CI/헤드리스는 필수) → setup_playstore_connection',
      onestoreOk: (detail: string) => `✅ ONE store         — 연결됨 (${detail})`,
      onestoreBroken: (broken: number, total: number, names: string) =>
        `⚠️  ONE store         — ${total}개 중 ${broken}개를 읽을 수 없음 (${names}) — mimi-seed auth onestore 로 다시 등록`,
      onestoreMissing: '⚠️  ONE store         — 미설정 (선택 — 원스토어 IAP) → mimi-seed auth onestore',
      ascOk: (keyId: string) => `✅ App Store Connect — 연결됨 (keyId: ${keyId})`,
      ascMissing: '❌ App Store Connect — 미설정 → npx -y @yoonion/mimi-seed-mcp mimi-seed-appstore-auth',
      jenkinsOk: (url: string) => `✅ Jenkins           — 연결됨 (${url})`,
      jenkinsMissing: '❌ Jenkins           — 미설정 → jenkins_status → jenkins_save_config  (선택)',
      ciMissing: '❌ CI               — 미설정 → ci_save_config  (선택)',
      gadsOk: (customerId: string) => `⚠️  Google Ads       — 설정됨 (customerId: ${customerId})`,
      gadsMissing: '❌ Google Ads        — 미설정 → googleads_save_config  (선택)',
      bqSa: (email: string) => `✅ BigQuery          — 서비스 계정 연결됨 (${email})`,
      socialServer: '📣 소셜 게시(Facebook · Instagram · Threads · TikTok · 통합 게시)는 별도 서버다 — 등록: npx -y @yoonion/mimi-seed-mcp mimi-seed-social-mcp, 연결 확인: social_status',
      bqOauth: '⚠️  BigQuery          — OAuth fallback (Workspace 재인증 정책 시 끊길 수 있음 → 서비스 계정 권장: mimi-seed-bigquery-auth)',
      bqMissing: '❌ BigQuery          — 미설정 → npx -y @yoonion/mimi-seed-mcp mimi-seed-bigquery-auth  (선택)',
      invalidHeader: '── ⚠️ 읽을 수 없는 설정 파일 ─────────────────────',
      invalidReason: (reason: string) => `   원인: ${reason}`,
      invalidFix: '   → 해당 연결을 다시 설정하면 파일을 새로 씁니다. 고치기 전 내용을 보존하려면 먼저 백업하세요.',
      storePlain: '🔓 자격증명 저장: 평문 0600 (암호화: 터미널에서 mimi-seed credentials mode keychain)',
      storeEncrypted: (n: number, left: number) => `🔐 자격증명 저장: 암호화 (${n}개 파일)${left ? ` — 평문 ${left}개 남음 → mimi-seed credentials encrypt` : ''}`,
      nextOauth: '  1. mimi_seed_auth_start  (Google 계정 로그인 — Firebase/AdMob/GSC 등 필수)',
      nextAsc: '  2. npx -y @yoonion/mimi-seed-mcp mimi-seed-appstore-auth  (App Store 배포 필수)',
      nextHeader: '── 다음 단계 (필수) ─────────────────────────────',
      allDone: '✅ 필수 연결 모두 완료. 앱 출시 작업을 시작할 수 있습니다.',
      thisProject: '이 프로젝트',
      reqHeader: (name: string) => `── ${name} 요구사항 (.mimi-seed.json) ─────────`,
      teamHint: [
        'ℹ️  팀 공유가 목표라면, 각자 로컬 자격증명을 채우는 대신',
        '   자체 운영 워크스페이스 초대 → PAT 발급 → 원격 MCP 연결도 가능.',
      ],
    },
    // ── mimi_seed_auth_start ──
    start: {
      scopeSome: (list: string) => `요청 도메인: ${list} — 기존 부여 권한은 유지됨.`,
      scopeAll: (list: string) => `요청 도메인: 전체 (${list})`,
      linkTitle: '🔐 Google 로그인 링크 (10분 유효):',
      profileLine: (profile: string | undefined) =>
        `로그인 프로필: ${profile ?? '(기본)'}`,
      outro: [
        '이 URL을 브라우저에서 열고 Google 계정으로 승인해줘.',
        '완료되면 localhost:9876으로 자동 리다이렉트되고 토큰이 저장돼.',
        '이후 바로 다른 MCP 도구(playstore_*, firebase_* 등) 호출 가능.',
      ],
    },
    // ── mimi_seed_auth_status ──
    authStatus: {
      account: (email: string | null) => `   계정: ${email ?? '(확인 불가 — 재로그인하면 기록됨)'}\n`,
      lastRefresh: (label: string) => `   마지막 갱신: ${label}`,
      domainsUnknown: '   권한 도메인: (구 토큰 — scope 기록 없음. 재로그인하면 기록됨)',
      domains: (list: string) => `   권한 도메인: ${list || '(없음)'}`,
      notGranted: (list: string) => `   미부여: ${list} → mimi_seed_auth_start(domains=[...]) 로 추가 (기존 권한 유지)`,
      runInTerminal: '터미널에서 실행:\n  npx -y @yoonion/mimi-seed-mcp mimi-seed-auth',
      fresh: (min: number) => `✅ 인증 유효 (${min}분 남음).`,
      refreshed: (min: number) => `✅ 토큰 만료 → refresh_token으로 자동 갱신 완료 (${min}분 남음).`,
      refreshFailed: '⚠️ 토큰 만료 + 자동 갱신 실패',
      code: (code: string) => `   코드: ${code}`,
      reloginInTerminal: '\n\n터미널에서 재로그인:\n  npx -y @yoonion/mimi-seed-mcp mimi-seed-auth',
    },
  },
  {
    refresh: {
      mtimeFailed: '(could not read file mtime)',
      daysAgo: (days: number, hours: number) => `refreshed ${days}d ${hours}h ago`,
      hoursAgo: (hours: number) => `refreshed ${hours}h ago`,
      over14: `⚠️ Unused for 14+ days — under Google policy the refresh_token may be revoked. To be safe, re-authenticate with 'mimi_seed_auth_start'.`,
      over7: `ℹ️ Unused for 7+ days — it may be revoked soon unless refreshed again. The next tool call refreshes it automatically, but if you expect a long period without use, refresh authentication in advance.`,
    },
    manifestFix: {
      oauth: () => 'mimi_seed_auth_start  (Google login — Firebase/AdMob/Play/GSC/GA4)',
      bigquery: () => 'npx -y @yoonion/mimi-seed-mcp mimi-seed-bigquery-auth  (service account recommended)',
      playstore: (svc: ManifestService) =>
        svc.packageName
          ? `setup_playstore_connection(packageName="${svc.packageName}")`
          : 'setup_playstore_connection(packageName=...)',
      onestore: (svc: ManifestService) =>
        svc.clientId
          ? `mimi-seed auth onestore --client-id ${svc.clientId}`
          : 'mimi-seed auth onestore',
      appstore: () => 'npx -y @yoonion/mimi-seed-mcp mimi-seed-appstore-auth',
      jenkins: () => 'claude mcp add <your-jenkins-mcp> -s user  (personal credentials — never in .mcp.json)',
    },
    manifest: {
      connected: (label: string, suffix: string) => `✅ ${label} — connected${suffix}`,
      optional: (label: string, suffix: string, note: string) => `ℹ️  ${label} — (optional)${suffix}${note}`,
      missing: (label: string, suffix: string, fix: string, noteLine: string) =>
        `❌ ${label} — not set up${suffix}\n     → ${fix}${noteLine}`,
    },
    status: {
      measurement: "Optional CLI and MCP measurement is off by default. Users can review it with npx mimi-seed telemetry --help.",
      header: (version: string) => `🌱 Mimi Seed connection status — local-stdio (@yoonion/mimi-seed-mcp v${version})`,
      accountUnknown: 'account unknown — recorded on next login',
      oauthOk: (account: string, min: number, label: string) =>
        `✅ Google OAuth      — connected (${account}, ${min} min left, ${label})`,
      oauthMissing: '❌ Google OAuth      — not connected → mimi_seed_auth_start',
      youtubeUpload: '✅ YouTube           — upload and status management permission connected',
      youtubeRead: '✅ YouTube           — channel and video read permission connected',
      youtubeMissing: 'YouTube — new OAuth connections are unavailable',
      youtubeProfiles: (list: string) =>
        `✅ YouTube           — upload permission connected (profile ${list})`,
      playOk: (count: number, detail: string) => `✅ Play Store SA     — ${count} registered (${detail})`,
      playBroken: (broken: number, total: number, names: string) =>
        `⚠️  Play Store SA     — ${broken} of ${total} cannot be read (${names}) — those packages won't work with an SA. Re-register with setup_playstore_connection`,
      playMissing: '⚠️  Play Store SA     — not set up (optional — OAuth works locally; required for CI/headless) → setup_playstore_connection',
      onestoreOk: (detail: string) => `✅ ONE store         — connected (${detail})`,
      onestoreBroken: (broken: number, total: number, names: string) =>
        `⚠️  ONE store         — ${broken} of ${total} cannot be read (${names}) — re-register with mimi-seed auth onestore`,
      onestoreMissing: '⚠️  ONE store         — not set up (optional — ONE store IAP) → mimi-seed auth onestore',
      ascOk: (keyId: string) => `✅ App Store Connect — connected (keyId: ${keyId})`,
      ascMissing: '❌ App Store Connect — not set up → npx -y @yoonion/mimi-seed-mcp mimi-seed-appstore-auth',
      jenkinsOk: (url: string) => `✅ Jenkins           — connected (${url})`,
      jenkinsMissing: '❌ Jenkins           — not set up → jenkins_status → jenkins_save_config  (optional)',
      ciMissing: '❌ CI               — not set up → ci_save_config  (optional)',
      gadsOk: (customerId: string) => `⚠️  Google Ads       — set up (customerId: ${customerId})`,
      gadsMissing: '❌ Google Ads        — not set up → googleads_save_config  (optional)',
      bqSa: (email: string) => `✅ BigQuery          — service account connected (${email})`,
      socialServer: '📣 Social posting (Facebook · Instagram · Threads · TikTok · cross-post) is a separate server — register: npx -y @yoonion/mimi-seed-mcp mimi-seed-social-mcp, check it with social_status',
      bqOauth: '⚠️  BigQuery          — OAuth fallback (may disconnect under a Workspace re-auth policy → service account recommended: mimi-seed-bigquery-auth)',
      bqMissing: '❌ BigQuery          — not set up → npx -y @yoonion/mimi-seed-mcp mimi-seed-bigquery-auth  (optional)',
      invalidHeader: '── ⚠️ Unreadable config files ─────────────────────',
      invalidReason: (reason: string) => `   Cause: ${reason}`,
      invalidFix: '   → Setting up that connection again rewrites the file. To keep its current contents, back it up first.',
      storePlain: '🔓 Credential storage: plaintext 0600 (to encrypt, run in a terminal: mimi-seed credentials mode keychain)',
      storeEncrypted: (n: number, left: number) => `🔐 Credential storage: encrypted (${n} file(s))${left ? ` — ${left} plaintext left → mimi-seed credentials encrypt` : ''}`,
      nextOauth: '  1. mimi_seed_auth_start  (Google account login — required for Firebase/AdMob/GSC, etc.)',
      nextAsc: '  2. npx -y @yoonion/mimi-seed-mcp mimi-seed-appstore-auth  (required for App Store releases)',
      nextHeader: '── Next steps (required) ─────────────────────────────',
      allDone: '✅ All required connections are complete. You can start app release work.',
      thisProject: 'This project',
      reqHeader: (name: string) => `── ${name} requirements (.mimi-seed.json) ─────────`,
      teamHint: [
        'ℹ️  If the goal is team sharing, instead of each person filling in local credentials,',
        '   you can also use a team-operated workspace invite → PAT issuance → remote MCP connection.',
      ],
    },
    start: {
      scopeSome: (list: string) => `Requested domains: ${list} — existing granted permissions are kept.`,
      scopeAll: (list: string) => `Requested domains: all (${list})`,
      linkTitle: '🔐 Google login link (valid for 10 minutes):',
      profileLine: (profile: string | undefined) =>
        `Login profile: ${profile ?? '(default)'}`,
      outro: [
        'Open this URL in a browser and approve with your Google account.',
        'When done, it redirects to localhost:9876 automatically and the token is saved.',
        'You can then call other MCP tools (playstore_*, firebase_*, etc.) right away.',
      ],
    },
    authStatus: {
      account: (email: string | null) => `   Account: ${email ?? '(unknown — recorded on next login)'}\n`,
      lastRefresh: (label: string) => `   Last refresh: ${label}`,
      domainsUnknown: '   Permission domains: (old token — no scope recorded. Recorded on next login)',
      domains: (list: string) => `   Permission domains: ${list || '(none)'}`,
      notGranted: (list: string) => `   Not granted: ${list} → add with mimi_seed_auth_start(domains=[...]) (existing permissions kept)`,
      runInTerminal: 'Run in a terminal:\n  npx -y @yoonion/mimi-seed-mcp mimi-seed-auth',
      fresh: (min: number) => `✅ Authentication valid (${min} min left).`,
      refreshed: (min: number) => `✅ Token expired → automatically refreshed with refresh_token (${min} min left).`,
      refreshFailed: '⚠️ Token expired + automatic refresh failed',
      code: (code: string) => `   Code: ${code}`,
      reloginInTerminal: '\n\nLog in again in a terminal:\n  npx -y @yoonion/mimi-seed-mcp mimi-seed-auth',
    },
  },
);
