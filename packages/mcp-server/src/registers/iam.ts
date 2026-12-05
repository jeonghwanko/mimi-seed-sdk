import type { ToolRegistrar } from '../lib/tool-registrar.js';
import { z } from 'zod';
import * as iam from '../iam/tools.js';
import { requireAuth } from '../helpers.js';
import { CLOUD_PLATFORM_SCOPE } from '../auth/scopes.js';
import { jsonResult, textResult } from '../lib/mcp-response.js';
import { catalog } from '#core/lang.js';

const M = catalog(
  {
    saCreated: '✓ 서비스 계정 생성 완료',
    saNext: (email: string | null | undefined) => [
      '다음 단계:',
      `1. \`iam_create_key("${email}")\` — JSON 키 발급`,
      `2. \`playstore_verify_service_account\` 로 Play Console 권한까지 확인 (Play Console에서 수동으로 이메일 초대 + 'View financial data' 권한 부여는 별도)`,
    ],
    keyCreated: '✓ 새 키 발급 완료 — 개인키는 파일로만 저장했습니다 (응답에 싣지 않음).',
    keyNext: (p: string) => [
      `**저장 경로**: \`${p}\` (0600)`,
      '',
      '다음 단계 — JSON 을 복사하지 말고 경로를 넘기세요:',
      `- 로컬 등록: \`playstore_register_service_account(packageName, serviceAccountJsonPath="${p}")\``,
      `- Jenkins 업로드: \`jenkins_upload_playstore_sa(package_name, service_account_json_path="${p}")\``,
    ],
    keyEnvPlain: '- 서버 env(예: onesub `GOOGLE_SERVICE_ACCOUNT_KEY`)에 넣을 때는 사용자가 터미널에서 직접:',
    keyEncrypted: [
      '- 서버 env(예: onesub `GOOGLE_SERVICE_ACCOUNT_KEY`)에는 이 파일을 그대로 넣을 수 없습니다 — 이 컴퓨터의 키로 암호화돼 있습니다.',
      '  필요하면 사용자가 터미널에서 `mimi-seed credentials mode file` 후 `mimi-seed credentials decrypt` 로 평문으로 되돌린 뒤 꺼냅니다 (모든 자격증명이 평문이 됩니다 — 꺼낸 뒤 쓰던 모드로 돌아가 `credentials mode auto`(또는 `keychain`) 후 `credentials encrypt` 로 다시 암호화하세요).',
    ],
    bindingAdded: (member: string, role: string) => `✓ 바인딩 추가: \`${member}\` → \`${role}\``,
    bindingExists: (member: string, role: string) => `• 이미 존재: \`${member}\` → \`${role}\` (no-op)`,
  },
  {
    saCreated: '✓ Service account created',
    saNext: (email: string | null | undefined) => [
      'Next steps:',
      `1. \`iam_create_key("${email}")\` — issue a JSON key`,
      `2. Verify Play Console permissions with \`playstore_verify_service_account\` (inviting the email in Play Console and granting the 'View financial data' permission are separate manual steps)`,
    ],
    keyCreated: '✓ New key issued — the private key was saved only to a file (not included in the response).',
    keyNext: (p: string) => [
      `**Saved to**: \`${p}\` (0600)`,
      '',
      'Next steps — pass the path; do not copy the JSON:',
      `- Local registration: \`playstore_register_service_account(packageName, serviceAccountJsonPath="${p}")\``,
      `- Jenkins upload: \`jenkins_upload_playstore_sa(package_name, service_account_json_path="${p}")\``,
    ],
    keyEnvPlain: '- To put it in a server env (e.g. onesub `GOOGLE_SERVICE_ACCOUNT_KEY`), the user runs this in a terminal:',
    keyEncrypted: [
      "- This file can't go into a server env (e.g. onesub `GOOGLE_SERVICE_ACCOUNT_KEY`) as is — it is encrypted with this machine's key.",
      '  If needed, the user runs `mimi-seed credentials mode file`, then `mimi-seed credentials decrypt` in a terminal to turn it back into plaintext first (this decrypts every credential — afterwards switch back to the mode you used, `credentials mode auto` (or `keychain`), and run `credentials encrypt`).',
    ],
    bindingAdded: (member: string, role: string) => `✓ Binding added: \`${member}\` → \`${role}\``,
    bindingExists: (member: string, role: string) => `• Already exists: \`${member}\` → \`${role}\` (no-op)`,
  },
);

