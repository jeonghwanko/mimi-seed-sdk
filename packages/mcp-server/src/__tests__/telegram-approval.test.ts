import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { z } from 'zod';
import type { ToolManifest } from '../lib/package-root.js';
import { resolveToolsets } from '../lib/toolsets.js';
import { createToolRegistrar } from '../lib/tool-registrar.js';
import { approvalMode, describeApproval } from '../lib/human-approval.js';
import {
  requestTelegramApproval,
  telegramConfig,
  TELEGRAM_MAX_PENDING,
  TELEGRAM_REQUEST_TTL_MS,
} from '../lib/telegram-approval.js';

/**
 * 텔레그램 승인 채널 (`MIMI_SEED_APPROVAL=telegram`) — 승인 대화상자를 띄우지 못하는 봇 클라이언트용.
 * 승인은 지정한 채팅의 허용된 사용자가 누른 버튼만 인정하고, 도구 + 인자에 묶여 한 번만 쓰인다.
 * 텔레그램 Bot API 는 전역 fetch 를 바꿔 흉내 낸다.
 */

// 실제 토큰처럼 보이는 리터럴을 두지 않는다 (plugin-scanner) — 모양만 맞춘 값을 만든다.
const TOKEN = `7:${'x'.repeat(35)}`;
/** 토큰 모양이 아닌 값 — 토큰 키에 따옴표 리터럴을 직접 넣으면 plugin-scanner 가 비밀값으로 본다. */
const NOT_A_TOKEN = ['not', 'a', 'token'].join('-');
const OWNER = 4242;

const manifest: ToolManifest = {
  total: 2,
  alwaysOn: [],
  toolsets: {},
  domains: {
    store: { label: 'Store', credential: '-', summary: '-', tools: ['store_delete', 'store_read'], write: [], destructive: ['store_delete'] },
  },
};

interface Body {
  chat_id?: string;
  text?: string;
  parse_mode?: string;
  offset?: number;
  reply_markup?: { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };
}
interface Sent { body: Body; messageId: number }
interface Update { update_id: number; callback_query?: unknown }
type Press = { verb: 'a' | 'd'; userId?: number; chatId?: number };

function fakeTelegram(opts: { autoPress?: Press; onAnswer?: () => void } = {}) {
  const calls: Array<{ method: string; body: Body; url: string }> = [];
  const sent: Sent[] = [];
  const queue: Update[] = [];
  let nextMessage = 100;
  let nextUpdate = 1;
  let failWith: { status: number; code: number; description: string } | undefined;
  let rejectWith: Error | undefined;
  let beforeGetUpdates: (() => void) | undefined;

  const press = ({ verb, userId = OWNER, chatId = OWNER }: Press, msg: Sent = sent[sent.length - 1]) => {
    const data = msg.body.reply_markup!.inline_keyboard[0][verb === 'a' ? 0 : 1].callback_data;
    queue.push({
      update_id: nextUpdate++,
      callback_query: {
        id: `cq${nextUpdate}`,
        from: { id: userId, first_name: 'Owner' },
        message: { message_id: msg.messageId, chat: { id: chatId }, text: msg.body.text },
        data,
      },
    });
  };

  const fetchImpl = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = url.split('/').pop()!;
    const body = JSON.parse(String(init?.body ?? '{}')) as Body;
    calls.push({ method, body, url });
    if (rejectWith) throw rejectWith;
    if (method === 'getUpdates') beforeGetUpdates?.();
    if (method === 'answerCallbackQuery') opts.onAnswer?.();
    if (failWith && method === 'getUpdates') {
      return new Response(JSON.stringify({ ok: false, error_code: failWith.code, description: failWith.description }), { status: failWith.status });
    }
    let result: unknown = true;
    if (method === 'sendMessage') {
      const msg = { body, messageId: nextMessage++ };
      sent.push(msg);
      if (opts.autoPress) press(opts.autoPress, msg);
      result = { message_id: msg.messageId, chat: { id: Number(body.chat_id) }, text: body.text };
    } else if (method === 'getUpdates') {
      result = queue.filter((u) => u.update_id >= (body.offset ?? 0));
      queue.length = 0;
    }
    return new Response(JSON.stringify({ ok: true, result }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  vi.stubGlobal('fetch', fetchImpl);
  return {
    calls,
    sent,
    press,
    of: (method: string) => calls.filter((c) => c.method === method),
    failGetUpdates: (f: typeof failWith) => { failWith = f; },
    reject: (e: Error) => { rejectWith = e; },
    onGetUpdates: (f: () => void) => { beforeGetUpdates = f; },
  };
}

// 같은 봇을 쓰는 서버들이 나누는 상태 폴더 (lib/telegram-relay.ts) — 테스트마다 새로 만든다.
const stateDirs: string[] = [];
const freshStateDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-relay-'));
  stateDirs.push(dir);
  return dir;
};

const baseEnv = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  MIMI_SEED_APPROVAL: 'telegram',
  MIMI_SEED_APPROVAL_STATE_DIR: freshStateDir(),
  MIMI_SEED_APPROVAL_TELEGRAM_TOKEN: TOKEN,
  MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID: String(OWNER),
  MIMI_SEED_APPROVAL_WAIT_SECONDS: '0',
  ...extra,
});

