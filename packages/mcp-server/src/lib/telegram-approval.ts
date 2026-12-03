import { randomBytes } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { catalog } from '#core/lang.js';
import { fetchWithTimeout } from './http.js';
import { callKey, DECLINE_COOLDOWN_MS, oneLine, type ApprovalCall } from './human-approval.js';

/**
 * 텔레그램 승인 채널 — `MIMI_SEED_APPROVAL=telegram`.
 *
 * 왜: 사람이 옆에 없는 봇(헤드리스 에이전트)의 MCP 클라이언트는 승인 대화상자(elicitation)를 띄우지 못한다. 그래서
 * 예전에는 `auto`(에이전트의 confirm 만으로 실행)·`required`(전부 거부)·`off`(게이트 없음) 중 하나를 골라야 했다.
 * 이 모드는 승인을 **에이전트가 닿지 않는 채널**로 보낸다: 승인 전용 텔레그램 봇이 지정한 채팅에 [승인]/[거절] 버튼을
 * 보내고, mimi-seed 가 `getUpdates` 로 직접 답을 받는다. 버튼을 누른 사람이 허용 목록의 사용자 ID 여야만 인정한다 —
 * 에이전트는 사용자의 텔레그램 계정으로 버튼을 누를 수 없으므로 스스로 승인하지 못한다.
 *
 * 흐름 (도구 호출 타임아웃이 짧은 클라이언트를 위해 비동기):
 * 1. 첫 확정 호출 → 승인 요청 메시지를 보내고 최대 `MIMI_SEED_APPROVAL_WAIT_SECONDS` 동안 답을 기다린다.
 * 2. 그 안에 답이 없으면 실행하지 않고 "⏳ 대기 중" 을 돌려준다. 에이전트가 **같은 인자 그대로** 다시 호출하면 같은
 *    요청의 답을 확인한다 (인자가 바뀌면 다른 요청이다 — 승인은 도구 + 인자 해시에 묶인다).
 * 3. 승인은 한 번만 쓰인다. 거절은 같은 호출을 쿨다운 동안 묻지 않고 거부한다 (elicitation 경로와 같은 피로 공격 방지).
 *
 * 지키지 못하는 것: 같은 호스트에서 셸을 가진 에이전트는 이 프로세스의 환경을 바꾸거나 자격증명 파일을 직접 쓸 수 있다.
 * 이 게이트는 MCP 도구로만 움직이는 에이전트(프롬프트 인젝션)를 막는다.
 *
 * 제약: 텔레그램은 한 봇 토큰의 `getUpdates` 를 동시에 하나만 허용한다 (409). mimi-seed 프로세스(=봇 하나)마다
 * 승인 봇 토큰을 따로 쓰고, 그 봇에 웹훅을 걸지 않는다.
 */

export const TELEGRAM_TOKEN_ENV = 'MIMI_SEED_APPROVAL_TELEGRAM_TOKEN';
export const TELEGRAM_CHAT_ENV = 'MIMI_SEED_APPROVAL_TELEGRAM_CHAT_ID';
export const TELEGRAM_USERS_ENV = 'MIMI_SEED_APPROVAL_TELEGRAM_USER_IDS';
export const APPROVAL_WAIT_ENV = 'MIMI_SEED_APPROVAL_WAIT_SECONDS';

/** 한 번의 도구 호출이 답을 기다리는 기본 시간. 많은 MCP 클라이언트의 도구 호출 타임아웃(60초)보다 짧게. */
export const DEFAULT_WAIT_SECONDS = 40;
export const MAX_WAIT_SECONDS = 600;
/** 승인 요청(과 받은 승인)의 수명. 지나면 메시지 버튼을 내리고 다음 호출이 새로 묻는다. */
export const TELEGRAM_REQUEST_TTL_MS = 30 * 60 * 1000;
/** 동시에 열어 둘 수 있는 요청 수 — 요청을 쏟아 내 하나쯤 승인되길 노리는 호출을 막는다. */
export const TELEGRAM_MAX_PENDING = 3;
const LONG_POLL_SECONDS = 10;
/** 텔레그램 메시지 상한은 4096자 — 결과 줄을 덧붙일 여유를 남긴다. */
const MESSAGE_MAX = 3600;
const API_TIMEOUT_MS = 15_000;

