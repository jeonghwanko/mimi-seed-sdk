import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ZodRawShapeCompat } from '@modelcontextprotocol/sdk/server/zod-compat.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { approvalMode, requestHumanApproval } from './human-approval.js';
import { toolTitle, type ToolMeta } from './tool-metadata.js';
import { approvalArgLines, confirmPreview, isConfirmKey } from './tool-preview.js';

/** 자체 확인 파라미터 이름 — manifest `ownGate` 도구는 이 중 하나를 스키마에 가져야 한다. */
export const CONFIRM_KEYS = ['confirm', 'confirmPublish', 'confirmVisible'] as const;

/** 레지스트라 가드를 받는 파괴적 도구의 설명 끝에 붙는 문구. 영어 번역은 i18n/tools-en/registrar.ts. */
export const GUARD_DESCRIPTION =
  '⚠️ 안전 가드: confirm 생략/false 면 아무것도 바꾸지 않고 dry-run preview 만 반환한다. 사용자 명시 승인 후 confirm: true 로 재호출.';
/** 레지스트라가 주입하는 `confirm` 파라미터 설명. 영어 번역은 i18n/tools-en/registrar.ts. */
export const CONFIRM_PARAM_DESCRIPTION =
  'true 명시 시에만 실제 실행. 생략/false 면 dry-run preview 만 반환 (비가역·공개 사고 차단).';

export type AnyHandler = (args: Record<string, unknown>, extra: unknown) => CallToolResult | Promise<CallToolResult>;

// The decision travels with its result, even when two calls share the same SDK context.
export type GuardedHandler = (args: Record<string, unknown>, extra: unknown) => Promise<{
  result: CallToolResult;
  marked?: 'preview' | 'refused';
}>;

export function guardTool(
  server: McpServer, env: NodeJS.ProcessEnv, meta: ToolMeta,
  shape: ZodRawShapeCompat, handler: AnyHandler,
) {
  const { name } = meta;
  // 파괴적 도구는 (a) 레지스트라 가드를 주입받거나 (b) manifest ownGate 로 "자기 confirm 이 모든
  // 파괴적 경로를 막는다" 고 선언해야 한다. confirm 파라미터가 있다는 사실만으로 가드를 건너뛰면
  // 일부 경로만 막는 도구가 조용히 통과한다 (예: 공개 업로드만 막고 비공개 업로드는 그냥 실행).
  const hasConfirmParam = CONFIRM_KEYS.some((k) => k in shape);
  if (meta.kind === 'destructive' && meta.ownGate && !hasConfirmParam) {
    throw new Error(`"${name}" is listed in manifest ownGate but has no confirm-style parameter (${CONFIRM_KEYS.join('/')}).`);
  }
  if (meta.kind === 'destructive' && !meta.ownGate && hasConfirmParam) {
    throw new Error(
      `"${name}" is a destructive tool with its own confirm parameter — if that gate blocks every destructive path, ` +
        `add it to manifest ownGate; otherwise remove the parameter to get the registrar guard.`,
    );
  }
  const injected = meta.kind === 'destructive' && !meta.ownGate;
  const inputSchema = injected
    ? { ...shape, confirm: z.boolean().optional().describe(CONFIRM_PARAM_DESCRIPTION) }
    : shape;
  const confirmKeys = Object.keys(inputSchema).filter(isConfirmKey);
  const title = toolTitle(name);

  const run: GuardedHandler = async (args, extra) => {
    // Approval sees the original arguments, including flags owned by the tool.
    if (meta.approval || confirmKeys.some((key) => args[key] === true)) {
      const signal = (extra as { signal?: AbortSignal } | undefined)?.signal;
      const { lines, truncated } = approvalArgLines(args);
      const refusal = await requestHumanApproval(
        server,
        { name, title, args, argLines: lines, truncated },
        { signal, mode: approvalMode(env), env },
      );
      if (refusal) return { result: refusal, marked: 'refused' };
    }
    if (!injected) return { result: await handler(args, extra) };
    if (args.confirm !== true) return { result: confirmPreview(name, args), marked: 'preview' };
    // Only strip the registrar's flag. Some handlers forward all remaining fields to their provider.
    const { confirm: _injected, ...own } = args;
    return { result: await handler(own, extra) };
  };
  return { inputSchema, run, injected };
}
