import { beginActivity, type DailySlot } from '#core/usage.js';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import type { ToolManifest } from '../lib/package-root.js';
import { resolveToolsets } from '../lib/toolsets.js';
import {
  CONFIRM_PREVIEW_MARKER,
  annotationsFor,
  effectiveHints,
  buildToolIndex,
  createToolRegistrar,
  previewValue,
  toolTitle,
  type ToolRegistrar,
} from '../lib/tool-registrar.js';

/**
 * 레지스트라 단위 테스트 — 가짜 manifest 로 규칙만 본다. 실제 manifest ↔ 서버 정합은
 * tool-manifest.test.ts, 파괴적 도구 전수 가드는 destructive-confirm.test.ts 가 맡는다.
 */
const manifest: ToolManifest = {
  total: 7,
  alwaysOn: ['core'],
  toolsets: { bundle: ['store'] },
  alsoInToolsets: { other_read: ['store'] },
  deprecated: { store_old_write: 'store_write' },
  domains: {
    core: { label: 'Core', credential: '-', summary: '-', tools: ['core_read'], local: ['core_read'] },
    store: {
      label: 'Store',
      credential: '-',
      summary: '-',
      tools: ['store_write', 'store_old_write', 'store_delete', 'store_own', 'playstore_submit_release'],
      write: ['store_write', 'store_old_write'],
      destructive: ['store_delete', 'store_own', 'playstore_submit_release'],
      ownGate: ['store_own'],
      idempotent: ['store_write', 'store_old_write'],
    },
    other: { label: 'Other', credential: '-', summary: '-', tools: ['other_read'] },
  },
};

