import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import type { ToolManifest } from '../lib/package-root.js';
import { resolveToolsets } from '../lib/toolsets.js';
import { createToolRegistrar, type ToolRegistrar } from '../lib/tool-registrar.js';
import { appendAudit, auditDir, previewWhen, readAudit, redactArgs, unconfirmed, type AuditRecord } from '../lib/audit-log.js';

/**
 * 실행 기록 — 쓰기·파괴적 호출마다 한 줄, dry-run·거절도 남고, 비밀·결과 본문은 남지 않고, 기록 실패가
 * 도구를 실패시키지 않는다.
 */
const manifest: ToolManifest = {
  total: 9,
  alwaysOn: ['store'],
  toolsets: {},
  domains: {
    store: {
      label: 'Store',
      credential: '-',
      summary: '-',
      tools: ['store_read', 'store_write', 'store_delete', 'store_fail', 'store_throw', 'store_own', 'store_plan', 'store_visible', 'store_phase'],
      write: ['store_write', 'store_fail', 'store_throw', 'store_plan', 'store_visible', 'store_phase'],
      destructive: ['store_delete', 'store_own'],
      ownGate: ['store_own'],
    },
  },
};

// 비밀 키에 문자열 리터럴을 바로 쓰면 plugin-scanner 가 HARDCODED_SECRET(high)로 본다 — 값은 실행 때 만든다.
const FILLER = randomBytes(4).toString('hex');
const REDACTED = '(redacted)';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