async function boot(env: NodeJS.ProcessEnv = baseEnv()) {
  const ran: Array<Record<string, unknown>> = [];
  const server = new McpServer({ name: 'tg-approval-test', version: '0.0.0' });
  const registrar = createToolRegistrar(server, { manifest, toolsets: resolveToolsets({}, manifest), env });
  registrar.tool('store_delete', 'delete', { id: z.string(), token: z.string().optional() }, async (args) => {
    ran.push(args);
    return { content: [{ type: 'text' as const, text: 'store_delete ran' }] };
  });
  // 승인 대화상자를 지원하는 클라이언트여도 telegram 모드는 텔레그램만 쓴다.
  const client = new Client({ name: 'grok-bot', version: '0' }, { capabilities: { elicitation: {} } });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(st), client.connect(ct)]);
  const call = async (args: Record<string, unknown>) => {
    const r = await client.callTool({ name: 'store_delete', arguments: args });
    return { isError: r.isError === true, text: (r.content as Array<{ text: string }>)[0].text };
  };
  return { call, ran, registrar, close: async () => { await client.close(); await server.close(); } };
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of stateDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('텔레그램 승인 — 설정', () => {
  it('telegram 은 알려진 모드다', () => {
    expect(approvalMode({ MIMI_SEED_APPROVAL: 'Telegram' })).toBe('telegram');
  });

  it.each<[string, NodeJS.ProcessEnv, RegExp]>([
    ['토큰 없음', { MIMI_SEED_APPROVAL_TELEGRAM_TOKEN: '' }, /TELEGRAM_TOKEN/],
    ['토큰 모양이 아님', { MIMI_SEED_APPROVAL_TELEGRAM_TOKEN: NOT_A_TOKEN }, /TELEGRAM_TOKEN/],
    ['채팅 ID 가 숫자가 아님', { MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID: '@owner' }, /TELEGRAM_CHAT_ID/],
    ['그룹 채팅인데 승인자 없음', { MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID: '-1001' }, /TELEGRAM_USER_IDS/],
    ['승인자 ID 가 숫자가 아님', { MIMI_SEED_APPROVAL_TELEGRAM_USER_IDS: '1,abc' }, /TELEGRAM_USER_IDS/],
  ])('%s → 원인을 알려 주고 토큰 값은 싣지 않는다', (_label, extra, expected) => {
    const { problem } = telegramConfig(baseEnv(extra));
    expect(problem).toMatch(expected);
    expect(problem).not.toContain(TOKEN);
  });

  it('1:1 채팅이면 채팅 ID 가 곧 승인자다', () => {
    expect([...telegramConfig(baseEnv()).config!.userIds]).toEqual([String(OWNER)]);
  });

  it('설정이 틀리면 텔레그램을 부르지 않고 거부한다 — 느슨한 쪽으로 풀리지 않는다', async () => {
    const tg = fakeTelegram();
    const t = await boot(baseEnv({ MIMI_SEED_APPROVAL_TELEGRAM_TOKEN: '' }));
    const r = await t.call({ id: 'example-id', confirm: true });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/⛔/);
    expect(t.ran).toHaveLength(0);
    expect(tg.calls).toHaveLength(0);
    expect(describeApproval(t.registrar.approvalStatus())).toMatch(/telegram — .*TELEGRAM_TOKEN/);
    await t.close();
  });

  it('confirm 없는 호출은 승인 없이 미리보기만 돌려준다', async () => {
    const tg = fakeTelegram();
    const t = await boot();
    const r = await t.call({ id: 'example-id' });
    expect(r.text).toMatch(/DRY-RUN/);
    expect(tg.calls).toHaveLength(0);
    await t.close();
  });
});

