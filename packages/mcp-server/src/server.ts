import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerFirebaseTools } from './registers/firebase.js';
import { registerAdmobTools } from './registers/admob.js';
import { registerPlaystoreTools } from './registers/playstore.js';
import { registerOnestoreTools } from './registers/onestore.js';
import { registerIamTools } from './registers/iam.js';
import { registerBillingTools } from './registers/billing.js';
import { registerAppstoreTools } from './registers/appstore.js';
import { registerChecksTools } from './registers/checks.js';
import { registerAiTools } from './registers/ai.js';
import { registerBigqueryTools } from './registers/bigquery.js';
import { registerAuthTools } from './registers/auth.js';
import { registerCiTools } from './registers/ci.js';
import { registerInstagramTools } from './registers/instagram.js';
import { registerThreadsTools } from './registers/threads.js';
import { registerCrosspostTools } from './registers/crosspost.js';
import { registerFacebookTools } from './registers/facebook.js';
import { registerGoogleAdsTools } from './registers/googleads.js';
import { registerGscTools } from './registers/gsc.js';
import { registerNaverTools } from './registers/naver.js';
import { registerMarketTools } from './registers/market.js';
import { registerGa4Tools } from './registers/ga4.js';
import { registerJenkinsTools } from './registers/jenkins.js';
import { registerAndroidTools } from './registers/android.js';
import { registerVideoTools } from './registers/video.js';
import { registerYouTubeTools } from './registers/youtube.js';
import { registerTikTokBusinessTools } from './registers/tiktok.js';
import { registerDriveTools } from './registers/drive.js';
import { registerPrompts } from './prompts.js';
import { registerResources } from './resources.js';
import { readToolManifest } from './lib/package-root.js';
import { resolveToolsets } from './lib/toolsets.js';
import { createToolRegistrar } from './lib/tool-registrar.js';
import { localizeToolList, toolTextTranslator } from './lib/tool-text.js';
import { resolveLang, type Lang } from '#core/lang.js';

/**
 * 서버 조립 단일 지점 — stdio 엔트리(index.ts)와 tool-manifest 스모크 테스트
 * (src/__tests__/tool-manifest.test.ts)가 공유한다. 새 register 모듈은 반드시
 * 여기(index.ts 가 아니라)에 추가해야 테스트가 tool-manifest.json 과의 드리프트를 잡는다.
 */
export function buildServer(version: string, options: { env?: NodeJS.ProcessEnv; lang?: Lang } = {}): McpServer {
  // serverInfo.name 은 'mimi-seed-local' — 웹 콘솔의 Remote HTTP MCP(mimi-seed-web)와
  // 핸드셰이크 수준에서 구분한다. 클라이언트 표시명/도구 네임스페이스(mcp__mimi-seed__*)는
  // 등록 키(.mcp.json / claude mcp add 의 이름)에서 오므로 이 값 변경은 호환성에 영향 없음.
  const server = new McpServer({
    name: 'mimi-seed-local',
    version,
  }, {
    instructions: [
      'Mimi Seed manages app stores, cloud services, CI, social publishing, and media. Use the client’s tool discovery to load only the active tools needed for the current step.',
      'If the user starts Mimi Seed without a specific task, show mimi-seed://tools/menu and let them choose one or more services by number, name, or free-form description. Read mimi-seed://tools/menu/{areas} for the selected comma-separated service IDs before loading tools for the task.',
      'For a targeted read, start with the domain tool. Use mimi_seed_status for onboarding, connection diagnostics, or unresolved authentication errors.',
      'For preview-gated writes, get the preview and explicit approval before confirming the same operation.',
      'A confirmed call may also open an approval dialog for the user; if it returns ⛔ (not approved), nothing changed — do not retry, ask the user.',
      'If it returns ⏳, the user was asked on Telegram and has not answered yet — nothing changed; tell the user, and after they approve repeat the identical call (same arguments).',
    ].join(' '),
  });

  // 도구는 McpServer 에 직접이 아니라 레지스트라를 거쳐 등록한다 — manifest(SSOT)에서
  // annotations · confirm 가드 · toolset 필터 · 폐기 별칭을 붙인다 (lib/tool-registrar.ts).
  // prompts / resources 는 McpServer 를 그대로 쓴다.
  const manifest = readToolManifest();
  const toolsets = resolveToolsets(options.env ?? process.env, manifest);
  for (const warning of toolsets.warnings) console.error(`[mimi-seed] ${warning}`);
  // 도구 · 파라미터 설명의 언어 — 도구 메뉴 리소스 · 인증 에러와 같은 규칙(MIMI_SEED_LANG > settings.json > 로캘).
  // 원문은 한국어이고 en 이면 i18n/tools-en 번역표로 바꾼다 (lib/tool-text.ts). 서버 수명 동안 고정이다.
  const toolLang = options.lang ?? resolveLang();
  const translate = toolTextTranslator(toolLang);
  const registrar = createToolRegistrar(server, { manifest, toolsets, translate, env: options.env ?? process.env });

  registerFirebaseTools(registrar);
  registerAdmobTools(registrar);
  registerPlaystoreTools(registrar);
  registerOnestoreTools(registrar);
  registerIamTools(registrar);
  registerBillingTools(registrar);
  registerAppstoreTools(registrar);
  registerChecksTools(registrar);
  registerAiTools(registrar);
  registerBigqueryTools(registrar);
  registerAuthTools(registrar);
  registerCiTools(registrar);
  registerInstagramTools(registrar);
  registerThreadsTools(registrar);
  registerFacebookTools(registrar);
  registerGoogleAdsTools(registrar);
  registerGscTools(registrar);
  registerNaverTools(registrar);
  registerMarketTools(registrar);
  registerGa4Tools(registrar);
  registerJenkinsTools(registrar);
  registerAndroidTools(registrar);
  registerVideoTools(registrar);
  registerYouTubeTools(registrar);
  registerTikTokBusinessTools(registrar);
  registerCrosspostTools(registrar);
  registerDriveTools(registrar);
  // 모든 언어에 적용한다 — `$schema` 제거는 언어와 무관하다. 번역은 en 일 때만.
  localizeToolList(server, toolLang === 'en' ? translate : undefined);
  registerPrompts(server, toolsets, manifest);
  registerResources(server, { manifest, toolsets });

  return server;
}