const T = catalog(
  {
    missing: (env: string) => `${env} 가 설정되지 않았다`,
    badToken: (env: string) => `${env} 가 텔레그램 봇 토큰 형식이 아니다`,
    badChat: (env: string) => `${env} 는 숫자 채팅 ID 여야 한다`,
    badUsers: (env: string) => `${env} 는 쉼표로 구분한 숫자 사용자 ID 여야 한다`,
    groupNeedsUsers: (chat: string, users: string) => `${chat} 가 그룹 채팅이면 승인할 사람을 ${users} 로 정해야 한다`,
    misconfigured: (name: string, problem: string) =>
      `⛔ \`${name}\` 은(는) 텔레그램 승인이 필요한데 승인 채널 설정이 올바르지 않아 실행하지 않았다 (${problem}). ` +
      `아무것도 바꾸지 않았다. 사용자가 이 MCP 서버의 설정을 고쳐야 한다 — 에이전트가 바꾸지 말 것.`,
    title: (title: string) => `⚠️ 실행 승인 요청 — ${title}`,
    from: (client: string) => `요청한 에이전트: ${client}`,
    intro: 'AI 에이전트가 되돌리기 어렵거나 외부에 공개되거나 자격증명을 다루는 작업을 실행하려 한다. 아래 인자가 의도한 것과 같을 때만 승인한다.',
    truncated: '⚠️ 일부 값이 너무 길어 생략했다. 생략된 부분을 확인할 수 없다면 거절한다.',
    args: '실행 인자:',
    none: '(없음)',
    footer: (id: string, minutes: number) => `요청 ${id} · ${minutes}분 뒤 만료`,
    approveButton: '✅ 승인',
    declineButton: '❌ 거절',
    approvedLine: (who: string) => `✅ ${who} 님이 승인했다 — 에이전트가 같은 호출을 다시 하면 한 번 실행된다.`,
    declinedLine: (who: string) => `❌ ${who} 님이 거절했다 — 실행하지 않는다.`,
    expiredLine: '⌛ 만료된 요청 — 실행하지 않는다.',
    toastApproved: '승인했습니다',
    toastDeclined: '거절했습니다',
    toastExpired: '만료된 요청입니다',
    toastNotAllowed: '이 요청을 승인할 권한이 없습니다',
    pending: (name: string, minutes: number) =>
      `⏳ \`${name}\` 실행 승인을 텔레그램으로 사용자에게 요청했고 아직 답이 없다. 아무것도 바꾸지 않았다. ` +
      `사용자가 승인한 뒤 **인자를 하나도 바꾸지 말고** 같은 호출을 다시 하면 그때 한 번 실행된다 (요청은 약 ${minutes}분 뒤 만료). ` +
      `인자를 바꾸면 새 요청이 된다. 답을 재촉하려고 짧은 간격으로 반복 호출하지 말고, 사용자에게 텔레그램 승인을 기다린다고 알릴 것.`,
    declined: (name: string) =>
      `⛔ 사용자가 텔레그램에서 \`${name}\` 실행을 거절해 아무것도 바꾸지 않았다. 다시 시도하지 말고 사용자에게 어떻게 할지 물을 것.`,
    cooldown: (name: string, minutes: number) =>
      `⛔ 같은 \`${name}\` 요청을 사용자가 방금 거절해 다시 묻지 않고 거부했다 (${minutes}분 후 다시 물을 수 있다). 다시 시도하지 말 것.`,
    alreadyUsed: (name: string) =>
      `⛔ 이 승인은 동시에 들어온 같은 \`${name}\` 호출이 이미 한 번 썼다. 이 호출은 실행하지 않았다. 한 번 더 실행해야 한다면 다시 호출해 새 승인을 받을 것.`,
    tooMany: (name: string, max: number) =>
      `⛔ 답을 기다리는 승인 요청이 이미 ${max}개라 \`${name}\` 은(는) 새로 묻지 않았다. 아무것도 바꾸지 않았다. 앞의 요청이 끝난 뒤 다시 할 것.`,
    failed: (name: string, reason: string) =>
      `⛔ \`${name}\` 의 텔레그램 승인을 확인하지 못해 아무것도 바꾸지 않았다 (${reason}). 자동으로 반복하지 말고 사용자에게 알릴 것.`,
    conflict: (env: string) =>
      `다른 프로세스가 같은 승인 봇 토큰으로 업데이트를 받고 있거나 그 봇에 웹훅이 걸려 있다 — mimi-seed 프로세스마다 ${env} 를 따로 써야 한다`,
    aborted: '호출이 중단됨',
  },
  {
    missing: (env: string) => `${env} is not set`,
    badToken: (env: string) => `${env} is not a Telegram bot token`,
    badChat: (env: string) => `${env} must be a numeric chat id`,
    badUsers: (env: string) => `${env} must be comma-separated numeric user ids`,
    groupNeedsUsers: (chat: string, users: string) => `${chat} is a group chat, so ${users} must name who may approve`,
    misconfigured: (name: string, problem: string) =>
      `⛔ \`${name}\` needs Telegram approval, but the approval channel is misconfigured, so it did not run (${problem}). ` +
      `Nothing was changed. The user must fix this MCP server's settings — do not change them yourself.`,
    title: (title: string) => `⚠️ Approval needed — ${title}`,
    from: (client: string) => `Requested by agent: ${client}`,
    intro: 'An AI agent is about to run an action that is hard to undo, publishes externally, or handles credentials. Approve only if the arguments below are what you intended.',
    truncated: '⚠️ Some values were too long and were shortened. Decline if you cannot check the omitted part.',
    args: 'Arguments:',
    none: '(none)',
    footer: (id: string, minutes: number) => `Request ${id} · expires in ${minutes} min`,
    approveButton: '✅ Approve',
    declineButton: '❌ Decline',
    approvedLine: (who: string) => `✅ Approved by ${who} — it runs once when the agent repeats the same call.`,
    declinedLine: (who: string) => `❌ Declined by ${who} — it will not run.`,
    expiredLine: '⌛ Expired request — it will not run.',
    toastApproved: 'Approved',
    toastDeclined: 'Declined',
    toastExpired: 'This request has expired',
    toastNotAllowed: 'You are not allowed to approve this request',
    pending: (name: string, minutes: number) =>
      `⏳ Approval for \`${name}\` was requested from the user on Telegram and has no answer yet. Nothing was changed. ` +
      `Once the user approves, repeat the same call **with exactly the same arguments** and it runs once (the request expires in about ${minutes} min). ` +
      `Changing any argument makes a new request. Do not call again in a tight loop to hurry the answer; tell the user you are waiting for their Telegram approval.`,
    declined: (name: string) =>
      `⛔ The user declined \`${name}\` on Telegram, so nothing was changed. Do not retry — ask the user how to proceed.`,
    cooldown: (name: string, minutes: number) =>
      `⛔ The user just declined this same \`${name}\` request, so it was refused without asking again (it can be asked again in ${minutes} min). Do not retry.`,
    alreadyUsed: (name: string) =>
      `⛔ This approval was already used once by an identical \`${name}\` call that was waiting at the same time. This call did not run. If it must run again, call again to get a new approval.`,
    tooMany: (name: string, max: number) =>
      `⛔ ${max} approval requests are already waiting for an answer, so \`${name}\` was not asked. Nothing was changed. Try again after those are answered.`,
    failed: (name: string, reason: string) =>
      `⛔ Could not check Telegram approval for \`${name}\`, so nothing was changed (${reason}). Do not retry automatically; tell the user.`,
    conflict: (env: string) =>
      `another process is receiving updates with the same approval bot token, or that bot has a webhook — each mimi-seed process needs its own ${env}`,
    aborted: 'call aborted',
  },
);