async function boot(register: (r: ToolRegistrar) => void, env: NodeJS.ProcessEnv = {}) {
  const server = new McpServer({ name: 'registrar-test', version: '0.0.0' });
  const registrar = createToolRegistrar(server, { manifest, toolsets: resolveToolsets(env, manifest) });
  register(registrar);
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 't', version: '0' });
  await Promise.all([server.connect(st), client.connect(ct)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

const ok = (text: string) => async (_args?: Record<string, unknown>) => ({ content: [{ type: 'text' as const, text }] });

describe('annotations — manifest 분류에서 파생', () => {
  const index = buildToolIndex(manifest);

  it('읽기 / 쓰기 / 파괴적 / 로컬 / idempotent 를 힌트로 옮긴다 (실효값 = 생략 시 명세 기본값)', () => {
    expect(effectiveHints(annotationsFor(index.get('core_read')!))).toEqual({
      readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false,
    });
    expect(effectiveHints(annotationsFor(index.get('store_write')!))).toEqual({
      readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true,
    });
    expect(effectiveHints(annotationsFor(index.get('store_delete')!))).toEqual({
      readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true,
    });
  });

  it('명세 기본값과 같은 힌트는 싣지 않는다 — destructiveHint 만은 항상 명시한다', () => {
    const { title: _readTitle, ...read } = annotationsFor(index.get('core_read')!);
    expect(read).toEqual({ readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false });
    const { title: _deleteTitle, ...destructive } = annotationsFor(index.get('store_delete')!);
    expect(destructive).toEqual({ destructiveHint: true });
    const { title: _writeTitle, ...write } = annotationsFor(index.get('store_write')!);
    expect(write).toEqual({ destructiveHint: false, idempotentHint: true });
  });

  it('title 은 브랜드 접두를 사람이 읽는 이름으로 바꾼다', () => {
    expect(toolTitle('playstore_submit_release')).toBe('Play Store: Submit release');
    expect(toolTitle('appstore_create_inapp_purchase')).toBe('App Store: Create inapp purchase');
    expect(toolTitle('tiktok_business_publish_video')).toBe('TikTok Business: Publish video');
    expect(toolTitle('release_status')).toBe('Release status');
    expect(annotationsFor(index.get('store_old_write')!).title).toMatch(/\(deprecated\)$/);
  });
});

describe('previewValue — dry-run 인자 표시', () => {
  // 마스킹 표식은 상수로 둔다 — 비밀 키 이름 바로 뒤에 따옴표 리터럴을 쓰면 공개 리포 시크릿 스캐너가
  // 하드코딩된 비밀로 오탐한다 (테스트 값은 example-… 처럼 스캐너가 아는 자리표시자 형태로 쓴다).
  const REDACTED = '(redacted)';

  it('최상위 비밀 키는 통째로 가린다 (기존 동작)', () => {
    expect(previewValue('token', 'abc')).toBe(REDACTED);
    expect(previewValue('keystore_base64', 'eA==')).toBe(REDACTED);
  });

  it('중첩 객체·배열 안의 비밀처럼 보이는 키도 가리고 나머지는 그대로 보여준다', () => {
    const shown = previewValue('parameters', { DEPLOY_TOKEN: 'example-secret', platform: 'android', nested: [{ password: 'p' }] });
    expect(shown).not.toContain('example-secret');
    expect(JSON.parse(shown)).toEqual({ DEPLOY_TOKEN: REDACTED, platform: 'android', nested: [{ password: REDACTED }] });
  });

  it('비밀 키가 없는 값은 예전과 똑같이 보인다', () => {
    expect(previewValue('status', 'completed')).toBe('completed');
    expect(previewValue('imageUrls', ['https://example.com/a.png'])).toBe('["https://example.com/a.png"]');
    expect(previewValue('localizations', { ko: { whatsNew: 'x' } })).toBe('{"ko":{"whatsNew":"x"}}');
  });
});

describe('createToolRegistrar', () => {
  it('manifest 에 없는 이름은 throw — 인벤토리 누락을 즉시 드러낸다', async () => {
    await expect(boot((r) => r.tool('ghost_tool', 'd', {}, ok('x')))).rejects.toThrow(/not in tool-manifest\.json/);
  });

  it('폐기 별칭을 register 파일에서 직접 등록하면 throw — 레지스트라가 자동 등록한다', async () => {
    await expect(boot((r) => r.tool('store_old_write', 'd', {}, ok('x')))).rejects.toThrow(/deprecated alias/);
  });

  it('registerTool 로 등록하고 annotations·title 을 싣는다', async () => {
    const { client, close } = await boot((r) => r.tool('core_read', '읽기', { id: z.string() }, ok('read')));
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(1);
      expect(tools[0]).toMatchObject({
        name: 'core_read',
        title: 'Core read',
        annotations: { readOnlyHint: true, openWorldHint: false },
      });
    } finally {
      await close();
    }
  });

  it('파괴적 도구: confirm 을 주입하고, confirm 없이는 핸들러를 부르지 않는다', async () => {
    const handler = vi.fn(ok('deleted'));
    const { client, close } = await boot((r) => r.tool('store_delete', '삭제', { id: z.string() }, handler));
    try {
      const { tools } = await client.listTools();
      expect(Object.keys(tools[0].inputSchema.properties ?? {})).toEqual(['id', 'confirm']);
      expect(tools[0].description).toMatch(/confirm: true/);

      const preview = await client.callTool({ name: 'store_delete', arguments: { id: 'a', confirm: false } });
      expect(JSON.stringify(preview.content)).toContain(CONFIRM_PREVIEW_MARKER);
      expect(handler).not.toHaveBeenCalled();

      const done = await client.callTool({ name: 'store_delete', arguments: { id: 'a', confirm: true } });
      expect(JSON.stringify(done.content)).toContain('deleted');
      expect(handler).toHaveBeenCalledTimes(1);
      // 정확히 일치 — 주입한 confirm 은 레지스트라의 것이라 핸들러에 넘기지 않는다 (아래 테스트).
      expect(handler.mock.calls[0][0]).toEqual({ id: 'a' });
    } finally {
      await close();
    }
  });

  // 회귀: 넘기던 시절 `({ id, ...fields })` 로 남은 인자를 API 본문에 싣는 핸들러가 `confirm` 까지 보내
  // App Store 가 409 `'confirm' is not an attribute on the resource` 로 거부했다 (appstore_update_localization).
  it('파괴적 도구: 주입한 confirm 은 핸들러에 넘기지 않는다 — 남은 인자를 통째로 쓰는 핸들러가 API 로 새지 않게', async () => {
    const sent: Array<Record<string, unknown>> = [];
    const { client, close } = await boot((r) =>
      r.tool(
        'store_delete',
        '수정',
        { id: z.string(), text: z.string().optional(), confirmCreate: z.boolean().optional() },
        async ({ id: _id, ...fields }) => {
          sent.push(fields);
          return { content: [{ type: 'text' as const, text: 'patched' }] };
        },
      ),
    );
    try {
      const done = await client.callTool({
        name: 'store_delete',
        arguments: { id: 'a', text: 'hello', confirmCreate: true, confirm: true },
      });
      expect(JSON.stringify(done.content)).toContain('patched');
      // 도구가 스스로 선언한 확인 플래그(confirmCreate)는 도구의 것이라 그대로 간다 — 빼는 것은 주입한 `confirm` 하나.
      expect(sent).toEqual([{ text: 'hello', confirmCreate: true }]);
    } finally {
      await close();
    }
  });

  it('ownGate 로 선언된 도구는 자기 confirm 을 쓰고 가드를 겹치지 않는다', async () => {
    const handler = vi.fn(ok('own preview'));
    const { client, close } = await boot((r) =>
      r.tool('store_own', '삭제', { id: z.string(), confirmPublish: z.boolean().default(false) }, handler),
    );
    try {
      const res = await client.callTool({ name: 'store_own', arguments: { id: 'a' } });
      expect(JSON.stringify(res.content)).toContain('own preview');
      expect(handler).toHaveBeenCalledTimes(1);
      // 자기 확인 플래그는 도구의 것 — 레지스트라가 건드리지 않는다 (true 로 와도 그대로 받는다).
      expect(handler.mock.calls[0][0]).toEqual({ id: 'a', confirmPublish: false });
      await client.callTool({ name: 'store_own', arguments: { id: 'a', confirmPublish: true } });
      expect(handler.mock.calls[1][0]).toEqual({ id: 'a', confirmPublish: true });
    } finally {
      await close();
    }
  });

  it('confirm 파라미터만 있고 ownGate 선언이 없는 destructive 도구는 throw — 일부 경로만 막는 도구가 조용히 통과하지 않게', async () => {
    await expect(
      boot((r) => r.tool('store_delete', 'd', { confirmVisible: z.boolean().default(false) }, ok('x'))),
    ).rejects.toThrow(/ownGate/);
  });

  it('ownGate 인데 confirm 파라미터가 없으면 throw', async () => {
    await expect(boot((r) => r.tool('store_own', 'd', { id: z.string() }, ok('x')))).rejects.toThrow(/ownGate/);
  });

  it('status="draft" 도 예외 없이 confirm 을 요구한다', async () => {
    const handler = vi.fn(ok('submitted'));
    const { client, close } = await boot((r) =>
      r.tool('playstore_submit_release', '제출', { status: z.string().optional() }, handler),
    );
    try {
      const draft = await client.callTool({ name: 'playstore_submit_release', arguments: { status: 'draft' } });
      expect(JSON.stringify(draft.content)).toContain(CONFIRM_PREVIEW_MARKER);
      expect(handler).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });
  it('폐기 별칭을 정식 도구의 스키마·핸들러로 함께 등록한다', async () => {
    const handler = vi.fn(ok('wrote'));
    const { client, close } = await boot((r) => r.tool('store_write', '쓰기', { v: z.string() }, handler));
    try {
      const { tools } = await client.listTools();
      const alias = tools.find((t) => t.name === 'store_old_write')!;
      expect(alias.description).toMatch(/^\[DEPRECATED — use store_write; removed in the next minor release\] 쓰기/);
      expect(alias.inputSchema).toEqual(tools.find((t) => t.name === 'store_write')!.inputSchema);
      await client.callTool({ name: 'store_old_write', arguments: { v: '1' } });
      expect(handler).toHaveBeenCalledWith(expect.objectContaining({ v: '1' }), expect.anything());
    } finally {
      await close();
    }
  });

  it('꺼진 도메인의 도구(와 그 별칭)는 등록하지 않고, alwaysOn 은 남는다', async () => {
    const { client, close } = await boot(
      (r) => {
        r.tool('core_read', 'c', {}, ok('c'));
        r.tool('store_write', 'w', {}, ok('w'));
        r.tool('other_read', 'o', {}, ok('o'));
      },
      { MIMI_SEED_TOOLSETS: 'other' },
    );
    try {
      const names = (await client.listTools()).tools.map((t) => t.name).sort();
      expect(names).toEqual(['core_read', 'other_read']);
    } finally {
      await close();
    }
  });

  it('alsoInToolsets: 다른 도메인 도구도 그 toolset 으로 켜지고, 그 toolset 을 exclude 하면 꺼진다', async () => {
    const register = (r: ToolRegistrar) => {
      r.tool('core_read', 'c', {}, ok('c'));
      r.tool('store_write', 'w', {}, ok('w'));
      r.tool('other_read', 'o', {}, ok('o'));
    };
    const names = async (env: NodeJS.ProcessEnv) => {
      const { client, close } = await boot(register, env);
      try {
        return (await client.listTools()).tools.map((t) => t.name).sort();
      } finally {
        await close();
      }
    };
    expect(await names({ MIMI_SEED_TOOLSETS: 'store' })).toEqual(['core_read', 'other_read', 'store_old_write', 'store_write']);
    expect(await names({ MIMI_SEED_TOOLSETS_EXCLUDE: 'store' })).toEqual(['core_read']);
  });});

describe('SDK usage consent at the registrar', () => {
  it.each(['main', 'social'])('counts successful %s calls without arguments, previews or errors', async (serverId) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mimi-usage-'));
    const homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(home);
    const send = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', send);
    const server = new McpServer({ name: 'usage-test', version: '0' });
    const client = new Client({ name: 't', version: '0' });
    try {
      const env: NodeJS.ProcessEnv = { MIMI_SEED_AUDIT_DIR: home, GITHUB_ACTIONS: 'true' };
      const r = createToolRegistrar(server, { manifest, toolsets: resolveToolsets(env, manifest), env, serverId });
      r.tool('core_read', 'read', { value: z.string() }, ok('private response'));
      r.tool('store_delete', 'delete', {}, ok('deleted'));
      r.tool('other_read', 'error', {}, async () => ({ isError: true, content: [] }));
      const [ct, st] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(st), client.connect(ct)]);
      const read = () => client.callTool({ name: 'core_read', arguments: { value: 'private input' } });
      await read();
      const dir = path.join(home, '.mimi-seed');
      fs.mkdirSync(dir, { recursive: true });
      const settings = { installationId: randomUUID(), salt: randomUUID(), webBase: 'https://mimi-seed.oddbout.com', enabled: true };
      const save = (data: object) => fs.writeFileSync(path.join(dir, 'telemetry.json'), JSON.stringify(data));
      save(settings);
      await read();
      save({ ...settings, scope: 'sdk' });
      await client.listTools();
      await client.callTool({ name: 'store_delete', arguments: {} });
      await client.callTool({ name: 'other_read', arguments: {} });
      expect(send).not.toHaveBeenCalled();
      expect((await read()).content).toEqual([{ type: 'text', text: 'private response' }]);
      expect(send).toHaveBeenCalledOnce();
      expect(JSON.parse(send.mock.calls[0][1].body)).toEqual({
        schema: 2, installationId: settings.installationId, runId: expect.any(String),
        ci: true, command: serverId === 'social' ? 'social-mcp' : 'mcp',
      });
      await read();
      expect(send).toHaveBeenCalledOnce();
      // A new ID makes these opt-out checks independent of the per-day delivery limit.
      save({ ...settings, installationId: randomUUID(), scope: 'sdk' });
      env.MIMI_SEED_WEB_BASE = 'https://other.example.test';
      await read();
      delete env.MIMI_SEED_WEB_BASE;
      env.MIMI_SEED_TELEMETRY = '0';
      await read();
      delete env.MIMI_SEED_TELEMETRY;
      save({ enabled: false });
      await read();
      expect(send).toHaveBeenCalledOnce();
    } finally {
      await client.close();
      await server.close();
      vi.unstubAllGlobals();
      homeSpy.mockRestore();
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
});

it('coalesces concurrent calls, retries after a cooldown and resumes on the next UTC day', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mimi-slot-'));
  const homeSpy = vi.spyOn(os, 'homedir').mockReturnValue(home);
  const clock = vi.spyOn(Date, 'now');
  try {
    const dir = path.join(home, '.mimi-seed');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'telemetry.json'), JSON.stringify({
      installationId: randomUUID(), salt: randomUUID(), scope: 'sdk', enabled: true, webBase: 'https://mimi-seed.oddbout.com',
    }));
    const slot: DailySlot = {};
    const send = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValue({ ok: true });
    const call = () => beginActivity('mcp', {}, send, slot)?.();
    clock.mockReturnValue(1000);
    await Promise.all([call(), call(), call()]);
    expect(send).toHaveBeenCalledOnce();
    clock.mockReturnValue(61000);
    await call();
    clock.mockReturnValue(86399999);
    await call();
    expect(send).toHaveBeenCalledTimes(2);
    clock.mockReturnValue(86400000);
    await call();
    expect(send).toHaveBeenCalledTimes(3);
  } finally {
    clock.mockRestore();
    homeSpy.mockRestore();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