export function registerIamTools(server: ToolRegistrar) {
  server.tool(
    'iam_list_service_accounts',
    '주어진 projectId의 서비스 계정 목록. 이메일 / displayName / disabled 상태 반환.',
    {
      projectId: z.string().describe('Google Cloud 프로젝트 ID'),
    },
    async ({ projectId }) => {
      const auth = await requireAuth(CLOUD_PLATFORM_SCOPE);
      const accounts = await iam.listServiceAccounts(auth, projectId);
      return jsonResult(accounts);
    },
  );

  server.tool(
    'iam_create_service_account',
    '새 서비스 계정 생성. accountId는 이메일의 로컬 파트 (예: "onesub-play-verifier" → onesub-play-verifier@<project>.iam.gserviceaccount.com).',
    {
      projectId: z.string().describe('Google Cloud 프로젝트 ID'),
      accountId: z
        .string()
        .regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/, 'lowercase letters, digits, hyphens; 6-30 chars')
        .describe('서비스 계정 ID (이메일 로컬 파트)'),
      displayName: z.string().describe('사람이 읽을 표시 이름 (예: "onesub Play verifier")'),
    },
    async ({ projectId, accountId, displayName }) => {
      const auth = await requireAuth(CLOUD_PLATFORM_SCOPE);
      const account = await iam.createServiceAccount(auth, projectId, accountId, displayName);
      return textResult([
        M().saCreated,
        '',
        `**email**: \`${account.email}\``,
        `**displayName**: ${account.displayName}`,
        `**uniqueId**: \`${account.uniqueId}\``,
        '',
        ...M().saNext(account.email),
      ]);
    },
  );

  server.tool(
    'iam_list_keys',
    '주어진 서비스 계정의 기존 키 목록. keyId / keyType / 만료시간 반환. 회수할 키 찾을 때 사용.',
    {
      serviceAccount: z.string().describe('서비스 계정 이메일'),
    },
    async ({ serviceAccount }) => {
      const auth = await requireAuth(CLOUD_PLATFORM_SCOPE);
      const keys = await iam.listServiceAccountKeys(auth, serviceAccount);
      return jsonResult(keys);
    },
  );

  server.tool(
    'iam_create_key',
    [
      '주어진 서비스 계정의 새 JSON 키를 발급해 ~/.mimi-seed/keys/<계정>-<keyId>.json (0600) 에 저장하고 경로만 반환.',
      '개인키는 응답에 포함되지 않음 — 다음 단계는 경로를 넘긴다: playstore_register_service_account(serviceAccountJsonPath=…) /',
      'playstore_verify_service_account(serviceAccountJsonPath=…) / jenkins_upload_playstore_sa(service_account_json_path=…).',
      '한 서비스 계정당 키 최대 10개 (기존 키 회수 후 발급 필요하면 iam_list_keys로 먼저 확인).',
    ].join(' '),
    {
      serviceAccount: z.string().describe('서비스 계정 이메일'),
    },
    async ({ serviceAccount }) => {
      const auth = await requireAuth(CLOUD_PLATFORM_SCOPE);
      const key = await iam.createServiceAccountKeyFile(auth, serviceAccount);
      return textResult([
        M().keyCreated,
        '',
        `**keyId**: \`${key.keyId}\``,
        `**clientEmail**: \`${key.clientEmail}\``,
        `**projectId**: \`${key.projectId}\``,
        ...M().keyNext(key.path),
        // 암호화돼 저장됐으면 jq 출력은 봉투다 — 그걸 운영 env 에 넣으면 실행 중에 인증이 엉뚱하게 깨진다
        ...(key.encrypted
          ? M().keyEncrypted
          : [M().keyEnvPlain, '```bash', `jq -c . "${key.path}"`, '```']),
      ]);
    },
  );

  server.tool(
    'iam_add_iam_policy_binding',
    [
      '프로젝트 IAM 정책에 (member → role) 바인딩 추가. 이미 같은 조합이 있으면 no-op.',
      'member 형식: `serviceAccount:<email>` / `user:<email>` / `group:<email>`.',
      '주의: 이건 Google Cloud IAM 역할입니다. Play Console의 "View financial data" 권한은 별도 — Play Console → Users and permissions에서 부여.',
    ].join(' '),
    {
      projectId: z.string().describe('Google Cloud 프로젝트 ID'),
      member: z
        .string()
        .describe('권한 받을 주체 (예: serviceAccount:my-sa@my-project.iam.gserviceaccount.com)'),
      role: z.string().describe('IAM 역할 (예: roles/iam.serviceAccountTokenCreator)'),
    },
    async ({ projectId, member, role }) => {
      const auth = await requireAuth(CLOUD_PLATFORM_SCOPE);
      const result = await iam.addProjectIamPolicyBinding(auth, projectId, member, role);
      return textResult(result.added
        ? M().bindingAdded(member, role)
        : M().bindingExists(member, role));
    },
  );
}
