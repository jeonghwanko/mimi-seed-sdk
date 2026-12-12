import { randomBytes } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { callKey, type ApprovalCall } from './approval-call.js';
import { sendApprovalMessage, TelegramError } from './telegram-api.js';
import {
  approvalWaitSeconds, telegramConfig, TELEGRAM_MAX_PENDING, TELEGRAM_REQUEST_TTL_MS, TELEGRAM_TOKEN_ENV,
} from './telegram-config.js';
import { buildMessage, telegramText } from './telegram-messages.js';
import { pollOnce } from './telegram-poll.js';
import { APPROVAL_STATE_DIR_ENV, dropOwner, markOwner, releasePoller } from './telegram-relay.js';
import { forget, prune, shared, stateOf, stillCurrent, type TgRequest, type TgState } from './telegram-state.js';

export {
  APPROVAL_WAIT_ENV, approvalWaitSeconds, DEFAULT_WAIT_SECONDS, MAX_WAIT_SECONDS, TELEGRAM_CHAT_ENV,
  TELEGRAM_MAX_PENDING, TELEGRAM_REQUEST_TTL_MS, TELEGRAM_TOKEN_ENV, TELEGRAM_USERS_ENV,
  telegramConfig, type TelegramConfig,
} from './telegram-config.js';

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
 * 한 봇을 여럿이 쓴다: 텔레그램은 한 봇의 업데이트를 한 `getUpdates` 에게만 준다. 그래서 이 PC 의 mimi-seed
 * 프로세스들(Claude Code·Codex, 메인·소셜, 세션마다)은 lib/telegram-relay.ts 의 공유 폴더로 한 명만 묻고 나머지는
 * 우편함으로 받는다. 같은 봇을 **다른 컴퓨터**에서 쓰거나 그 봇에 웹훅을 걸면 여전히 충돌한다 (409).
 * 동시에 열린 요청 수와 거절 쿨다운은 프로세스마다 따로 센다.
 */

const LONG_POLL_SECONDS = 10;

const failReason = (e: unknown) =>
  e instanceof TelegramError && e.code === 409 ? telegramText().conflict(TELEGRAM_TOKEN_ENV) : e instanceof Error ? e.message : String(e);

const refuse = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

/** 승인되면 `null`, 아니면 실행 대신 돌려줄 결과. */
export async function requestTelegramApproval(
  server: McpServer,
  call: ApprovalCall,
  options: { signal?: AbortSignal; now?: () => number; env?: NodeJS.ProcessEnv } = {},
): Promise<CallToolResult | null> {
  const m = telegramText();
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const { config, problem } = telegramConfig(env);
  if (!config) return refuse(m.misconfigured(call.name, problem));
  if (options.signal?.aborted) return refuse(m.failed(call.name, m.aborted));

  let st: TgState;
  try {
    st = stateOf(server, config, env);
  } catch (e) {
    // 공유 상태 폴더를 만들 수 없다 (읽기 전용 HOME 등) — 실행하지 않는다.
    return refuse(m.failed(call.name, `${APPROVAL_STATE_DIR_ENV}: ${e instanceof Error ? e.message : String(e)}`));
  }
  const { relay } = st;
  const interrupted = () => options.signal?.aborted || !stillCurrent(server, st, env);
  const release = () => shared('release the poller marker', () => releasePoller(relay), undefined);
  const key = callKey(call.name, call.args);
  prune(st, now());
  const until = st.refusedUntil.get(key);
  if (until !== undefined && until > now()) return refuse(m.cooldown(call.name, Math.ceil((until - now()) / 60_000)));

  let req = st.byKey.get(key);
  if (!req) {
    // 자리가 찼다면 먼저 쌓인 답을 읽는다 — 다른 요청에 눌린 거절·승인이 자리를 비울 수 있다.
    const open = () => [...st.byKey.values()].filter((r) => r.status === 'pending').length;
    if (open() >= TELEGRAM_MAX_PENDING) {
      try {
        await pollOnce(st, 0, now);
      } catch (e) {
        return refuse(m.failed(call.name, failReason(e)));
      } finally {
        release(); // 아래에서 바로 돌아가도 폴러 표시를 남기지 않는다
      }
      if (interrupted()) return refuse(m.failed(call.name, m.aborted));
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
    const pending: TgRequest = { id, key, messageId: -1, waiters: 0, expiresAt: now() + TELEGRAM_REQUEST_TTL_MS, status: 'pending' };
    req = pending;
    st.byKey.set(key, pending);
    st.byId.set(id, pending);
    try {
      // 보내기 전에 주인 표시를 남긴다 — 버튼이 바로 눌려 다른 서버의 폴러가 받아도 이 서버로 넘어오게.
      // 못 남기면 보내지 않는다: 다른 서버가 이 요청의 버튼을 "주인 없음" 으로 닫아 버린다.
      markOwner(relay, id, pending.expiresAt);
      pending.messageId = await sendApprovalMessage(config, id, buildMessage(server, call, id, TELEGRAM_REQUEST_TTL_MS));
    } catch (e) {
      if (st.byKey.get(key) === pending) st.byKey.delete(key);
      st.byId.delete(id);
      shared('drop a request owner', () => dropOwner(relay, id), undefined);
      return refuse(m.failed(call.name, e instanceof Error ? e.message : String(e)));
    }
    process.stderr.write(`[mimi-seed] telegram approval ${req.id}: asked for ${call.name}\n`);
  }

  const deadline = Math.min(now() + approvalWaitSeconds(env) * 1000, req.expiresAt);
  req.waiters += 1;
  try {
    do {
      if (req.status !== 'pending') break;
      if (interrupted()) return refuse(m.failed(call.name, m.aborted));
      const left = Math.max(0, Math.ceil((deadline - now()) / 1000));
      await pollOnce(st, Math.min(LONG_POLL_SECONDS, left), now);
    } while (req.status === 'pending' && now() < deadline);
  } catch (e) {
    return refuse(m.failed(call.name, failReason(e)));
  } finally {
    // 기다림이 끝나면 폴러 자리를 내준다 — 기다리는 다른 서버가 오래된 표시를 기다리지 않고 바로 이어받는다.
    release();
    req.waiters -= 1;
    // 명시적으로 취소된 마지막 대기자의 승인은 다음 호출에 넘기지 않는다.
    if (options.signal?.aborted && !req.waiters && st.byKey.get(key) === req) forget(st, req);
  }

  // The call may have been cancelled or expired while Telegram acknowledged the button.
  if (interrupted()) return refuse(m.failed(call.name, m.aborted));
  const finishedAt = now();
  if (req.expiresAt <= finishedAt) {
    prune(st, finishedAt);
    return refuse(m.expiredLine);
  }
  if (req.status === 'approved') {
    if (req.used) return refuse(m.alreadyUsed(call.name));
    req.used = true; // 한 번만 쓴다
    forget(st, req);
    return null;
  }
  if (req.status === 'declined') return refuse(m.declined(call.name));
  return refuse(m.pending(call.name, Math.max(1, Math.ceil((req.expiresAt - finishedAt) / 60_000))));
}
