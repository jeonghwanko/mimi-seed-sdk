import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { closeMessage } from './telegram-api.js';
import { telegramConfig, type TelegramConfig } from './telegram-config.js';
import { telegramText } from './telegram-messages.js';
import { APPROVAL_STATE_DIR_ENV, finishOwner, openRelay, pruneRelay, type Relay } from './telegram-relay.js';

export interface TgRequest {
  id: string;
  key: string;
  messageId: number;
  expiresAt: number;
  status: 'pending' | 'approved' | 'declined';
  /** 승인을 이미 쓴 호출이 있는가 — 같은 호출이 동시에 기다리다 승인 하나로 두 번 실행되지 않게. */
  used?: boolean;
  waiters: number;
}

export interface TgState {
  byKey: Map<string, TgRequest>;
  byId: Map<string, TgRequest>;
  refusedUntil: Map<string, number>;
  offset: number;
  /** `offset` 을 마지막으로 올린 시각 — 오래되면 믿지 않는다 (OFFSET_TRUST_MS). */
  offsetAt: number;
  /** 진행 중인 getUpdates — 같은 프로세스의 동시 호출이 서로 409 를 내지 않게 하나를 함께 기다린다. */
  poll?: Promise<void>;
  relay: Relay;
  config: TelegramConfig;
  stateDir?: string;
}

const states = new WeakMap<McpServer, TgState>();

function matches(st: TgState, cfg: TelegramConfig, env: NodeJS.ProcessEnv): boolean {
  return st.config.token === cfg.token && st.config.chatId === cfg.chatId
    && st.stateDir === env[APPROVAL_STATE_DIR_ENV]?.trim()
    && st.config.userIds.size === cfg.userIds.size
    && [...cfg.userIds].every((id) => st.config.userIds.has(id));
}

// Never carry an approval or an in-flight poll across a change of bot, chat or approvers.
export function stateOf(server: McpServer, config: TelegramConfig, env: NodeJS.ProcessEnv): TgState {
  const current = states.get(server);
  if (current && matches(current, config, env)) return current;
  const st: TgState = {
    config, relay: openRelay(config.token, env), stateDir: env[APPROVAL_STATE_DIR_ENV]?.trim(),
    byKey: new Map(), byId: new Map(), refusedUntil: current?.refusedUntil ?? new Map(),
    offset: 0, offsetAt: 0,
  };
  if (current) retire(current);
  states.set(server, st);
  return st;
}

function retire(st: TgState) {
  for (const req of st.byId.values()) forget(st, req);
}

export function stillCurrent(server: McpServer, st: TgState, env: NodeJS.ProcessEnv): boolean {
  if (states.get(server) !== st) return false;
  const { config } = telegramConfig(env);
  if (config && matches(st, config, env)) return true;
  retire(st);
  return false;
}

/**
 * 공유 상태(lib/telegram-relay.ts) 작업을 감싼다. 디스크가 잠겼거나(Windows 백신·색인기) 가득 찼거나 쓸 수 없어도
 * 도구 호출이 예외로 깨지지 않게, stderr 에 남기고 `fallback` 을 쓴다. 승인 쪽으로 기우는 fallback 은 없다 —
 * 놓친 응답은 "기다림" 으로, 못 읽은 주인은 "건드리지 않음" 으로 끝난다.
 */
export function shared<T>(what: string, fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch (e) {
    process.stderr.write(`[mimi-seed] telegram approval: could not ${what} (${e instanceof Error ? e.message : String(e)})\n`);
    return fallback;
  }
}

/** 요청을 이 프로세스에서 지운다. 공유 표시는 "끝남" 으로 남겨, 다시 오는 같은 버튼 응답이 아무 일도 하지 않게 한다. */
export function forget(st: TgState, req: TgRequest) {
  if (st.byKey.get(req.key) === req) st.byKey.delete(req.key);
  st.byId.delete(req.id);
  const relay = st.relay;
  shared('mark a request finished', () => finishOwner(relay, req.id, req.expiresAt), undefined);
}

/** 수명이 다한 요청을 버리고 그 메시지의 버튼을 내린다 (실패해도 무시 — 버튼을 눌러도 만료로 답한다). */
export function prune(st: TgState, t: number) {
  for (const [k, until] of st.refusedUntil) if (until <= t) st.refusedUntil.delete(k);
  const relay = st.relay;
  shared('prune the shared approval state', () => pruneRelay(relay, t), undefined);
  for (const req of [...st.byKey.values()]) {
    if (req.expiresAt > t) continue;
    forget(st, req);
    void closeMessage(st.config, req.messageId, undefined, telegramText().expiredLine);
  }
}
