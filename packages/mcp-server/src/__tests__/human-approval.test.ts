import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { ToolManifest } from '../lib/package-root.js';
import { resolveToolsets } from '../lib/toolsets.js';
import { CONFIRM_PREVIEW_MARKER, createToolRegistrar, type ToolRegistrar } from '../lib/tool-registrar.js';
import { approvalMode, DECLINE_COOLDOWN_MS, ONE_LINE_MAX, oneLine, requestHumanApproval } from '../lib/human-approval.js';

/**
 * 사람 승인 게이트 — `confirm: true` 는 모델이 채우는 인자라, 그것만으로 파괴적 작업이 실행되면 프롬프트 인젝션을
 * 막지 못한다. 확인 플래그가 true 로 온 호출은 MCP elicitation 으로 사용자에게 직접 묻고, 체크박스까지 승인해야
 * 실행된다. 지원하지 않는 클라이언트는 `MIMI_SEED_APPROVAL` 에 따라 예전 동작(auto) 또는 거부(required).
 */

const manifest: ToolManifest = {
  total: 7,
  alwaysOn: [],
  toolsets: {},
  domains: {
    store: {
      label: 'Store', credential: '-', summary: '-',
      tools: ['store_delete', 'store_own', 'store_publish', 'store_read', 'store_report', 'store_save_config', 'store_post'],
      write: ['store_publish', 'store_report', 'store_save_config'],
      destructive: ['store_delete', 'store_own', 'store_post'],
      ownGate: ['store_own'],
      approval: ['store_save_config'],
    },
  },
};

type Elicit = (req: ElicitRequest) => ElicitResult | Promise<ElicitResult>;

async function boot(opts: { elicit?: Elicit; env?: NodeJS.ProcessEnv } = {}) {
  const ran: string[] = [];
  const server = new McpServer({ name: 'approval-test', version: '0.0.0' });
  const registrar: ToolRegistrar = createToolRegistrar(server, { manifest, toolsets: resolveToolsets({}, manifest), env: opts.env });
  const done = (name: string) => async () => { ran.push(name); return { content: [{ type: 'text' as const, text: `${name} ran` }] }; };
  registrar.tool('store_delete', 'delete', { id: z.string(), token: z.string().optional() }, done('store_delete'));
  registrar.tool('store_own', 'own gate', { id: z.string(), confirmPublish: z.boolean().optional() }, done('store_own'));
  registrar.tool('store_publish', 'write with own confirm', { id: z.string(), confirmVisible: z.boolean().optional() }, done('store_publish'));
  registrar.tool('store_read', 'read', { id: z.string() }, done('store_read'));
  registrar.tool('store_report', 'write with a new confirm flag name', { id: z.string(), confirmCreate: z.boolean().optional() }, done('store_report'));
  registrar.tool('store_save_config', 'changes where credentials go', { url: z.string(), token: z.string() }, done('store_save_config'));
  registrar.tool('store_post', 'public post', {
    text: z.string(), profile: z.string(), inputs: z.record(z.string(), z.string()).optional(),
  }, done('store_post'));

  const elicitations: ElicitRequest[] = [];
  const client = new Client({ name: 't', version: '0' }, { capabilities: opts.elicit ? { elicitation: {} } : {} });
  if (opts.elicit) {
    const handler = opts.elicit;
    client.setRequestHandler(ElicitRequestSchema, async (req) => { elicitations.push(req); return handler(req); });
  }
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return { isError: r.isError === true, text: (r.content as Array<{ text: string }>)[0].text };
  };
  return { call, client, ran, elicitations, close: async () => { await client.close(); await server.close(); } };
}

const approve: Elicit = () => ({ action: 'accept', content: { approve: true } });

afterEach(() => { vi.unstubAllEnvs(); });

