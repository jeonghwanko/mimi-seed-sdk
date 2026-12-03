import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerInstagramTools } from './registers/instagram.js';
import { registerThreadsTools } from './registers/threads.js';
import { registerCrosspostTools } from './registers/crosspost.js';
import { registerFacebookTools } from './registers/facebook.js';
import { registerTikTokBusinessTools } from './registers/tiktok.js';
import { registerSocialStatusTools } from './registers/social-status.js';
import { registerResources } from './resources.js';
import { manifestForServer, readToolManifest } from './lib/package-root.js';
import { resolveToolsets } from './lib/toolsets.js';
import { createToolRegistrar } from './lib/tool-registrar.js';
import { localizeToolList, toolTextTranslator } from './lib/tool-text.js';
import { resolveLang, type Lang } from '#core/lang.js';

/**
 * 소셜 게시 서버 조립 단일 지점 — `mimi-seed-social-mcp` 엔트리(social-index.ts)와 테스트가 공유한다.
 * 앱 운영 서버(server.ts)는 이 파일도, 소셜 도메인 코드도 import 하지 않는다 (social-boundary.test.ts).
 * 도메인은 tool-manifest.json 의 `"server": "social"` 이 정한다.
 */
export function buildSocialServer(version: string, options: { env?: NodeJS.ProcessEnv; lang?: Lang } = {}): McpServer {
  const server = new McpServer({
    name: 'mimi-seed-social-local',
    version,
  }, {
    instructions: [
      'Mimi Seed Social posts to Facebook, Instagram, Threads, and TikTok, and cross-posts one item (including YouTube) with social_publish. Use the client’s tool discovery to load only the tools needed for the current step.',
      'Use social_status for onboarding or connection problems. App store, cloud, CI, and video-production tools live in the main Mimi Seed MCP server.',
      'For preview-gated writes, get the preview and explicit approval before confirming the same operation.',
      'A confirmed call may also open an approval dialog for the user; if it returns ⛔ (not approved), nothing changed — do not retry, ask the user.',
      'If it returns ⏳, the user was asked on Telegram and has not answered yet — nothing changed; tell the user, and after they approve repeat the identical call (same arguments).',
    ].join(' '),
  });

  const env = options.env ?? process.env;
  const manifest = manifestForServer(readToolManifest(), 'social');
  const toolsets = resolveToolsets(env, manifest);
  for (const warning of toolsets.warnings) console.error(`[mimi-seed-social] ${warning}`);
  const toolLang = options.lang ?? resolveLang();
  const translate = toolTextTranslator(toolLang);
  const registrar = createToolRegistrar(server, { manifest, toolsets, translate, env, serverId: 'social' });

  registerSocialStatusTools(registrar);
  registerFacebookTools(registrar);
  registerInstagramTools(registrar);
  registerThreadsTools(registrar);
  registerTikTokBusinessTools(registrar);
  registerCrosspostTools(registrar);
  localizeToolList(server, toolLang === 'en' ? translate : undefined);
  registerResources(server, { manifest, toolsets });

  return server;
}