describe('텔레그램 승인 — 흐름', () => {
  it('승인 버튼을 누르면 실행하고, 메시지에는 도구와 (비밀을 가린) 인자를 평문으로 보여준다', async () => {
    const tg = fakeTelegram({ autoPress: { verb: 'a' } });
    const t = await boot();
    const r = await t.call({ id: 'example-id', token: 'example-secret', confirm: true });
    expect(r).toEqual({ isError: false, text: 'store_delete ran' });
    expect(t.ran).toHaveLength(1);

    const [send] = tg.of('sendMessage');
    expect(send.body.chat_id).toBe(String(OWNER));
    expect(send.body.parse_mode).toBeUndefined();
    expect(send.body.text).toContain('Store delete');
    expect(send.body.text).toContain('grok-bot');
    expect(send.body.text).toContain('id: "example-id"');
    expect(send.body.text).not.toContain('example-secret');
    // 결과가 메시지에 남고 버튼이 사라진다
    const [edit] = tg.of('editMessageText');
    expect(edit.body.reply_markup).toEqual({ inline_keyboard: [] });
    expect(edit.body.text).toMatch(/✅/);
    expect(tg.of('answerCallbackQuery')).toHaveLength(1);
    expect(describeApproval(t.registrar.approvalStatus())).toMatch(/^telegram — /);
    await t.close();
  });

  it('답이 없으면 ⏳ 를 돌려주고, 승인 뒤 같은 인자로 다시 부르면 한 번만 실행한다', async () => {
    const tg = fakeTelegram();
    const t = await boot();
    const args = { id: 'example-id', confirm: true };

    const first = await t.call(args);
    expect(first.isError).toBe(true);
    expect(first.text).toMatch(/^⏳/);
    expect(t.ran).toHaveLength(0);

    const again = await t.call(args);
    expect(again.text).toMatch(/^⏳/);
    expect(tg.of('sendMessage')).toHaveLength(1); // 같은 요청을 다시 묻지 않는다

    tg.press({ verb: 'a' });
    expect(await t.call(args)).toEqual({ isError: false, text: 'store_delete ran' });
    expect(t.ran).toHaveLength(1);

    // 승인은 한 번만 쓰인다 — 다음 같은 호출은 새로 묻는다
    const fourth = await t.call(args);
    expect(fourth.text).toMatch(/^⏳/);
    expect(t.ran).toHaveLength(1);
    expect(tg.of('sendMessage')).toHaveLength(2);
    await t.close();
  });

  it('같은 호출이 동시에 기다려도 메시지는 하나, 승인 하나로 한 번만 실행된다', async () => {
    const tg = fakeTelegram({ autoPress: { verb: 'a' } });
    const t = await boot();
    const args = { id: 'example-id', confirm: true };
    const results = await Promise.all([t.call(args), t.call(args)]);
    expect(tg.of('sendMessage')).toHaveLength(1);
    expect(t.ran).toHaveLength(1);
    expect(results.filter((r) => !r.isError)).toHaveLength(1);
    await t.close();
  });

  it('승인은 인자에 묶인다 — 승인된 요청과 다른 인자는 실행되지 않는다', async () => {
    const tg = fakeTelegram();
    const t = await boot();
    await t.call({ id: 'example-id', confirm: true });
    tg.press({ verb: 'a' });
    const other = await t.call({ id: 'other-id', confirm: true });
    expect(other.text).toMatch(/^⏳/);
    expect(t.ran).toHaveLength(0);
    await t.close();
  });

  it('거절하면 실행하지 않고, 같은 호출은 다시 묻지 않고 거부한다', async () => {
    const tg = fakeTelegram({ autoPress: { verb: 'd' } });
    const t = await boot();
    const args = { id: 'example-id', confirm: true };
    const r = await t.call(args);
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/⛔/);
    const again = await t.call(args);
    expect(again.text).toMatch(/⛔/);
    expect(tg.of('sendMessage')).toHaveLength(1);
    expect(t.ran).toHaveLength(0);
    await t.close();
  });

  it.each<[string, Press]>([
    ['허용되지 않은 사용자', { verb: 'a', userId: 999 }],
    ['다른 채팅', { verb: 'a', chatId: 999 }],
  ])('%s 가 누른 버튼은 인정하지 않는다', async (_label, press) => {
    const tg = fakeTelegram({ autoPress: press });
    const t = await boot();
    const r = await t.call({ id: 'example-id', confirm: true });
    expect(r.text).toMatch(/^⏳/);
    expect(t.ran).toHaveLength(0);
    expect(tg.of('answerCallbackQuery')).toHaveLength(1);
    expect(tg.of('editMessageText')).toHaveLength(0);
    await t.close();
  });

  it('그룹 채팅에서는 USER_IDS 에 있는 사람의 버튼만 인정한다', async () => {
    const tg = fakeTelegram({ autoPress: { verb: 'a', userId: 77, chatId: -1001 } });
    const t = await boot(baseEnv({ MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID: '-1001', MIMI_SEED_APPROVAL_TELEGRAM_USER_IDS: '77, 78' }));
    expect(await t.call({ id: 'example-id', confirm: true })).toEqual({ isError: false, text: 'store_delete ran' });
    expect(tg.of('sendMessage')[0].body.chat_id).toBe('-1001');
    await t.close();
  });

  it('거절된 요청은 다시 부르지 않아도 자리를 비운다 — 거절 몇 번으로 게이트가 막히지 않는다', async () => {
    const tg = fakeTelegram();
    const t = await boot();
    for (let i = 0; i < TELEGRAM_MAX_PENDING; i += 1) {
      expect((await t.call({ id: `id-${i}`, confirm: true })).text).toMatch(/^⏳/);
    }
    // 사용자가 세 요청을 모두 거절한다 — 에이전트는 그 호출들을 다시 부르지 않는다
    for (const msg of tg.sent) tg.press({ verb: 'd' }, msg);
    const next = await t.call({ id: 'new-id', confirm: true });
    expect(next.text).toMatch(/^⏳/);
    expect(tg.of('sendMessage')).toHaveLength(TELEGRAM_MAX_PENDING + 1);
    // 거절된 호출은 쿨다운으로 거부된다
    expect((await t.call({ id: 'id-0', confirm: true })).text).toMatch(/⛔/);
    expect(tg.of('sendMessage')).toHaveLength(TELEGRAM_MAX_PENDING + 1);
    expect(t.ran).toHaveLength(0);
    await t.close();
  });

  it(`답을 기다리는 요청은 ${TELEGRAM_MAX_PENDING}개까지만 연다`, async () => {
    const tg = fakeTelegram();
    const t = await boot();
    for (let i = 0; i < TELEGRAM_MAX_PENDING; i += 1) {
      expect((await t.call({ id: `id-${i}`, confirm: true })).text).toMatch(/^⏳/);
    }
    const over = await t.call({ id: 'one-more', confirm: true });
    expect(over.text).toMatch(/⛔/);
    expect(tg.of('sendMessage')).toHaveLength(TELEGRAM_MAX_PENDING);
    await t.close();
  });
});