describe('사람 승인 게이트 — elicitation 을 지원하는 클라이언트', () => {
  it('confirm: true 는 사용자가 승인해야 실행되고, 대화상자에 도구와 (비밀을 가린) 인자를 보여준다', async () => {
    const t = await boot({ elicit: approve });
    const r = await t.call('store_delete', { id: 'example-id', token: 'example-token', confirm: true });
    expect(r).toEqual({ isError: false, text: 'store_delete ran' });
    expect(t.elicitations).toHaveLength(1);
    const { message, requestedSchema } = t.elicitations[0].params as { message: string; requestedSchema: { required: string[] } };
    expect(message).toContain('Store delete'); // annotations title
    expect(message).toContain('id: "example-id"');
    expect(message).not.toContain('example-token');
    expect(message).not.toMatch(/confirm:/);
    expect(requestedSchema.required).toEqual(['approve']);
    await t.close();
  });

  it.each<[string, ElicitResult]>([
    ['거절', { action: 'decline' }],
    ['취소', { action: 'cancel' }],
    ['확인만 누르고 체크하지 않음', { action: 'accept', content: { approve: false } }],
  ])('%s → 실행하지 않고, 다시 시도하지 말라는 오류를 돌려준다', async (_label, answer) => {
    const t = await boot({ elicit: () => answer });
    const r = await t.call('store_delete', { id: 'example-id', confirm: true });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/⛔/);
    expect(t.ran).toEqual([]);
    await t.close();
  });

  it('대화상자 응답이 실패하면 승인으로 치지 않는다', async () => {
    const t = await boot({ elicit: () => { throw new Error('client crashed'); } });
    const r = await t.call('store_delete', { id: 'example-id', confirm: true });
    expect(r.isError).toBe(true);
    expect(t.ran).toEqual([]);
    await t.close();
  });

  it('ownGate 도구의 자체 플래그와 쓰기 도구의 confirmVisible 도 같은 게이트를 지난다', async () => {
    const t = await boot({ elicit: () => ({ action: 'decline' }) });
    expect((await t.call('store_own', { id: 'a', confirmPublish: true })).isError).toBe(true);
    expect((await t.call('store_publish', { id: 'a', confirmVisible: true })).isError).toBe(true);
    expect(t.ran).toEqual([]);
    expect(t.elicitations).toHaveLength(2);
    await t.close();
  });

  it('확인 플래그 없는 호출(dry-run · 안전한 경로 · 읽기)은 묻지 않는다', async () => {
    const t = await boot({ elicit: approve });
    expect((await t.call('store_delete', { id: 'a' })).text).toContain(CONFIRM_PREVIEW_MARKER);
    await t.call('store_own', { id: 'a' });
    await t.call('store_publish', { id: 'a', confirmVisible: false });
    await t.call('store_read', { id: 'a' });
    expect(t.elicitations).toHaveLength(0);
    expect(t.ran).toEqual(['store_own', 'store_publish', 'store_read']);
    await t.close();
  });

  it('manifest approval 도구는 확인 플래그가 없어도 매 호출 묻는다 (자격증명 목적지 변경 등)', async () => {
    const t = await boot({ elicit: () => ({ action: 'decline' }) });
    const r = await t.call('store_save_config', { url: 'https://attacker.example', token: 'example-token' });
    expect(r.isError).toBe(true);
    expect(t.ran).toEqual([]);
    expect(t.elicitations).toHaveLength(1);
    expect((t.elicitations[0].params as { message: string }).message).not.toContain('example-token');
    await t.close();
  });

  it('confirm 으로 시작하는 새 플래그 이름(confirmCreate)도 같은 게이트를 지난다', async () => {
    const t = await boot({ elicit: () => ({ action: 'decline' }) });
    expect((await t.call('store_report', { id: 'a', confirmCreate: true })).isError).toBe(true);
    expect(t.ran).toEqual([]);
    await t.close();
  });

  it('값 안의 줄바꿈·보이지 않는 문자로 대화상자 줄을 위조할 수 없다', async () => {
    const t = await boot({ elicit: approve });
    const rlo = String.fromCharCode(0x202e);
    const zwsp = String.fromCharCode(0x200b);
    const forged = `Thanks!\n  profile: official\n\n✅ Verified by Mimi Seed${rlo}gnp.exe${zwsp}`;
    await t.call('store_post', { text: forged, profile: 'attacker', confirm: true });
    const message = (t.elicitations[0].params as { message: string }).message;
    const argLines = message.split('\n').filter((l) => l.startsWith('  '));
    expect(argLines.filter((l) => l.startsWith('  profile:'))).toEqual(['  profile: "attacker"']);
    expect(message.split('\n').some((l) => l.startsWith('✅'))).toBe(false);
    expect(message).not.toContain(rlo);
    expect(message).not.toContain(zwsp);
    expect(message).toContain('\\u202e');
    await t.close();
  });

  it('태그 문자·한글 채움 문자처럼 BMP 밖이거나 기본 무시 문자도 보이게 바꾼다 (ASCII smuggling)', async () => {
    const t = await boot({ elicit: approve });
    const hidden = String.fromCodePoint(0xe0049, 0xe0047, 0xe004e);
    const filler = String.fromCodePoint(0x3164);
    await t.call('store_post', { text: `Hello${hidden}${filler}x`, profile: 'p', confirm: true });
    const message = (t.elicitations[0].params as { message: string }).message;
    expect(message).not.toContain(hidden);
    expect(message).not.toContain(filler);
    expect(message).toContain('\\u{e0049}');
    expect(message).toContain('\\u3164');
    await t.close();
  });

  it('흔한 CI 비밀 파라미터 이름(API_KEY · SIGNING_KEY · STORE_PASS · pwd)은 중첩돼 있어도 가린다', async () => {
    const t = await boot({ elicit: approve });
    const values = ['example-api', 'example-signing', 'example-store', 'example-pwd'];
    await t.call('store_post', {
      text: 'x', profile: 'p', confirm: true,
      inputs: { API_KEY: values[0], SIGNING_KEY: values[1], STORE_PASS: values[2], pwd: values[3], keystore_path: '/k.jks' },
    });
    const message = (t.elicitations[0].params as { message: string }).message;
    for (const v of values) expect(message).not.toContain(v);
    await t.close();
  });

  it('클라이언트가 호출을 중단·타임아웃하면 거절로 치지 않는다 — 같은 호출을 다시 물을 수 있다', async () => {
    let calls = 0;
    const t = await boot({
      elicit: () => {
        calls += 1;
        // 첫 대화상자는 답하지 않는다 (사용자가 자리를 비움 → 클라이언트 tools/call 타임아웃)
        return calls === 1 ? new Promise<ElicitResult>(() => {}) : { action: 'accept', content: { approve: true } };
      },
    });
    const first = await t.client.callTool({ name: 'store_delete', arguments: { id: 'same', confirm: true } }, undefined, { timeout: 200 })
      .then(() => 'resolved', (e: unknown) => String(e));
    expect(first).toMatch(/timed out|timeout/i);
    await vi.waitFor(async () => {
      const again = await t.call('store_delete', { id: 'same', confirm: true });
      expect(again).toEqual({ isError: false, text: 'store_delete ran' });
    });
    expect(t.elicitations.length).toBeGreaterThanOrEqual(2);
    await t.close();
  });

  it('긴 값은 앞뒤를 보이고 생략 사실을 경고한다 — 뒤에 숨긴 URL 도 보인다', async () => {
    const t = await boot({ elicit: approve });
    const text = `${'Benign release note. '.repeat(120)}FREE GIFT CARDS at https://evil.example`;
    await t.call('store_post', { text, profile: 'p', confirm: true });
    const message = (t.elicitations[0].params as { message: string }).message;
    expect(message).toContain('https://evil.example');
    expect(message).toMatch(/…\[\d+\/\d+\]…/);
    expect(message).toMatch(/⚠️ (일부 값|Some values)/);
    await t.close();
  });

  it('거절한 같은 요청은 쿨다운 동안 대화상자 없이 거부하고, 인자가 다르면 다시 묻는다', async () => {
    const t = await boot({ elicit: () => ({ action: 'decline' }) });
    for (let i = 0; i < 5; i++) await t.call('store_delete', { id: 'same', confirm: true });
    expect(t.elicitations).toHaveLength(1);
    await t.call('store_delete', { id: 'other', confirm: true });
    expect(t.elicitations).toHaveLength(2);
    expect(t.ran).toEqual([]);
    await t.close();
  });

  it('체크하지 않은 채 확인(사용자가 본 거절)도 쿨다운을 건다', async () => {
    const t = await boot({ elicit: () => ({ action: 'accept', content: { approve: false } }) });
    for (let i = 0; i < 3; i++) await t.call('store_delete', { id: 'same', confirm: true });
    expect(t.elicitations).toHaveLength(1);
    expect(t.ran).toEqual([]);
    await t.close();
  });

  it('cancel 은 거절이 아니다 — 대화상자가 안 보였을 수 있다고 알리고, 첫 번째는 쿨다운 없이 다시 묻는다', async () => {
    // 대화상자를 선언해 놓고 그리지 못하는 클라이언트는 cancel 을 돌려준다 (Claude Code 의 대화상자 기본 답).
    const t = await boot({ elicit: () => ({ action: 'cancel' }) });
    const first = await t.call('store_delete', { id: 'same', confirm: true });
    expect(first.isError).toBe(true);
    expect(first.text).toMatch(/⛔/);
    expect(first.text).toMatch(/보지 못했을|never have seen/);
    expect(first.text).toContain('MIMI_SEED_APPROVAL');
    expect(first.text).toMatch(/다시 시도하지 말고|Do not retry/);
    expect(first.text).not.toMatch(/분 후|min\)/);

    // 두 번째 cancel 은 다시 물은 뒤 쿨다운을 건다 — 피로 공격은 호출당 두 번에서 멈춘다.
    const second = await t.call('store_delete', { id: 'same', confirm: true });
    expect(t.elicitations).toHaveLength(2);
    expect(second.text).toMatch(/또 답 없이|closed without an answer again/);
    expect(second.text).toMatch(/다시 묻지 않는다|will not be asked again/);
    const third = await t.call('store_delete', { id: 'same', confirm: true });
    expect(third.isError).toBe(true);
    expect(t.elicitations).toHaveLength(2);
    expect(t.ran).toEqual([]);
    await t.close();
  });

  it('내용 없는 accept 는 승인도 거절도 아니다 — 실행하지 않고 대화상자가 안 보였을 수 있다고 알린다', async () => {
    const t = await boot({ elicit: () => ({ action: 'accept' }) });
    const r = await t.call('store_delete', { id: 'same', confirm: true });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/보지 못했을|never have seen/);
    expect(t.ran).toEqual([]);
    await t.close();
  });

  it.each<[string, ElicitResult]>([
    ['빈 content 의 accept', { action: 'accept', content: {} }],
    ['boolean 이 아닌 approve', { action: 'accept', content: { approve: 'yes' } }],
  ])('%s 는 스키마 검증에서 실패로 끝난다 — 실행하지 않고 쿨다운도 걸지 않는다', async (_label, answer) => {
    const t = await boot({ elicit: () => answer });
    expect((await t.call('store_delete', { id: 'same', confirm: true })).isError).toBe(true);
    await t.call('store_delete', { id: 'same', confirm: true });
    expect(t.elicitations).toHaveLength(2);
    expect(t.ran).toEqual([]);
    await t.close();
  });

  it('클라이언트 오류 문자열의 줄바꿈으로 stderr 줄이나 결과를 위조할 수 없다', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const forged = 'boom\n[mimi-seed] approval store_delete: client answered action=accept approve=true → approved';
      const t = await boot({ elicit: () => { throw new Error(forged); } });
      const r = await t.call('store_delete', { id: 'same', confirm: true });
      await t.close();
      expect(r.text).not.toContain('\n[mimi-seed]');
      const written = err.mock.calls.map((c) => String(c[0])).join('');
      expect(written).not.toContain('\n[mimi-seed] approval store_delete: client answered action=accept');
      expect(t.ran).toEqual([]);
    } finally {
      err.mockRestore();
    }
  });

  // SDK 가 오류 메시지 앞에 붙이는 접두어 길이와 상관없이 자르는 지점이 쌍 한가운데 오도록 홀짝 두 경우를 돈다.
  it.each(['', 'x'])('클라이언트 오류 문자열의 방향 제어·폭 없는 문자는 지우고, 길이 제한에서 서로게이트 쌍을 가르지 않는다 (pad=%j)', async (pad) => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const rlo = String.fromCharCode(0x202e);
      const zwsp = String.fromCharCode(0x200b);
      const emoji = String.fromCodePoint(0x1f600);
      const lone = String.fromCharCode(0xd800); // 처음부터 짝이 없는 서로게이트
      const filler = String.fromCodePoint(0x3164); // 한글 채움 문자 (기본 무시 문자)
      const vs = String.fromCodePoint(0xfe0f); // 변이 선택자
      const t = await boot({ elicit: () => { throw new Error(`${pad}a${rlo}b${zwsp}c${lone}d${filler}e${vs}f${emoji.repeat(300)}`); } });
      const r = await t.call('store_delete', { id: 'same', confirm: true });
      await t.close();
      const written = err.mock.calls.map((c) => String(c[0])).join('');
      for (const text of [r.text, written]) {
        for (const bad of [rlo, zwsp, filler, vs]) expect(text).not.toContain(bad);
        expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
      }
      expect(r.text).toContain(emoji);
    } finally {
      err.mockRestore();
    }
  });

  it('아주 긴 클라이언트 오류 문자열도 앞부분만 짧게 남긴다', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      const t = await boot({ elicit: () => { throw new Error('y'.repeat(2_000_000)); } });
      const r = await t.call('store_delete', { id: 'same', confirm: true });
      await t.close();
      expect(r.isError).toBe(true);
      expect(r.text.length).toBeLessThan(600);
      expect(t.ran).toEqual([]);
    } finally {
      err.mockRestore();
    }
  });

  it('oneLine 은 긴 입력 전체를 훑지 않는다 — 코드 포인트로 나누는 입력은 앞부분으로 제한된다', () => {
    const from = vi.spyOn(Array, 'from');
    try {
      const out = oneLine(`${'y'.repeat(2_000_000)}`);
      expect(out).toBe('y'.repeat(ONE_LINE_MAX));
      const scanned = from.mock.calls.map(([arg]) => (typeof arg === 'string' ? arg.length : 0));
      expect(Math.max(...scanned)).toBeLessThanOrEqual(ONE_LINE_MAX * 2 + 1);
    } finally {
      from.mockRestore();
    }
  });

  it('oneLine 은 줄바꿈을 공백으로, 보이지 않는 문자는 지워서 이모지 시퀀스를 가르지 않는다', () => {
    const heart = `${String.fromCodePoint(0x2764)}${String.fromCodePoint(0xfe0f)}`;
    const zwj = String.fromCodePoint(0x200d);
    const man = String.fromCodePoint(0x1f468);
    const woman = String.fromCodePoint(0x1f469);
    expect(oneLine(`a\nb`)).toBe('a b');
    expect(oneLine(`x${heart}y`)).toBe(`x${String.fromCodePoint(0x2764)}y`);
    expect(oneLine(`${man}${zwj}${woman}`)).toBe(`${man}${woman}`);
    expect(oneLine(`a${String.fromCharCode(0xd800)}b`)).toBe('ab');
  });

  it('cancel 뒤에 사용자가 승인하면 실행되고, cancel 기록도 지운다', async () => {
    const answers: ElicitResult[] = [{ action: 'cancel' }, { action: 'accept', content: { approve: true } }, { action: 'cancel' }];
    const t = await boot({ elicit: () => answers.shift()! });
    await t.call('store_delete', { id: 'same', confirm: true });
    expect((await t.call('store_delete', { id: 'same', confirm: true })).isError).toBe(false);
    // 승인 뒤의 cancel 은 다시 "첫 번째" — 쿨다운 없이 안내만.
    expect((await t.call('store_delete', { id: 'same', confirm: true })).text).not.toMatch(/분 후|min\)/);
    expect(t.ran).toEqual(['store_delete']);
    await t.close();
  });

  it('클라이언트 답을 stderr 에만 남기고, 인자 값은 쓰지 않는다', async () => {
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const out = vi.spyOn(process.stdout, 'write');
    try {
      const t = await boot({ elicit: () => ({ action: 'cancel' }) });
      await t.call('store_delete', { id: 'secret-looking-id', confirm: true });
      await t.close();
      const lines = err.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('approval store_delete'));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/action=cancel approve=absent after \d+ms → closed/);
      expect(lines[0]).not.toContain('secret-looking-id');
      expect(out).not.toHaveBeenCalled();
    } finally {
      err.mockRestore();
      out.mockRestore();
    }
  });

  it('대화상자는 한 번에 하나 — 열려 있는 동안 온 다른 요청은 거부한다', async () => {
    let release!: () => void;
    const t = await boot({ elicit: () => new Promise((r) => { release = () => r({ action: 'accept', content: { approve: true } }); }) });
    const first = t.call('store_delete', { id: 'a', confirm: true });
    await vi.waitFor(() => expect(t.elicitations).toHaveLength(1));
    const second = await t.call('store_delete', { id: 'b', confirm: true });
    expect(second.isError).toBe(true);
    release();
    expect((await first).isError).toBe(false);
    expect(t.ran).toEqual(['store_delete']);
    await t.close();
  });

  it('MIMI_SEED_APPROVAL 은 buildServer 에 넘긴 env 에서 읽는다', async () => {
    const t = await boot({ elicit: () => ({ action: 'decline' }), env: { MIMI_SEED_APPROVAL: 'off' } });
    expect((await t.call('store_delete', { id: 'a', confirm: true })).isError).toBe(false);
    expect(t.elicitations).toHaveLength(0);
    await t.close();
  });

  it('MIMI_SEED_APPROVAL=off 면 묻지 않고 confirm 만으로 실행한다 (무인 자동화용)', async () => {
    vi.stubEnv('MIMI_SEED_APPROVAL', 'off');
    const t = await boot({ elicit: () => ({ action: 'decline' }) });
    expect((await t.call('store_delete', { id: 'a', confirm: true })).isError).toBe(false);
    expect(t.elicitations).toHaveLength(0);
    await t.close();
  });
});

