#!/usr/bin/env node
import { readPackageRootText } from './lib/package-root.js';

// npm 패키지 루트의 버전을 단일 출처로 사용.
// 하드코딩하면 publish 때마다 serverInfo.version 이 드리프트하므로 런타임에 읽는다.
const { version } = JSON.parse(readPackageRootText('package.json')) as { version: string };

// `npx -y @yoonion/mimi-seed-mcp <subcommand>` 처리.
// npx는 스코프 패키지의 basename(`mimi-seed-mcp`)을 매치해 이 bin을 실행하므로,
// 추가 인자(`mimi-seed-auth` 등)는 여기 argv로 흘러들어온다. 이전엔 MCP 서버가
// stdin을 기다리며 영구 hang 됐다 — 이제 sub-CLI로 위임한다.
const SUBCOMMANDS: Record<string, () => Promise<unknown>> = {
  // 소셜 게시 MCP 서버 — 메인 서버와 따로 등록한다 (social-index.ts).
  'mimi-seed-social-mcp': () => import('./social-index.js'),
  'mimi-seed-auth': () => import('./auth/cli.js'),
  'mimi-seed-playstore-auth': () => import('./auth/playstore-setup-cli.js'),
  'mimi-seed-onestore-auth': () => import('./auth/onestore-setup-cli.js'),
  'mimi-seed-appstore-auth': () => import('./appstore/setup-cli.js'),
  'mimi-seed-bigquery-auth': () => import('./auth/bigquery-setup-cli.js'),
  'mimi-seed-drive-auth': () => import('./auth/drive-setup-cli.js'),
  'mimi-seed-jenkins-auth': () => import('./jenkins/setup-cli.js'),
  'mimi-seed-googleads-auth': () => import('./googleads/setup-cli.js'),
  'mimi-seed-social-auth': () => import('./social/setup-cli.js'),
  'mimi-seed-tiktok-business-auth': () => import('./tiktok-business/setup-cli.js'),
  'mimi-seed-firebase': () => import('./firebase/cli.js'),
  'mimi-seed-admob': () => import('./admob/cli.js'),
  'mimi-seed-ga4': () => import('./ga4/cli.js'),
  'mimi-seed-tools': () => import('./tools-cli.js'),
  'mimi-seed-sync': () => import('./sync/cli.js'),
  'mimi-seed-release-assets': () => import('./release-assets-cli.js'),
  'mimi-seed-release-doctor': () => import('./checks/release-doctor-cli.js'),
};

const USAGE = [
  'Subcommands:',
  ...Object.keys(SUBCOMMANDS).map((k) => `  npx -y @yoonion/mimi-seed-mcp ${k}`),
  '',
  'Or run the MCP server (no args) — normally started by an MCP client such as Claude Code or Codex:',
  '  npx -y @yoonion/mimi-seed-mcp',
].join('\n');

async function main() {
  const sub = process.argv[2];
  if (sub && SUBCOMMANDS[sub]) {
    // argv에서 subcommand 토큰 제거 후 sub-CLI 모듈 import — 모듈 top-level이 main() 실행
    process.argv.splice(2, 1);
    await SUBCOMMANDS[sub]();
    return;
  }
  // 플래그는 서버 기동으로 흘려보내면 stdin 대기로 멈춘 것처럼 보인다 — 바로 답하고 끝낸다.
  if (sub === '--version' || sub === '-v') {
    console.log(version);
    return;
  }
  if (sub === '--help' || sub === '-h') {
    console.log(`mimi-seed-mcp ${version}\n\n${USAGE}`);
    return;
  }
  if (sub && !sub.startsWith('-')) {
    console.error(`❌ Unknown subcommand: ${sub}\n\n${USAGE}`);
    process.exit(2);
  }

  // 사람이 터미널에서 직접 띄운 경우에만 안내한다. stdout 은 MCP 프로토콜 전용이라 stderr 로.
  if (process.stdin.isTTY) {
    console.error(
      `mimi-seed-mcp ${version}: MCP server running on stdio, waiting for an MCP client. ` +
        'It is not interactive — press Ctrl+C to exit. Run with --help for subcommands.',
    );
  }

  // CLI subcommands and help can finish without loading the server's tool registrations.
  const [{ StdioServerTransport }, { buildServer }] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/stdio.js'),
    import('./server.js'),
  ]);
  const server = buildServer(version);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('MCP server error:', err);
  process.exit(1);
});