// ── 설정 ──────────────────────────────────────────────────────────────────

export interface TelegramConfig {
  token: string;
  chatId: string;
  userIds: ReadonlySet<string>;
}

const TOKEN_SHAPE = /^\d+:[A-Za-z0-9_-]+$/;
const CHAT_SHAPE = /^-?\d+$/;
const USER_SHAPE = /^\d+$/;

/** 환경에서 텔레그램 승인 설정을 읽는다. 값이 틀리면 원인을 돌려준다 — 토큰 값은 절대 메시지에 넣지 않는다. */
export function telegramConfig(env: NodeJS.ProcessEnv): { config: TelegramConfig; problem?: undefined } | { config?: undefined; problem: string } {
  const m = T();
  const token = env[TELEGRAM_TOKEN_ENV]?.trim();
  if (!token) return { problem: m.missing(TELEGRAM_TOKEN_ENV) };
  if (!TOKEN_SHAPE.test(token)) return { problem: m.badToken(TELEGRAM_TOKEN_ENV) };
  const chatId = env[TELEGRAM_CHAT_ENV]?.trim();
  if (!chatId) return { problem: m.missing(TELEGRAM_CHAT_ENV) };
  if (!CHAT_SHAPE.test(chatId)) return { problem: m.badChat(TELEGRAM_CHAT_ENV) };
  const users = (env[TELEGRAM_USERS_ENV] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (users.some((u) => !USER_SHAPE.test(u))) return { problem: m.badUsers(TELEGRAM_USERS_ENV) };
  if (users.length === 0) {
    // 1:1 채팅의 채팅 ID 는 상대 사용자 ID 와 같다. 그룹(음수 ID)은 누가 승인할지 따로 정해야 한다.
    if (chatId.startsWith('-')) return { problem: m.groupNeedsUsers(TELEGRAM_CHAT_ENV, TELEGRAM_USERS_ENV) };
    users.push(chatId);
  }
  return { config: { token, chatId, userIds: new Set(users) } };
}

/** 한 호출이 답을 기다리는 시간(초). 잘못된 값은 기본값. */
export function approvalWaitSeconds(env: NodeJS.ProcessEnv): number {
  const raw = env[APPROVAL_WAIT_ENV]?.trim();
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_WAIT_SECONDS;
  return Math.min(Number(raw), MAX_WAIT_SECONDS);
}

// ── 텔레그램 Bot API ───────────────────────────────────────────────────────

class TelegramError extends Error {
  constructor(readonly code: number | undefined, message: string) {
    super(message);
  }
}

/** 토큰은 URL 경로에 들어간다 — 타임아웃·네트워크 오류 문구(엔드포인트 라벨)에 섞여 나오지 않게 지운다. */
const redact = (text: string, token: string) => oneLine(text.split(token).join('<token>'));

async function telegram<R>(cfg: TelegramConfig, method: string, body: Record<string, unknown>, timeoutMs = API_TIMEOUT_MS): Promise<R> {
  const url = new URL(method, `https://api.telegram.org/bot${cfg.token}/`);
  let res: Response;
  try {
    res = await fetchWithTimeout(
      url,
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
      { timeoutMs, maxAttempts: 1 },
    );
  } catch (e) {
    throw new TelegramError(undefined, redact(e instanceof Error ? e.message : String(e), cfg.token));
  }
  const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: R; error_code?: number; description?: string } | null;
  if (!json?.ok) {
    const code = json?.error_code ?? res.status;
    throw new TelegramError(code, redact(`Telegram ${method} ${code}: ${json?.description ?? res.statusText}`, cfg.token));
  }
  return json.result as R;
}

