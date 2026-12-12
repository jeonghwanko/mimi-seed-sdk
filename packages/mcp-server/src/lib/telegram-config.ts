import { telegramText } from './telegram-messages.js';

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
  const m = telegramText();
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
