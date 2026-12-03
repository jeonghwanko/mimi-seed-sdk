import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 도구 실행 기록 — 쓰기·파괴적 도구(와 manifest `approval` 도구) 호출 한 번이 JSON 한 줄이다.
 *
 * 에이전트에게 운영을 맡기면 "무엇을 언제 바꿨나" 를 사람이 나중에 볼 수 있어야 한다. 승인 대화상자는 그 순간만
 * 보이고, 대화 기록은 클라이언트마다 다르고 지워진다. 그래서 서버가 직접 남긴다.
 *
 * - 위치: `~/.mimi-seed/audit/tools-YYYY-MM.jsonl` (월별). `MIMI_SEED_AUDIT_DIR` 로 바꾸고, `MIMI_SEED_AUDIT=off` 로 끈다.
 * - **덧붙이기만 한다** (원자적 쓰기의 임시 파일 + rename 을 쓰지 않는다). 메인·소셜 서버와 여러 세션이 같은 파일에
 *   동시에 쓰므로, 통째로 바꿔 쓰면 서로의 줄을 지운다. 한 줄은 한 번의 append 로 쓴다.
 * - 인자는 승인 화면과 같은 규칙으로 비밀을 가리고(키 이름 기준, 중첩 포함), 긴 문자열은 자른다. **결과 본문은
 *   남기지 않는다** — `iam_create_key` 같은 도구는 결과에 비밀을 돌려준다.
 * - 기록 실패가 도구 호출을 실패시키지 않는다. stderr 에 한 번 경고하고 넘어간다 (stdout 은 MCP 프로토콜 전용).
 */

export const AUDIT_DIR_ENV = 'MIMI_SEED_AUDIT_DIR';
export const AUDIT_ENV = 'MIMI_SEED_AUDIT';

/**
 * - `preview`: 레지스트라의 confirm 가드가 실행 없이 dry-run 만 돌려줬다.
 * - `refused`: 사람 승인이 거절됐거나(또는 받을 수 없어) 실행하지 않았다.
 * - `ok` / `error`: 핸들러가 실행됐고 결과가 성공 / `isError` 였다.
 * - `threw`: 핸들러가 예외를 던졌다 (SDK 가 오류 결과로 바꾼다).
 */
export type AuditOutcome = 'preview' | 'refused' | 'ok' | 'error' | 'threw';

export interface AuditRecord {
  /** ISO 시각 (UTC). */
  ts: string;
  /** 'main' | 'social' — 어느 MCP 서버에서 불렸나. */
  server: string;
  /** 불린 이름 그대로 (폐기 예정 별칭이면 별칭). */
  tool: string;
  kind: 'write' | 'destructive' | 'read';
  outcome: AuditOutcome;
  /** 그때의 `MIMI_SEED_APPROVAL` 모드. */
  approval: string;
  /** 비밀을 가리고 자른 인자. 확인 플래그(confirm*)도 그대로 남는다 — 무엇을 확인하고 실행했는지 보인다. */
  args: Record<string, unknown>;
  ms: number;
  /** 실패 메시지 한 줄 (error / threw / refused). */
  message?: string;
}

const MAX_STRING = 300;
const MAX_MESSAGE = 300;

export function auditDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const off = (env[AUDIT_ENV] ?? process.env[AUDIT_ENV] ?? '').trim().toLowerCase();
  if (off === 'off' || off === '0' || off === 'false') return null;
  const dir = env[AUDIT_DIR_ENV] ?? process.env[AUDIT_DIR_ENV];
  return dir?.trim() ? path.resolve(dir.trim()) : path.join(os.homedir(), '.mimi-seed', 'audit');
}

const fileFor = (dir: string, d: Date) =>
  path.join(dir, `tools-${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}.jsonl`);