interface TgUser { id: number; first_name?: string; username?: string }
interface TgMessage { message_id: number; chat: { id: number }; text?: string }
interface TgCallback { id: string; from: TgUser; message?: TgMessage; data?: string }
interface TgUpdate { update_id: number; callback_query?: TgCallback }

// ── 상태 ──────────────────────────────────────────────────────────────────

interface TgRequest {
  id: string;
  key: string;
  messageId: number;
  expiresAt: number;
  status: 'pending' | 'approved' | 'declined';
  /** 승인을 이미 쓴 호출이 있는가 — 같은 호출이 동시에 기다리다 승인 하나로 두 번 실행되지 않게. */
  used?: boolean;
}

interface TgState {
  byKey: Map<string, TgRequest>;
  byId: Map<string, TgRequest>;
  refusedUntil: Map<string, number>;
  offset: number;
  /** 진행 중인 getUpdates — 같은 프로세스의 동시 호출이 서로 409 를 내지 않게 하나를 함께 기다린다. */
  poll?: Promise<void>;
}

const states = new WeakMap<McpServer, TgState>();
const stateOf = (server: McpServer): TgState => {
  let s = states.get(server);
  if (!s) states.set(server, (s = { byKey: new Map(), byId: new Map(), refusedUntil: new Map(), offset: 0 }));
  return s;
};