const callFor = (id: string) => ({
  name: 'store_delete', title: 'Store delete', args: { id, confirm: true }, argLines: [`  id: "${id}"`], truncated: false,
});

describe('텔레그램 승인 — 실패', () => {
  it('이미 취소된 호출은 요청을 보내지 않는다', async () => {
    const tg = fakeTelegram();
    const server = new McpServer({ name: 'tg-cancel', version: '0.0.0' });
    const result = await requestTelegramApproval(server, callFor('example'), { env: baseEnv(), signal: AbortSignal.abort() });
    expect(result?.isError).toBe(true);
    expect(tg.calls).toHaveLength(0);
  });

  it('응답을 기다리다 취소된 호출은 같은 시점에 승인 버튼이 눌려도 실행되지 않는다', async () => {
    const tg = fakeTelegram({ autoPress: { verb: 'a' } });
    const controller = new AbortController();
    tg.onGetUpdates(() => controller.abort());
    const server = new McpServer({ name: 'tg-cancel', version: '0.0.0' });
    const env = baseEnv();
    const result = await requestTelegramApproval(server, callFor('example'), { env, signal: controller.signal });
    expect(result?.isError).toBe(true);
    await requestTelegramApproval(server, callFor('example'), { env });
    expect(tg.sent).toHaveLength(2);
  });

  it('단독 대기 취소 뒤에 누른 승인으로 다음 호출을 실행하지 않는다', async () => {
    const tg = fakeTelegram();
    const controller = new AbortController();
    tg.onGetUpdates(() => controller.abort());
    const server = new McpServer({ name: 'tg-late', version: '0.0.0' });
    const env = baseEnv();
    await requestTelegramApproval(server, callFor('example'), { env, signal: controller.signal });
    tg.press({ verb: 'a' });
    const retry = await requestTelegramApproval(server, callFor('example'), { env });
    expect(retry?.isError).toBe(true);
    expect(tg.sent).toHaveLength(2);
  });

  it('응답 처리 도중 만료된 승인은 실행되지 않고 다음 호출은 새로 묻는다', async () => {
    let time = Date.now();
    const tg = fakeTelegram({ autoPress: { verb: 'a' }, onAnswer: () => { time += TELEGRAM_REQUEST_TTL_MS; } });
    const server = new McpServer({ name: 'tg-expiry', version: '0.0.0' });
    const options = { env: baseEnv(), now: () => time };
    const result = await requestTelegramApproval(server, callFor('example'), options);
    expect(result?.isError).toBe(true);
    await requestTelegramApproval(server, callFor('example'), options);
    expect(tg.sent).toHaveLength(2);
  });

  it('승인 처리 도중 승인자가 바뀌면 설정을 되돌려도 이전 승인을 쓸 수 없다', async () => {
    const env = baseEnv();
    const tg = fakeTelegram({
      autoPress: { verb: 'a' },
      onAnswer: () => { env.MIMI_SEED_APPROVAL_TELEGRAM_USER_IDS = String(OWNER + 1); },
    });
    const server = new McpServer({ name: 'tg-config', version: '0.0.0' });
    const result = await requestTelegramApproval(server, callFor('example'), { env });
    expect(result?.isError).toBe(true);
    env.MIMI_SEED_APPROVAL_TELEGRAM_USER_IDS = String(OWNER);
    await requestTelegramApproval(server, callFor('example'), { env });
    expect(tg.sent).toHaveLength(2);
  });

  it('다른 호출을 기다리며 받은 승인은 승인자 설정이 바뀌면 쓸 수 없다', async () => {
    const tg = fakeTelegram();
    const server = new McpServer({ name: 'tg-config', version: '0.0.0' });
    const env = baseEnv();
    await requestTelegramApproval(server, callFor('first'), { env });
    tg.press({ verb: 'a' });
    await requestTelegramApproval(server, callFor('second'), { env });
    env.MIMI_SEED_APPROVAL_TELEGRAM_USER_IDS = String(OWNER + 1);
    const result = await requestTelegramApproval(server, callFor('first'), { env });
    expect(result?.isError).toBe(true);
    expect(tg.sent).toHaveLength(3);
  });

  it('409(같은 토큰을 다른 프로세스가 사용) → 원인을 알려 주고 실행하지 않는다', async () => {
    const tg = fakeTelegram();
    tg.failGetUpdates({ status: 409, code: 409, description: 'Conflict: terminated by other getUpdates request' });
    const t = await boot();
    const r = await t.call({ id: 'example-id', confirm: true });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/TELEGRAM_TOKEN/);
    expect(t.ran).toHaveLength(0);
    await t.close();
  });

  it('네트워크 오류 문구에 섞인 봇 토큰을 지운다', async () => {
    const tg = fakeTelegram();
    tg.reject(new Error(`request to https://api.telegram.org/bot${TOKEN}/sendMessage failed`));
    const t = await boot();
    const r = await t.call({ id: 'example-id', confirm: true });
    expect(r.isError).toBe(true);
    expect(r.text).not.toContain(TOKEN);
    expect(r.text).toContain('<token>');
    expect(t.ran).toHaveLength(0);
    await t.close();
  });

  it('만료된 요청은 버튼을 내리고, 다음 호출이 새로 묻는다 — 늦게 누른 승인은 쓰이지 않는다', async () => {
    const tg = fakeTelegram();
    const server = new McpServer({ name: 'tg-expiry', version: '0.0.0' });
    const call = { name: 'store_delete', title: 'Store delete', args: { id: 'example-id', confirm: true }, argLines: ['  id: "example-id"'], truncated: false };
    let clock = 1_000_000;
    const now = () => clock;
    const env = baseEnv();

    expect((await requestTelegramApproval(server, call, { now, env }))?.content[0]).toMatchObject({ text: expect.stringMatching(/^⏳/) });
    const firstMessage = tg.sent[0];
    clock += TELEGRAM_REQUEST_TTL_MS + 1;
    tg.press({ verb: 'a' }, firstMessage); // 만료 뒤에 누름

    const r = await requestTelegramApproval(server, call, { now, env });
    expect(r?.content[0]).toMatchObject({ text: expect.stringMatching(/^⏳/) });
    expect(tg.of('sendMessage')).toHaveLength(2);
    expect(tg.of('editMessageReplyMarkup').length + tg.of('editMessageText').length).toBeGreaterThan(0);
  });
});