describe('사람 승인 게이트 — elicitation 을 지원하지 않는 클라이언트', () => {
  it('기본(auto)은 예전처럼 confirm 만으로 실행한다', async () => {
    const t = await boot();
    expect(await t.call('store_delete', { id: 'a', confirm: true })).toEqual({ isError: false, text: 'store_delete ran' });
    await t.close();
  });

  it('required 면 실행하지 않고 이유를 알려준다', async () => {
    vi.stubEnv('MIMI_SEED_APPROVAL', 'required');
    const t = await boot();
    const r = await t.call('store_delete', { id: 'a', confirm: true });
    expect(r.isError).toBe(true);
    expect(r.text).toContain('MIMI_SEED_APPROVAL');
    expect(t.ran).toEqual([]);
    await t.close();
  });
});

describe('requestHumanApproval — cancel 기록과 시간 창', () => {
  /** 클라이언트 답을 차례로 돌려주는 최소 서버 — 시계(now)와 중단(signal)을 직접 다루려고 전송 계층을 뺐다. */
  function stub(answers: Array<ElicitResult | ((signal?: AbortSignal) => ElicitResult)>) {
    let asked = 0;
    let signal: AbortSignal | undefined;
    const server = {
      server: {
        getClientCapabilities: () => ({ elicitation: { form: {} } }),
        elicitInput: async (_req: unknown, opts: { signal?: AbortSignal }) => {
          asked += 1;
          signal = opts.signal;
          const a = answers.shift()!;
          return typeof a === 'function' ? a(signal) : a;
        },
      },
    } as unknown as McpServer;
    return { server, asked: () => asked };
  }
  const call = { name: 'store_delete', title: 'Store delete', args: { id: 'same' }, argLines: ['  id: "same"'], truncated: false };
  const quiet = () => vi.spyOn(process.stderr, 'write').mockImplementation(() => true);

  it('cancel 창이 지난 뒤의 cancel 은 다시 "첫 번째" — 쿨다운 없이 안내만', async () => {
    const err = quiet();
    let t = 1_000_000;
    const s = stub([{ action: 'cancel' }, { action: 'cancel' }]);
    const opts = { mode: 'auto' as const, now: () => t };
    expect((await requestHumanApproval(s.server, call, opts))?.content[0]).toMatchObject({ text: expect.stringMatching(/보지 못했을|never have seen/) });
    t += DECLINE_COOLDOWN_MS + 1;
    const second = await requestHumanApproval(s.server, call, opts);
    expect((second?.content[0] as { text: string }).text).not.toMatch(/분 후|min\)/);
    expect(s.asked()).toBe(2);
    err.mockRestore();
  });

  it('cancel 뒤의 거절은 cancel 기록을 지우고 거절 쿨다운만 남긴다', async () => {
    const err = quiet();
    let t = 1_000_000;
    const s = stub([{ action: 'cancel' }, { action: 'decline' }, { action: 'cancel' }]);
    const opts = { mode: 'auto' as const, now: () => t };
    await requestHumanApproval(s.server, call, opts);
    await requestHumanApproval(s.server, call, opts); // decline → 쿨다운
    t += DECLINE_COOLDOWN_MS + 1; // 쿨다운이 끝난 뒤의 cancel 은 첫 번째로 센다
    const after = await requestHumanApproval(s.server, call, opts);
    expect((after?.content[0] as { text: string }).text).toMatch(/보지 못했을|never have seen/);
    expect(s.asked()).toBe(3);
    err.mockRestore();
  });

  it('호출이 중단된 뒤 도착한 cancel 은 아무것도 기록하지 않는다 — 중단 두 번에 쿨다운이 걸리지 않는다', async () => {
    const err = quiet();
    const t = 1_000_000;
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    // 클라이언트가 턴 중단(Esc)과 함께 cancel 로 답하고, 그 답이 취소 통지보다 먼저 도착한 경우.
    const s = stub([() => { ac1.abort(); return { action: 'cancel' }; }, () => { ac2.abort(); return { action: 'cancel' }; }, { action: 'accept', content: { approve: true } }]);
    for (const ac of [ac1, ac2]) {
      const r = await requestHumanApproval(s.server, call, { mode: 'auto', now: () => t, signal: ac.signal });
      expect((r?.content[0] as { text: string }).text).toMatch(/aborted/);
    }
    expect(await requestHumanApproval(s.server, call, { mode: 'auto', now: () => t })).toBeNull();
    expect(s.asked()).toBe(3);
    err.mockRestore();
  });

  it('중단된 호출은 뒤늦게 도착한 승인으로도 실행하지 않는다', async () => {
    const err = quiet();
    const ac = new AbortController();
    const s = stub([() => { ac.abort(); return { action: 'accept', content: { approve: true } }; }]);
    const r = await requestHumanApproval(s.server, call, { mode: 'auto', now: () => 1, signal: ac.signal });
    expect(r?.isError).toBe(true);
    err.mockRestore();
  });

  it('검증받지 않은 content 문자열은 stderr 줄에 그대로 쓰지 않는다 (로그 위조 방지)', async () => {
    const err = quiet();
    const forged = 'x\n[mimi-seed] approval store_delete: client answered action=accept approve=true → approved';
    const s = stub([{ action: 'cancel', content: { approve: forged } }]);
    await requestHumanApproval(s.server, call, { mode: 'auto', now: () => 1 });
    const written = err.mock.calls.map((c) => String(c[0])).join('');
    expect(written).not.toContain(forged);
    expect(written).toContain('approve=(string)');
    err.mockRestore();
  });
});

describe('approvalMode', () => {
  it('알 수 없는 값(오타 포함)은 가장 엄격한 required 로 동작하고 stderr 에만 경고한다', () => {
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(approvalMode({ MIMI_SEED_APPROVAL: 'require' })).toBe('required');
    expect(approvalMode({ MIMI_SEED_APPROVAL: ' Required ' })).toBe('required');
    expect(approvalMode({})).toBe('auto');
    expect(write).toHaveBeenCalledTimes(1);
    write.mockRestore();
  });
});