function forget(st: TgState, req: TgRequest) {
  if (st.byKey.get(req.key) === req) st.byKey.delete(req.key);
  st.byId.delete(req.id);
}

/** 수명이 다한 요청을 버리고 그 메시지의 버튼을 내린다 (실패해도 무시 — 버튼을 눌러도 만료로 답한다). */
function prune(cfg: TelegramConfig, st: TgState, t: number) {
  for (const [k, until] of st.refusedUntil) if (until <= t) st.refusedUntil.delete(k);
  for (const req of [...st.byKey.values()]) {
    if (req.expiresAt > t) continue;
    forget(st, req);
    void closeMessage(cfg, req.messageId, undefined, T().expiredLine);
  }
}

/** 메시지 끝에 결과 한 줄을 붙이고 버튼을 없앤다. 원문을 모르면 버튼만 없앤다. */
async function closeMessage(cfg: TelegramConfig, messageId: number, text: string | undefined, line: string) {
  try {
    if (text === undefined) {
      await telegram(cfg, 'editMessageReplyMarkup', { chat_id: cfg.chatId, message_id: messageId, reply_markup: { inline_keyboard: [] } });
    } else {
      await telegram(cfg, 'editMessageText', {
        chat_id: cfg.chatId,
        message_id: messageId,
        text: `${text}\n\n${line}`.slice(0, 4096),
        reply_markup: { inline_keyboard: [] },
      });
    }
  } catch (e) {
    process.stderr.write(`[mimi-seed] telegram approval: could not update message (${e instanceof Error ? e.message : String(e)})\n`);
  }
}

async function answerCallback(cfg: TelegramConfig, id: string, text: string) {
  try {
    await telegram(cfg, 'answerCallbackQuery', { callback_query_id: id, text });
  } catch (e) {
    process.stderr.write(`[mimi-seed] telegram approval: could not answer button (${e instanceof Error ? e.message : String(e)})\n`);
  }
}

const CALLBACK_DATA = /^([ad]):([0-9a-f]{16})$/;
const displayName = (u: TgUser) => oneLine(u.username ? `@${u.username}` : u.first_name || String(u.id)).slice(0, 64);