/** 비밀처럼 보이는 키 (tool-registrar 의 SECRET_KEY 와 같은 규칙을 넘겨받는다). */
export function redactArgs(args: Record<string, unknown>, isSecretKey: (key: string) => boolean): Record<string, unknown> {
  const walk = (value: unknown, depth: number): unknown => {
    if (typeof value === 'string') {
      return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…(${value.length})` : value;
    }
    if (depth > 4) return '(…)';
    if (Array.isArray(value)) return value.slice(0, 20).map((v) => walk(v, depth + 1));
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, isSecretKey(k) ? '(redacted)' : walk(v, depth + 1)]),
      );
    }
    return value;
  };
  return Object.fromEntries(
    Object.entries(args)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k, isSecretKey(k) ? '(redacted)' : walk(v, 0)]),
  );
}

export const oneLineMessage = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE);

let warned = false;

/** 한 줄 덧붙인다. 실패하면 stderr 에 한 번만 알리고 조용히 넘어간다 — 기록 때문에 도구가 실패하지 않는다. */
export function appendAudit(record: AuditRecord, env: NodeJS.ProcessEnv = process.env): void {
  const dir = auditDir(env);
  if (!dir) return;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(fileFor(dir, new Date(record.ts)), `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch (e) {
    if (!warned) {
      warned = true;
      process.stderr.write(`[mimi-seed] tool audit log not written (${(e as Error).message}) — set ${AUDIT_ENV}=off to silence\n`);
    }
  }
}

export interface AuditQuery {
  /** 이 시각(포함) 이후. */
  since: Date;
  /** 정확한 이름, 또는 `_` 로 끝나면 접두어 (예: `playstore_`). */
  tool?: string;
  outcomes?: AuditOutcome[];
  server?: string;
  limit: number;
}

/** 최신 것부터. 읽을 수 없는 줄은 건너뛰고 수를 센다. */
export function readAudit(query: AuditQuery, env: NodeJS.ProcessEnv = process.env, now: Date = new Date()) {
  const dir = auditDir(env);
  const out: AuditRecord[] = [];
  let skipped = 0;
  if (!dir) return { dir, records: out, skipped, disabled: true };
  // 이번 달부터 since 가 든 달까지 거꾸로.
  const months: Date[] = [];
  for (
    let d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    d >= new Date(Date.UTC(query.since.getUTCFullYear(), query.since.getUTCMonth(), 1));
    d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1))
  ) months.push(d);
  const matchTool = (name: string) =>
    !query.tool || (query.tool.endsWith('_') ? name.startsWith(query.tool) : name === query.tool);
  for (const month of months) {
    let text: string;
    try {
      text = fs.readFileSync(fileFor(dir, month), 'utf8');
    } catch (e) {
      // 그 달에 기록이 없으면 파일도 없다 — 정상. 권한 같은 다른 실패는 "기록 없음" 으로 숨기지 않고 알린다.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw e;
    }
    const lines = text.split('\n').filter((l) => l.trim());
    for (let i = lines.length - 1; i >= 0; i--) {
      let rec: AuditRecord;
      try {
        rec = JSON.parse(lines[i]) as AuditRecord;
      } catch {
        skipped++;
        continue;
      }
      if (typeof rec?.ts !== 'string' || typeof rec.tool !== 'string') {
        skipped++;
        continue;
      }
      if (new Date(rec.ts) < query.since) continue;
      if (!matchTool(rec.tool)) continue;
      if (query.outcomes?.length && !query.outcomes.includes(rec.outcome)) continue;
      if (query.server && rec.server !== query.server) continue;
      out.push(rec);
    }
  }
  // 같은 달 안에서도 두 서버가 번갈아 쓰므로 시각으로 다시 정렬한다.
  out.sort((a, b) => b.ts.localeCompare(a.ts));
  return { dir, records: out.slice(0, query.limit), skipped, disabled: false, total: out.length };
}

/**
 * 도구가 **스스로** dry-run 을 돌려주는 호출을 선언한다 (ownGate · 자체 confirm 을 가진 쓰기 도구). 레지스트라의 confirm
 * 가드를 거치지 않는 도구는 계획만 돌려줘도 평범한 성공 결과라, 선언이 없으면 기록은 `ok` 다.
 *
 * 규칙: `preview` 는 "아무것도 바뀌지 않았다" 는 **보장** 이다. 술어가 true 인 호출에서 그 도구는 어떤 부작용도 내면
 * 안 된다 — 확실하지 않으면 선언하지 않는다(`ok` 로 남는 쪽이 안전하다: 과대 보고일 뿐 숨기지 않는다).
 * 확인 플래그를 가진 도구가 선언도, `PREVIEW_NOT_DECLARED` 의 이유도 없으면 audit-preview.test.ts 가 실패한다.
 */
const previewPredicates = new Map<string, (args: Record<string, unknown>) => boolean>();

export function previewWhen(tool: string, isPreview: (args: Record<string, unknown>) => boolean): void {
  previewPredicates.set(tool, isPreview);
}

/** 가장 흔한 모양 — `confirm` 이 true 가 아니면 계획만. */
export const unconfirmed = (args: Record<string, unknown>) => args.confirm !== true;

export function isDeclaredPreview(tool: string, args: Record<string, unknown>): boolean {
  return previewPredicates.get(tool)?.(args) ?? false;
}

export const declaredPreviewTools = () => new Set(previewPredicates.keys());
