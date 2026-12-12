import type { ToolRegistrar } from '../lib/tool-registrar.js';
import { z } from 'zod';
import { androidPackageName } from '../lib/package-name.js';
import { GOOGLE_PROFILE_ID } from '../auth/google-auth.js';
import { LOGIN_DOMAIN_IDS } from '../auth/scopes.js';
import { googleLoginStatus, startGoogleLogin } from '../auth/oauth-tools.js';
import { connectionStatus } from '../auth/status.js';
import { syncRemoteCredentials } from '../remote-sync.js';
import { jsonResult, textResult } from '../lib/mcp-response.js';
import { previewWhen, readAudit, unconfirmed } from '../lib/audit-log.js';
import { describeToolsets } from '../lib/toolsets.js';
import { describeApproval } from '../lib/human-approval.js';

export function registerAuthTools(server: ToolRegistrar) {
  // ── 전체 연결 상태 진단 ────────────────────────────────────────────────────
  server.tool(
    'mimi_seed_status',
    [
      '초기 설정, 전체 연결 확인 또는 인증 문제 진단에 사용합니다.',
      '앱 운영 서비스(Google OAuth / Play SA / App Store / Jenkins / CI / Google Ads / BigQuery)',
      '설정 상태를 한 번에 스캔해 ✅ / ❌ 트래픽 라이트 리포트와 번호 매긴 다음 단계를 반환합니다.',
      '미설정 서비스마다 어떤 도구를 호출하면 되는지 구체적으로 알려줍니다.',
    ].join(' '),
    {},
    async () => textResult(await connectionStatus({
      toolsets: describeToolsets(server.toolsets, server.manifest),
      approval: describeApproval(server.approvalStatus()),
    })),
  );

  server.tool(
    'mimi_seed_auth_start',
    [
      'Google OAuth 로그인 링크를 발급하고 백그라운드 콜백 서버를 시작.',
      '응답에 포함된 URL을 브라우저에서 열고 승인하면 localhost:9876으로 자동 콜백 → 토큰이 ~/.mimi-seed/tokens.json에 저장됨.',
      '이후 playstore_*, firebase_*, admob_* 등 다른 MCP 도구 바로 호출 가능.',
      'domains 로 필요한 권한 도메인만 골라 요청 가능 (미지정 시 전체). 재로그인 시 기존 부여 권한은 유지되고 새 권한만 추가됨(incremental).',
      '토큰 만료(invalid_rapt) / 재인증 필요 시 사용. 10분 내 완료해야 함.',
    ].join(' '),
    {
      profile: z.string().regex(GOOGLE_PROFILE_ID).optional().describe('계정/채널별 Google 로그인 프로필. 생략하면 기존 기본 로그인.'),
      expectedChannelId: z.never().optional(),
      domains: z
        .array(z.enum(LOGIN_DOMAIN_IDS))
        .optional()
        .describe(
          `요청할 권한 도메인 서브셋 (미지정 시 전체). 가능한 값: ${LOGIN_DOMAIN_IDS.join(', ')}. ` +
            '예: ["ga4","googleads"] — 기존에 부여된 다른 도메인 권한은 유지된다.',
        ),
    },
    async ({ domains, profile }) => textResult(await startGoogleLogin(domains, profile)),
  );

  server.tool(
    'mimi_seed_auth_status',
    'Mimi Seed MCP 인증 상태 확인 (만료 시 refresh_token으로 자동 갱신 시도)',
    {
      profile: z.string().regex(GOOGLE_PROFILE_ID).optional().describe('확인할 Google 로그인 프로필. 저장된 프로필 목록도 반환.'),
    },
    async ({ profile }) => textResult(await googleLoginStatus(profile)),
  );

  previewWhen('mimi_seed_remote_sync_credentials', unconfirmed);
  server.tool(
    'mimi_seed_remote_sync_credentials',
    [
      '로컬 ~/.mimi-seed의 App Store Connect 키와 패키지별 Google Play 서비스 계정을',
      'Mimi Seed 원격 MCP에 검증 후 암호화 동기화합니다.',
      '기본은 미리보기이며 실제 비밀값 전송에는 confirm=true가 필요합니다.',
      '로컬 Google OAuth tokens.json은 보안 및 OAuth 클라이언트 호환성 때문에 복사하지 않습니다.',
    ].join(' '),
    {
      confirm: z.boolean().optional().describe('true일 때만 원격에 비밀값을 전송하고 저장'),
      include_appstore: z.boolean().optional().describe('App Store 키 포함 (기본 true)'),
      include_playstore: z.boolean().optional().describe('Play 서비스 계정 포함 (기본 true)'),
      package_names: z.array(androidPackageName).optional().describe('특정 Play 패키지만 동기화 — playstore_register_service_account 로 등록된 패키지명만 허용'),
    },
    async ({ confirm, include_appstore, include_playstore, package_names }) => textResult(await syncRemoteCredentials({
      confirm,
      includeAppStore: include_appstore,
      includePlayStore: include_playstore,
      packageNames: package_names,
    })),
  );

  // ── 실행 기록 (lib/audit-log.ts) ─────────────────────────────────────────────
  server.tool(
    'mimi_seed_audit_log',
    [
      '쓰기·파괴적 도구의 실행 기록을 최신 것부터 읽는다 — 언제, 어느 서버(main/social)에서, 어떤 도구를, 어떤 인자로',
      '불렀고 결과가 무엇이었나(preview=dry-run만 · refused=승인 거절 · ok · error · threw). 인자의 비밀은 가려져 있고 결과 본문은 없다.',
      '에이전트가 무엇을 바꿨는지 사람이 확인할 때 쓴다. 기록은 ~/.mimi-seed/audit (MIMI_SEED_AUDIT_DIR, 끄기: MIMI_SEED_AUDIT=off).',
    ].join(' '),
    {
      days: z.number().int().min(1).max(366).default(7).describe('최근 며칠 (기본 7)'),
      tool: z.string().optional().describe('도구 이름. _ 로 끝나면 접두어 (예: playstore_)'),
      outcomes: z.array(z.enum(['preview', 'refused', 'ok', 'error', 'threw'])).optional().describe('이 결과만. preview·refused 는 아무것도 바뀌지 않은 호출, ok 는 도구가 성공을 돌려준 호출'),
      server: z.enum(['main', 'social']).optional().describe('이 서버의 기록만'),
      limit: z.number().int().min(1).max(500).default(50).describe('최대 개수 (기본 50)'),
    },
    async ({ days, tool, outcomes, server: serverId, limit }) => {
      const since = new Date(Date.now() - days * 86_400_000);
      return jsonResult(readAudit({ since, tool, outcomes, server: serverId, limit }));
    },
  );
}