async function boot(env: NodeJS.ProcessEnv) {
  const server = new McpServer({ name: 'audit-test', version: '0.0.0' });
  const registrar: ToolRegistrar = createToolRegistrar(server, {
    manifest,
    toolsets: resolveToolsets({}, manifest),
    env,
    serverId: 'social',
  });
  const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
  registrar.tool('store_read', 'r', {}, async () => text('read'));
  registrar.tool('store_write', 'w', { name: z.string(), apiToken: z.string().optional() }, async () => text('SECRET-RESULT'));
  registrar.tool('store_delete', 'd', { id: z.string() }, async () => text('deleted'));
  registrar.tool('store_fail', 'f', {}, async () => ({ ...text('upstream\n  said   no'), isError: true }));
  // 자체 확인을 가진 도구 — 플래그 없이 부르면 핸들러가 계획만 돌려준다 (정상 결과).
  const own = async (args: Record<string, unknown>) => text(args.confirm ? 'done' : 'plan only');
  registrar.tool('store_own', 'o', { confirm: z.boolean().optional() }, own);
  registrar.tool('store_plan', 'p', { confirm: z.boolean().default(false) }, own);
  // confirmVisible 은 공개 전환만 막는다 — 없어도 (비공개로) 실행된다.
  registrar.tool('store_visible', 'v', { confirmVisible: z.boolean().default(false) }, async () => text('uploaded'));
  // 일부 action 만 confirm 을 요구한다 — pause 는 confirm 없이 실행된다.
  registrar.tool('store_phase', 'ph', { action: z.enum(['pause', 'complete']), confirm: z.boolean().optional() }, async (a) =>
    a.action === 'complete' && !a.confirm ? text('plan only') : text('done'));
  registrar.tool('store_throw', 't', {}, async () => {
    throw new Error('boom');
  });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't', version: '0' });
  await Promise.all([server.connect(st), client.connect(ct)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

const records = (env: NodeJS.ProcessEnv) => readAudit({ since: new Date(0), limit: 100 }, env).records;

describe('registrar → 실행 기록', () => {
  it('같은 SDK 컨텍스트로 겹친 미리보기와 실행도 각각의 결과를 기록한다', async () => {
    const env = { MIMI_SEED_AUDIT_DIR: dir, MIMI_SEED_APPROVAL: 'off' };
    type Call = (args: Record<string, unknown>, extra: object) => Promise<unknown>;
    let call!: Call;
    const server = { registerTool(_name: string, _schema: unknown, run: Call) { call = run; } } as unknown as McpServer;
    const registrar = createToolRegistrar(server, { manifest, toolsets: resolveToolsets({}, manifest), env });
    registrar.tool('store_delete', 'delete', { id: z.string() }, async () => ({ content: [] }));
    const shared = {};
    await Promise.all([call({ id: 'preview' }, shared), call({ id: 'execute', confirm: true }, shared)]);
    expect(records(env)).toEqual(expect.arrayContaining([
      expect.objectContaining({ args: { id: 'preview' }, outcome: 'preview' }),
      expect.objectContaining({ args: expect.objectContaining({ id: 'execute' }), outcome: 'ok' }),
    ]));
  });

  it('호출마다 결과를 남긴다 — ok · error · threw · preview, 읽기 도구는 남기지 않는다', async () => {
    const env = { MIMI_SEED_AUDIT_DIR: dir, MIMI_SEED_APPROVAL: 'off' };
    const t = await boot(env);
    await t.client.callTool({ name: 'store_read', arguments: {} });
    await t.client.callTool({ name: 'store_write', arguments: { name: 'a', apiToken: FILLER } });
    await t.client.callTool({ name: 'store_fail', arguments: {} });
    await t.client.callTool({ name: 'store_throw', arguments: {} });
    await t.client.callTool({ name: 'store_delete', arguments: { id: 'x' } });
    await t.client.callTool({ name: 'store_delete', arguments: { id: 'x', confirm: true } });
    await t.close();

    const recs = records(env);
    const byTool = (tool: string) => recs.filter((r) => r.tool === tool).map((r) => r.outcome);
    expect(byTool('store_read')).toEqual([]);
    expect(byTool('store_write')).toEqual(['ok']);
    expect(byTool('store_fail')).toEqual(['error']);
    expect(byTool('store_throw')).toEqual(['threw']);
    expect(byTool('store_delete').sort()).toEqual(['ok', 'preview']);

    const write = recs.find((r) => r.tool === 'store_write')!;
    expect(write).toMatchObject({ server: 'social', kind: 'write', approval: 'off', args: { name: 'a', apiToken: REDACTED } });
    expect(recs.find((r) => r.tool === 'store_fail')!.message).toBe('upstream said no');
    expect(recs.find((r) => r.tool === 'store_throw')!.message).toContain('boom');

    const raw = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('');
    expect(raw).not.toContain(FILLER);
    expect(raw).not.toContain('SECRET-RESULT');
  });

  it('사람 승인을 받지 못하면 refused 로 남는다', async () => {
    // 이 테스트 클라이언트는 elicitation 을 지원하지 않는다 — required 면 실행하지 않는다.
    const env = { MIMI_SEED_AUDIT_DIR: dir, MIMI_SEED_APPROVAL: 'required' };
    const t = await boot(env);
    const r = await t.client.callTool({ name: 'store_delete', arguments: { id: 'x', confirm: true } });
    await t.close();
    expect(JSON.stringify(r.content)).not.toContain('deleted');
    expect(records(env).map((x) => x.outcome)).toEqual(['refused']);
  });

  it('MIMI_SEED_AUDIT=off 면 아무것도 쓰지 않는다', async () => {
    const env = { MIMI_SEED_AUDIT_DIR: dir, MIMI_SEED_AUDIT: 'off', MIMI_SEED_APPROVAL: 'off' };
    expect(auditDir(env)).toBeNull();
    const t = await boot(env);
    await t.client.callTool({ name: 'store_write', arguments: { name: 'a' } });
    await t.close();
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(readAudit({ since: new Date(0), limit: 10 }, env).disabled).toBe(true);
  });

  it('기록할 수 없어도 도구 호출은 성공한다', async () => {
    const file = path.join(dir, 'not-a-dir');
    fs.writeFileSync(file, '');
    const t = await boot({ MIMI_SEED_AUDIT_DIR: file, MIMI_SEED_APPROVAL: 'off' });
    const r = await t.client.callTool({ name: 'store_write', arguments: { name: 'a' } });
    await t.close();
    expect(r.isError).toBeFalsy();
  });
});

describe('자체 확인을 가진 도구', () => {
  // 레지스트라 가드를 거치지 않으니 핸들러의 dry-run 이 성공 결과로 온다. preview 는 도구가 previewWhen 으로
  // 선언한 호출에만 붙는다 — 플래그 이름으로 짐작하지 않는다 (preview = "아무것도 바뀌지 않았다" 의 보장).
  previewWhen('store_own', unconfirmed);
  previewWhen('store_plan', unconfirmed);
  previewWhen('store_phase', (a) => a.action === 'complete' && a.confirm !== true);
  previewWhen('store_fail', () => true);

  it('선언한 dry-run 은 preview, 확인하면 ok, 선언 없는 플래그는 ok', async () => {
    const env = { MIMI_SEED_AUDIT_DIR: dir, MIMI_SEED_APPROVAL: 'off' };
    const t = await boot(env);
    await t.client.callTool({ name: 'store_own', arguments: {} });
    await t.client.callTool({ name: 'store_own', arguments: { confirm: true } });
    await t.client.callTool({ name: 'store_plan', arguments: { confirm: false } });
    await t.client.callTool({ name: 'store_visible', arguments: {} });
    await t.client.callTool({ name: 'store_phase', arguments: { action: 'pause' } });
    await t.client.callTool({ name: 'store_phase', arguments: { action: 'complete' } });
    await t.client.callTool({ name: 'store_fail', arguments: {} });
    await t.close();
    const recs = records(env);
    const by = (tool: string) => recs.filter((r) => r.tool === tool).map((r) => r.outcome).sort();
    expect(by('store_own')).toEqual(['ok', 'preview']);
    expect(by('store_plan')).toEqual(['preview']);
    expect(by('store_visible')).toEqual(['ok']);
    // pause 는 실제로 바뀐다 — confirm 이 없어도 preview 가 아니다.
    expect(by('store_phase')).toEqual(['ok', 'preview']);
    // 오류 결과는 선언된 dry-run 이어도 error.
    expect(by('store_fail')).toEqual(['error']);
  });
});

describe('redactArgs', () => {
  it('중첩된 비밀 키도 가리고 긴 문자열은 자른다', () => {
    const out = redactArgs(
      { a: { password: FILLER, deep: [{ secret: FILLER }] }, long: 'x'.repeat(400), gone: undefined },
      (k) => /password|secret/i.test(k),
    );
    expect(out).toEqual({ a: { password: REDACTED, deep: [{ secret: REDACTED }] }, long: `${'x'.repeat(300)}…(400)` });
  });
});

describe('readAudit', () => {
  const rec = (ts: string, tool: string, extra: Partial<AuditRecord> = {}): AuditRecord => ({
    ts, server: 'main', tool, kind: 'write', outcome: 'ok', approval: 'auto', args: {}, ms: 1, ...extra,
  });

  it('달을 넘어 최신 것부터 읽고, 기간·도구 접두어·결과·서버로 거른다', () => {
    const env = { MIMI_SEED_AUDIT_DIR: dir };
    appendAudit(rec('2026-10-20T00:00:00.000Z', 'playstore_old'), env);
    appendAudit(rec('2026-11-30T00:00:00.000Z', 'playstore_a'), env);
    appendAudit(rec('2026-12-02T00:00:00.000Z', 'appstore_b', { server: 'social' }), env);
    appendAudit(rec('2026-12-01T00:00:00.000Z', 'playstore_c', { outcome: 'preview' }), env);
    fs.appendFileSync(path.join(dir, 'tools-2026-12.jsonl'), 'not json\n');
    const now = new Date('2026-12-03T00:00:00Z');
    const since = new Date('2026-11-01T00:00:00Z');

    const all = readAudit({ since, limit: 10 }, env, now);
    expect(all.records.map((r) => r.tool)).toEqual(['appstore_b', 'playstore_c', 'playstore_a']);
    expect(all.skipped).toBe(1);
    expect(readAudit({ since, tool: 'playstore_', limit: 10 }, env, now).records.map((r) => r.tool)).toEqual(['playstore_c', 'playstore_a']);
    expect(readAudit({ since, tool: 'playstore_a', limit: 10 }, env, now).records).toHaveLength(1);
    expect(readAudit({ since, outcomes: ['ok'], limit: 10 }, env, now).records.map((r) => r.tool)).toEqual(['appstore_b', 'playstore_a']);
    expect(readAudit({ since, server: 'social', limit: 10 }, env, now).records.map((r) => r.tool)).toEqual(['appstore_b']);
    const limited = readAudit({ since, limit: 1 }, env, now);
    expect(limited.records).toHaveLength(1);
    expect(limited.total).toBe(3);
  });
});
