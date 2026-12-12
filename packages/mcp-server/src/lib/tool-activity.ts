import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { beginActivity, type DailySlot } from '#core/usage.js';
import { fetchWithTimeout } from './http.js';
import { approvalMode } from './human-approval.js';
import { appendAudit, isDeclaredPreview, oneLineMessage, redactArgs, type AuditOutcome } from './audit-log.js';
import type { AnyHandler, GuardedHandler } from './tool-guard.js';
import type { ToolMeta } from './tool-metadata.js';
import { isSecretKey } from './tool-preview.js';

const resultMessage = (result: CallToolResult) => {
  const first = result.content?.find((c) => c.type === 'text');
  return first && 'text' in first ? oneLineMessage(String(first.text)) : undefined;
};

export function createActivityWrapper(serverId: string, env: NodeJS.ProcessEnv) {
  const dailyActivity: DailySlot = {};

  /** 읽기 도구는 남기지 않는다 — 바뀐 것이 없고, 호출이 많아 기록이 묻힌다. */
  return (meta: ToolMeta, handler: GuardedHandler): AnyHandler => {
    const audit = meta.kind !== 'read' || meta.approval;
    const measure = meta.domain !== 'auth' && !meta.name.endsWith('_auth_status');
    return async (args, extra) => {
      const finish = measure ? beginActivity(serverId === 'social' ? 'social-mcp' : 'mcp', env,
        (url, init, timeoutMs) => fetchWithTimeout(url, init, { timeoutMs, maxAttempts: 1 }), dailyActivity) : undefined;
      const started = Date.now();
      const write = (outcome: AuditOutcome, message?: string) =>
        appendAudit(
          {
            ts: new Date(started).toISOString(),
            server: serverId,
            tool: meta.name,
            kind: meta.kind,
            outcome,
            approval: approvalMode(env),
            args: redactArgs(args ?? {}, isSecretKey),
            ms: Date.now() - started,
            ...(message ? { message } : {}),
          },
          env,
        );
      let call;
      try {
        call = await handler(args, extra);
      } catch (e) {
        if (audit) write('threw', oneLineMessage(e instanceof Error ? e.message : String(e)));
        throw e;
      }
      // refused > error > preview > ok. preview 는 "아무것도 바뀌지 않았다" 의 보장이라 확실할 때만 — 레지스트라 가드가
      // 막았거나, 도구가 previewWhen 으로 그 호출을 dry-run 이라고 선언했을 때.
      const { result, marked } = call;
      const outcome: AuditOutcome =
        marked === 'refused' ? 'refused'
        : result.isError ? 'error'
        : marked === 'preview' || isDeclaredPreview(meta.name, args ?? {}) ? 'preview'
        : 'ok';
      if (audit) write(outcome, outcome === 'ok' || outcome === 'preview' ? undefined : resultMessage(result));
      if (outcome === 'ok') void finish?.();
      return result;
    };
  };
}
