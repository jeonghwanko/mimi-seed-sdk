import type { McpServer, ToolCallback } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ZodRawShapeCompat } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { ToolManifest } from './package-root.js';
import type { ToolsetSelection } from './toolsets.js';
import { approvalMode, clientCanElicit, type ApprovalMode } from './human-approval.js';
import { telegramConfig } from './telegram-approval.js';
import { createActivityWrapper } from './tool-activity.js';
import { guardTool, GUARD_DESCRIPTION, type AnyHandler, type GuardedHandler } from './tool-guard.js';
import { annotationsFor, buildToolIndex, type ToolMeta } from './tool-metadata.js';

export { CONFIRM_KEYS, CONFIRM_PARAM_DESCRIPTION, GUARD_DESCRIPTION } from './tool-guard.js';
export { annotationsFor, buildToolIndex, effectiveHints, toolTitle, type ToolKind, type ToolMeta } from './tool-metadata.js';
export { approvalArgLines, confirmPreview, CONFIRM_PREVIEW_MARKER, isConfirmKey, previewArgLines, previewValue } from './tool-preview.js';

/**
 * 도구 등록의 단일 관문.
 *
 * register 파일은 예전처럼 `server.tool(name, description, shape, handler)` 모양으로 부르지만,
 * 받는 `server` 는 McpServer 가 아니라 이 레지스트라다. 레지스트라가 tool-manifest.json(SSOT)을
 * 보고 다음을 붙인 뒤 SDK 의 `registerTool` 로 등록한다 (deprecated `server.tool` 은 안 쓴다):
 *
 * 1. **annotations + title** — manifest 의 write / destructive / local / idempotent 목록에서
 *    readOnlyHint · destructiveHint · idempotentHint · openWorldHint 를 파생한다.
 * 2. **confirm 가드** — destructive 도구에는 `confirm` 을 스키마에 주입하고, confirm !== true 호출은
 *    핸들러를 부르지 않고 dry-run preview 만 돌려준다 (인자에 따른 예외 없음). manifest `ownGate` 로
 *    "자기 confirm 이 모든 파괴적 경로를 막는다" 고 선언한 도구만 주입을 생략하고, 선언과 스키마가
 *    어긋나면 throw — 파괴적 도구가 가드 없이 등록되는 경로를 구조적으로 없앤다.
 * 3. **toolset 필터** — MIMI_SEED_TOOLSETS 로 꺼진 도구는 등록하지 않는다 (도메인 + alsoInToolsets 소속 기준).
 * 3b. **사람 승인** — 확인 플래그(`confirm`, `confirm<Xxx>`)가 true 로 온 호출과 manifest `approval` 도구의 모든 호출은
 *    실행 직전에 MCP elicitation 으로 사용자에게 직접 묻는다 (lib/human-approval.ts). 모델이 채운 confirm 만으로는
 *    실행되지 않는다.
 * 4. **폐기 예정 별칭** — manifest `deprecated` 의 옛 이름을 정식 도구의 스키마·핸들러로
 *    함께 등록한다 (설명에 [DEPRECATED …] 접두).
 * 5. **실행 기록** — 쓰기·파괴적·`approval` 도구의 호출마다 결과(preview / refused / ok / error / threw)를
 *    lib/audit-log.ts 에 한 줄 남긴다. 가드·승인보다 바깥에서 감싸 dry-run 과 거절도 남는다.
 *
 * manifest 에 없는 이름은 throw 한다 — manifest 가 곧 인벤토리이므로 빠지면 즉시 드러나야 한다.
 */
export interface ToolRegistrar {
  /** `McpServer.tool(name, description, shape, handler)` 와 같은 모양 — register 파일 호출부는 그대로다. */
  tool<Args extends ZodRawShapeCompat>(
    name: string,
    description: string,
    shape: Args,
    handler: ToolCallback<Args>,
    outputSchema?: ZodRawShapeCompat,
  ): void;
  /** 이 서버에서 켜진 toolset (mimi_seed_status 가 보고한다). */
  readonly toolsets: ToolsetSelection;
  readonly manifest: ToolManifest;
  /** 승인 게이트가 지금 살아 있는가 — 모드 + 연결된 클라이언트의 elicitation 지원 (mimi_seed_status 가 보고한다). */
  approvalStatus(): { mode: ApprovalMode; clientCanElicit: boolean; telegramProblem?: string };
}

export function createToolRegistrar(
  server: McpServer,
  options: {
    manifest: ToolManifest;
    toolsets: ToolsetSelection;
    /**
     * 도구 설명 번역 (lib/tool-text.ts). 가드 문구를 덧붙이기 **전에** 원문과 문구를 각각 바꾼다 — 덧붙인 뒤의 문자열은
     * 번역표의 키와 맞지 않는다. 파라미터 설명은 buildServer 가 tools/list 응답에서 바꾼다. 생략하면 원문 그대로.
     */
    translate?: (text: string) => string;
    /** `MIMI_SEED_APPROVAL` 을 읽을 환경 (buildServer({ env }) 와 같은 것). 생략하면 process.env. */
    env?: NodeJS.ProcessEnv;
    /** 실행 기록에 남길 서버 이름 ('main' | 'social'). */
    serverId?: string;
  },
): ToolRegistrar {
  const { manifest, toolsets } = options;
  const env = options.env ?? process.env;
  const t = options.translate ?? ((text: string) => text);
  const index = buildToolIndex(manifest);

  const metaOf = (name: string): ToolMeta => {
    const meta = index.get(name);
    if (!meta) {
      throw new Error(
        `Tool "${name}" is not in tool-manifest.json — add it to its domain's tools and classify it as write/destructive (docs/domain/recipes.md §1).`,
      );
    }
    return meta;
  };

  const audited = createActivityWrapper(options.serverId ?? 'main', env);

  const register = (
    meta: ToolMeta,
    description: string,
    shape: ZodRawShapeCompat,
    handler: GuardedHandler,
    outputSchema?: ZodRawShapeCompat,
  ) => {
    if (!toolsets.isToolEnabled(meta.name)) return;
    const annotations = annotationsFor(meta);
    server.registerTool<ZodRawShapeCompat, ZodRawShapeCompat>(
      meta.name,
      { title: annotations.title, description, inputSchema: shape, outputSchema, annotations },
      audited(meta, handler),
    );
  };

  return {
    toolsets,
    manifest,
    approvalStatus: () => {
      const mode = approvalMode(env);
      return {
        mode,
        clientCanElicit: clientCanElicit(server),
        ...(mode === 'telegram' ? { telegramProblem: telegramConfig(env).problem } : {}),
      };
    },
    tool(name, description, shape, handler, outputSchema) {
      const meta = metaOf(name);
      if (meta.deprecatedFor) {
        throw new Error(
          `"${name}" is a deprecated alias of ${meta.deprecatedFor}; the registrar registers it automatically — do not register it in a register file.`,
        );
      }

      const { inputSchema, run, injected } = guardTool(server, env, meta, shape, handler as unknown as AnyHandler);
      const finalDescription = injected ? t(description) + ' ' + t(GUARD_DESCRIPTION) : t(description);
      register(meta, finalDescription, inputSchema, run, outputSchema);

      for (const alias of meta.aliases) {
        const aliasMeta = metaOf(alias);
        register(
          aliasMeta,
          `[DEPRECATED — use ${name}; removed in the next minor release] ${finalDescription}`,
          inputSchema,
          run,
          outputSchema,
        );
      }
    },
  };
}