async function handleCallback(cfg: TelegramConfig, st: TgState, cq: TgCallback, t: number) {
  const m = T();
  const match = CALLBACK_DATA.exec(cq.data ?? '');
  if (!match) return;
  const [, verb, id] = match;
  // 채팅과 누른 사람을 둘 다 본다 — 승인 봇을 다른 채팅에 끌어들이거나, 그룹의 다른 사람이 누른 버튼은 인정하지 않는다.
  const inChat = cq.message !== undefined && String(cq.message.chat.id) === cfg.chatId;
  if (!inChat || !cfg.userIds.has(String(cq.from.id))) {
    process.stderr.write(`[mimi-seed] telegram approval: ignored a button from user ${cq.from.id} (not allowed)\n`);
    await answerCallback(cfg, cq.id, m.toastNotAllowed);
    return;
  }
  const req = st.byId.get(id);
  if (!req || req.status !== 'pending' || req.expiresAt <= t || req.messageId !== cq.message?.message_id) {
    // 다른(이전) 프로세스의 요청이거나 이미 끝난 요청 — 버튼만 내린다.
    await answerCallback(cfg, cq.id, m.toastExpired);
    if (cq.message && !req) await closeMessage(cfg, cq.message.message_id, cq.message.text, m.expiredLine);
    return;
  }
  const who = displayName(cq.from);
  req.status = verb === 'a' ? 'approved' : 'declined';
  if (req.status === 'declined') {
    // 거절은 여기서 끝낸다 — 에이전트는 거절된 호출을 다시 부르지 않으므로, 그 호출을 기다리면 요청이 자리를 차지한다.
    forget(st, req);
    st.refusedUntil.set(req.key, t + DECLINE_COOLDOWN_MS);
  }
  process.stderr.write(`[mimi-seed] telegram approval ${req.id}: ${req.status} by user ${cq.from.id}\n`);
  await answerCallback(cfg, cq.id, req.status === 'approved' ? m.toastApproved : m.toastDeclined);
  await closeMessage(cfg, req.messageId, cq.message?.text, req.status === 'approved' ? m.approvedLine(who) : m.declinedLine(who));
}

function pollOnce(cfg: TelegramConfig, st: TgState, timeoutSeconds: number, now: () => number): Promise<void> {
  if (st.poll) return st.poll;
  st.poll = (async () => {
    const updates = await telegram<TgUpdate[]>(
      cfg,
      'getUpdates',
      { offset: st.offset, timeout: timeoutSeconds, allowed_updates: ['callback_query'] },
      timeoutSeconds * 1000 + API_TIMEOUT_MS,
    );
    for (const u of updates) {
      st.offset = Math.max(st.offset, u.update_id + 1);
      if (u.callback_query) await handleCallback(cfg, st, u.callback_query, now());
    }
  })().finally(() => {
    st.poll = undefined;
  });
  return st.poll;
}

function buildMessage(server: McpServer, call: ApprovalCall, id: string): string {
  const m = T();
  const client = server.server.getClientVersion()?.name;
  const head = [
    m.title(call.title),
    ...(client ? [m.from(oneLine(client).slice(0, 80))] : []),
    '',
    m.intro,
  ];
  const footer = ['', m.footer(id.slice(0, 6), Math.round(TELEGRAM_REQUEST_TTL_MS / 60_000))];
  let args = call.argLines.length ? call.argLines.join('\n') : `  ${m.none}`;
  let truncated = call.truncated;
  const budget = MESSAGE_MAX - [...head, m.truncated, m.args, ...footer].join('\n').length - 8;
  if (args.length > budget) {
    args = `${args.slice(0, Math.max(0, budget - 2))} …`;
    truncated = true;
  }
  return [...head, ...(truncated ? ['', m.truncated] : []), '', m.args, args, ...footer].join('\n');
}

const failReason = (e: unknown) =>
  e instanceof TelegramError && e.code === 409 ? T().conflict(TELEGRAM_TOKEN_ENV) : e instanceof Error ? e.message : String(e);

const refuse = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