describe('텔레그램 승인 — 봇 하나를 여러 서버가 함께 쓴다', () => {
  // 서로 다른 McpServer = 서로 다른 상태. 같은 상태 폴더를 쓰면 같은 PC 의 두 mimi-seed 프로세스와 같다.
  const pending = /^⏳/;
  const text = (r: Awaited<ReturnType<typeof requestTelegramApproval>>) => (r?.content[0] as { text: string } | undefined)?.text;
  const requestIdOf = (msg: Sent) => msg.body.reply_markup!.inline_keyboard[0][0].callback_data.slice(2);
  const closes = (tg: ReturnType<typeof fakeTelegram>, messageId: number) =>
    [...tg.of('editMessageText'), ...tg.of('editMessageReplyMarkup')].filter((c) => (c.body as { message_id?: number }).message_id === messageId);

  async function twoServers() {
    const tg = fakeTelegram();
    const env = baseEnv();
    const a = new McpServer({ name: 'server-a', version: '0' });
    const b = new McpServer({ name: 'server-b', version: '0' });
    // B 가 묻고 답 없이 끝난다 (기다림 0초).
    expect(text(await requestTelegramApproval(b, callFor('b-call'), { env }))).toMatch(pending);
    const bMessage = tg.sent[0];
    return { tg, env, a, b, bMessage, dir: path.join(env.MIMI_SEED_APPROVAL_STATE_DIR!, TOKEN.split(':')[0]) };
  }

  it('A 가 받은 B 의 승인은 B 에게 넘어가고, A 는 B 의 메시지를 닫지 않는다', async () => {
    const { tg, env, a, b, bMessage } = await twoServers();
    tg.press({ verb: 'a' }, bMessage);
    // A 가 자기 요청을 기다리며 묻다가 B 의 응답을 받는다.
    expect(text(await requestTelegramApproval(a, callFor('a-call'), { env }))).toMatch(pending);
    expect(closes(tg, bMessage.messageId)).toHaveLength(0);
    expect(tg.of('answerCallbackQuery')).toHaveLength(0);
    // B 가 같은 호출을 다시 하면 우편함의 승인으로 한 번 실행된다.
    expect(await requestTelegramApproval(b, callFor('b-call'), { env })).toBeNull();
    expect(closes(tg, bMessage.messageId).length).toBeGreaterThan(0);
  });

  it('서명이 맞지 않는 우편함은 무시하고 지운다 — 파일을 만드는 것만으로 승인되지 않는다', async () => {
    const { env, b, bMessage, dir } = await twoServers();
    const id = requestIdOf(bMessage);
    const file = path.join(dir, 'inbox', `${id}.json`);
    const cq = { id: 'cq-forged', from: { id: OWNER }, message: { message_id: bMessage.messageId, chat: { id: OWNER } }, data: `a:${id}` };
    fs.writeFileSync(file, JSON.stringify({ body: JSON.stringify({ id, cq }), sig: '00'.repeat(32) }));
    expect(text(await requestTelegramApproval(b, callFor('b-call'), { env }))).toMatch(pending);
    expect(fs.existsSync(file)).toBe(false);
  });

  it('끝난 요청에 다시 온 응답(폴러가 죽어 재전송)은 메시지를 건드리지 않는다', async () => {
    const { tg, env, a, b, bMessage } = await twoServers();
    tg.press({ verb: 'a' }, bMessage);
    expect(await requestTelegramApproval(b, callFor('b-call'), { env })).toBeNull();
    const before = closes(tg, bMessage.messageId).length;
    const answered = tg.of('answerCallbackQuery').length;
    tg.press({ verb: 'a' }, bMessage); // 같은 버튼 응답이 다시 온다
    await requestTelegramApproval(a, callFor('a-call'), { env });
    expect(closes(tg, bMessage.messageId)).toHaveLength(before);
    expect(tg.of('answerCallbackQuery')).toHaveLength(answered + 1); // 알림만 (버튼 스피너가 돌지 않게), 메시지는 그대로
  });

  it('주인이 죽은 요청의 버튼은 만료로 답하고 내린다', async () => {
    const { tg, env, a, bMessage, dir } = await twoServers();
    const marker = path.join(dir, 'owners', `${requestIdOf(bMessage)}.json`);
    const owner = JSON.parse(fs.readFileSync(marker, 'utf8')) as Record<string, unknown>;
    fs.writeFileSync(marker, JSON.stringify({ ...owner, pid: 2 ** 31 - 2 })); // 없는 프로세스
    tg.press({ verb: 'a' }, bMessage);
    await requestTelegramApproval(a, callFor('a-call'), { env });
    expect(closes(tg, bMessage.messageId).length).toBeGreaterThan(0);
    expect(tg.of('answerCallbackQuery')).toHaveLength(1);
  });

  it('다른 서버가 묻고 있으면 텔레그램에 묻지 않고 우편함만 본다', async () => {
    const { tg, env, a, dir } = await twoServers();
    const polls = tg.of('getUpdates').length;
    fs.writeFileSync(path.join(dir, 'poller.json'), JSON.stringify({ pid: process.pid, instance: 'someone-else', at: Date.now() }));
    expect(text(await requestTelegramApproval(a, callFor('a-call'), { env }))).toMatch(pending);
    expect(tg.of('getUpdates')).toHaveLength(polls);
  });

  it('폴러가 죽었거나 오래 조용하면 이어받아 묻는다', async () => {
    const { tg, env, a, dir } = await twoServers();
    const polls = tg.of('getUpdates').length;
    fs.writeFileSync(path.join(dir, 'poller.json'), JSON.stringify({ pid: 2 ** 31 - 2, instance: 'dead', at: Date.now() }));
    await requestTelegramApproval(a, callFor('a-call'), { env });
    fs.writeFileSync(path.join(dir, 'poller.json'), JSON.stringify({ pid: process.pid, instance: 'quiet', at: Date.now() - 60_000 }));
    await requestTelegramApproval(a, callFor('a-call-2'), { env });
    expect(tg.of('getUpdates')).toHaveLength(polls + 2);
  });

  it('409 가 이 PC 의 살아 있는 다른 서버 때문이면 실패가 아니라 우편함으로 물러난다', async () => {
    const { tg, env, a, dir } = await twoServers();
    tg.failGetUpdates({ status: 409, code: 409, description: 'Conflict: terminated by other getUpdates request' });
    // 묻는 도중에 다른 서버가 폴러가 된다.
    tg.onGetUpdates(() => fs.writeFileSync(path.join(dir, 'poller.json'), JSON.stringify({ pid: process.pid, instance: 'other', at: Date.now() })));
    expect(text(await requestTelegramApproval(a, callFor('a-call'), { env }))).toMatch(pending);
  });

  it('409 인데 이 PC 에 다른 폴러가 없으면 설정 문제로 알린다 (다른 컴퓨터·예전 버전·웹훅)', async () => {
    const { tg, env, a } = await twoServers();
    tg.failGetUpdates({ status: 409, code: 409, description: 'Conflict: terminated by other getUpdates request' });
    const r = await requestTelegramApproval(a, callFor('a-call'), { env });
    expect(r?.isError).toBe(true);
    expect(text(r)).toMatch(/이 PC 밖/);
  });

  it('한 요청에 버튼이 여러 번 눌려도 처음 인정된 응답이 결정한다 — 거절 뒤 승인이 거절을 덮지 않는다', async () => {
    const { tg, env, a, b, bMessage } = await twoServers();
    tg.press({ verb: 'd' }, bMessage);
    tg.press({ verb: 'a' }, bMessage);
    await requestTelegramApproval(a, callFor('a-call'), { env }); // A 가 둘 다 B 의 우편함에 넣는다
    expect(text(await requestTelegramApproval(b, callFor('b-call'), { env }))).toMatch(/거절/);
  });

  it('그룹의 다른 사람이 나중에 누른 버튼이 허용된 사람의 승인을 지우지 않는다', async () => {
    const { tg, env, a, b, bMessage } = await twoServers();
    tg.press({ verb: 'a' }, bMessage);
    tg.press({ verb: 'd', userId: OWNER + 1 }, bMessage);
    await requestTelegramApproval(a, callFor('a-call'), { env });
    expect(await requestTelegramApproval(b, callFor('b-call'), { env })).toBeNull();
  });

  it('공유 위치는 처리한 뒤에 쓰고, 그 사이 다른 서버가 더 올렸으면 뒤로 가지 않는다', async () => {
    const { tg, env, a, bMessage, dir } = await twoServers();
    const offsetFile = path.join(dir, 'offset.json');
    const readFile = () => JSON.parse(fs.readFileSync(offsetFile, 'utf8')) as { offset: number };
    tg.press({ verb: 'a' }, bMessage);
    await requestTelegramApproval(a, callFor('a-call'), { env });
    const offset = readFile().offset;
    expect(offset).toBeGreaterThan(0);
    // 이 서버가 묻는 동안 다른 서버가 더 앞까지 처리하고 썼다.
    tg.onGetUpdates(() => fs.writeFileSync(offsetFile, JSON.stringify({ offset: offset + 100, at: Date.now() })));
    tg.press({ verb: 'a' }, bMessage);
    await requestTelegramApproval(a, callFor('a-call'), { env });
    expect(readFile().offset).toBe(offset + 100);
  });

  it('사흘 넘게 묵은 공유 위치는 믿지 않는다 — 일주일 조용하면 텔레그램이 update_id 를 무작위로 다시 고른다', async () => {
    const { tg, env, a, dir } = await twoServers();
    fs.writeFileSync(path.join(dir, 'offset.json'), JSON.stringify({ offset: 999_999, at: Date.now() - 73 * 60 * 60 * 1000 }));
    await requestTelegramApproval(a, callFor('a-call'), { env });
    const last = tg.of('getUpdates').at(-1)!.body as { offset: number };
    expect(last.offset).toBeLessThan(999_999);
  });

  it('두 서버가 동시에 폴러가 돼 마지막에 쓴 쪽이 409 를 받아도, 한 번 다시 물어 실패하지 않는다', async () => {
    const { tg, env, a } = await twoServers();
    let first = true;
    tg.onGetUpdates(() => {
      if (!first) return tg.failGetUpdates(undefined);
      first = false;
      tg.failGetUpdates({ status: 409, code: 409, description: 'Conflict: terminated by other getUpdates request' });
    });
    expect(text(await requestTelegramApproval(a, callFor('a-call'), { env }))).toMatch(pending);
    expect(tg.of('getUpdates').length).toBeGreaterThanOrEqual(2);
  });

  it('주인 표시를 남기지 못하면 묻지 않고 실패한다 — 자리를 차지하는 유령 요청이 남지 않는다', async () => {
    const { tg, env, a, dir } = await twoServers();
    const owners = path.join(dir, 'owners');
    fs.rmSync(owners, { recursive: true, force: true });
    fs.writeFileSync(owners, 'not a directory');
    const sent = tg.sent.length;
    const r = await requestTelegramApproval(a, callFor('a-call'), { env });
    expect(r?.isError).toBe(true);
    expect(tg.sent).toHaveLength(sent);
    fs.rmSync(owners, { force: true });
    fs.mkdirSync(owners);
    expect(text(await requestTelegramApproval(a, callFor('a-call'), { env }))).toMatch(pending);
    expect(tg.sent).toHaveLength(sent + 1);
  });
});
