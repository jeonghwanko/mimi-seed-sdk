#!/usr/bin/env node
import { readPackageRootText } from './lib/package-root.js';

// 소셜 게시 MCP 서버의 실행 엔트리 — `npx -y @yoonion/mimi-seed-mcp mimi-seed-social-mcp` (index.ts 가 위임) 또는
// 전역 설치의 `mimi-seed-social-mcp` bin. 메인 서버(index.ts → server.ts)와 같은 패키지 · 같은 자격증명을 쓰지만
// 프로세스는 따로다. 도구 조립은 social-server.ts 한 곳이다.
const { version } = JSON.parse(readPackageRootText('package.json')) as { version: string };

async function main() {
  const arg = process.argv[2];
  if (arg === '--version' || arg === '-v') {
    console.log(version);
    return;
  }
  if (arg === '--help' || arg === '-h') {
    console.log(`mimi-seed-social-mcp ${version}\n\nMimi Seed social posting MCP server (Facebook, Instagram, Threads, TikTok, cross-post).\nIt is started by an MCP client:\n  npx -y @yoonion/mimi-seed-mcp mimi-seed-social-mcp`);
    return;
  }
  if (process.stdin.isTTY) {
    console.error(
      `mimi-seed-social-mcp ${version}: MCP server running on stdio, waiting for an MCP client. ` +
        'It is not interactive — press Ctrl+C to exit.',
    );
  }
  const [{ StdioServerTransport }, { buildSocialServer }] = await Promise.all([
    import('@modelcontextprotocol/sdk/server/stdio.js'),
    import('./social-server.js'),
  ]);
  const server = buildSocialServer(version);
  await server.connect(new StdioServerTransport());
}

main().catch((err) => {
  console.error('MCP server error:', err);
  process.exit(1);
});