/** 승인되면 `null`, 아니면 실행 대신 돌려줄 결과. */
export async function requestTelegramApproval(
  server: McpServer,
  call: ApprovalCall,
  options: { signal?: AbortSignal; now?: () => number; env?: NodeJS.ProcessEnv } = {},
): Promise<CallToolResult | null> {
  const m = T();
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const { config, problem } = telegramConfig(env);
  if (!config) return refuse(m.misconfigured(call.name, problem));

  const st = stateOf(server);
  const key = callKey(call.name, call.args);
  prune(config, st, now());
  const until = st.refusedUntil.get(key);
  if (until !== undefined && until > now()) return refuse(m.cooldown(call.name, Math.ceil((until - now()) / 60_000)));

  let req = st.byKey.get(key);
  if (!req) {
    // 자리가 찼다면 먼저 쌓인 답을 읽는다 — 다른 요청에 눌린 거절·승인이 자리를 비울 수 있다.
    const open = () => [...st.byKey.values()].filter((r) => r.status === 'pending').length;
    if (open() >= TELEGRAM_MAX_PENDING) {
      try {
        await pollOnce(config, st, 0, now);
      } catch (e) {
        return refuse(m.failed(call.name, failReason(e)));
      }
      const t = now();
      const until2 = st.refusedUntil.get(key);
      if (until2 !== undefined && until2 > t) return refuse(m.cooldown(call.name, Math.ceil((until2 - t) / 60_000)));
      // 기다리는 사이 같은 호출이 자리를 잡았을 수 있다 — 그러면 그 요청을 함께 기다린다.
      req = st.byKey.get(key);
      if (!req && open() >= TELEGRAM_MAX_PENDING) return refuse(m.tooMany(call.name, TELEGRAM_MAX_PENDING));
    }
  }
  if (!req) {
    const id = randomBytes(8).toString('hex');
    // 보내기 전에 자리를 잡는다 — 동시에 들어온 같은 호출이 메시지를 두 번 보내지 않게. 메시지 ID 는 보낸 뒤 채운다
    // (버튼은 메시지가 있어야 눌리므로 그 전에 콜백이 올 수 없다).
    const pending: TgRequest = { id, key, messageId: -1, expiresAt: now() + TELEGRAM_REQUEST_TTL_MS, status: 'pending' };
    req = pending;
    st.byKey.set(key, pending);
    st.byId.set(id, pending);
    try {
      const sent = await telegram<TgMessage>(config, 'sendMessage', {
        chat_id: config.chatId,
        // parse_mode 없이 평문으로 보낸다 — 인자 값이 서식·링크로 해석되지 않게.
        text: buildMessage(server, call, id),
        link_preview_options: { is_disabled: true },
        reply_markup: {
          inline_keyboard: [[
            { text: m.approveButton, callback_data: `a:${id}` },
            { text: m.declineButton, callback_data: `d:${id}` },
          ]],
        },
      });
      pending.messageId = sent.message_id;
    } catch (e) {
      forget(st, pending);
      return refuse(m.failed(call.name, e instanceof Error ? e.message : String(e)));
    }
    process.stderr.write(`[mimi-seed] telegram approval ${req.id}: asked for ${call.name}\n`);
  }

  const deadline = now() + approvalWaitSeconds(env) * 1000;
  try {
    do {
      if (req.status !== 'pending') break;
      if (options.signal?.aborted) return refuse(m.failed(call.name, m.aborted));
      const left = Math.max(0, Math.ceil((deadline - now()) / 1000));
      await pollOnce(config, st, Math.min(LONG_POLL_SECONDS, left), now);
    } while (req.status === 'pending' && now() < deadline);
  } catch (e) {
    return refuse(m.failed(call.name, failReason(e)));
  }

  if (req.status === 'approved') {
    if (req.used) return refuse(m.alreadyUsed(call.name));
    req.used = true; // 한 번만 쓴다
    forget(st, req);
    return null;
  }
  if (req.status === 'declined') {
    forget(st, req);
    st.refusedUntil.set(key, now() + DECLINE_COOLDOWN_MS);
    return refuse(m.declined(call.name));
  }
  return refuse(m.pending(call.name, Math.max(1, Math.ceil((req.expiresAt - now()) / 60_000))));
}
