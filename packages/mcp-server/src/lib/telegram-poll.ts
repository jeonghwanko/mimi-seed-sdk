import { DECLINE_COOLDOWN_MS, oneLine } from './approval-call.js';
import { answerCallback, closeMessage, getUpdates, TelegramError, type TgUpdate } from './telegram-api.js';
import { telegramText } from './telegram-messages.js';
import {
  beatPoller, OFFSET_TRUST_MS, otherPollerActive, ownerState, putInbox,
  readOffset, takeInbox, writeOffset, type RelayCallback,
} from './telegram-relay.js';
import { forget, shared, type TgState } from './telegram-state.js';

const CALLBACK_DATA = /^([ad]):([0-9a-f]{16})$/;
const displayName = (u: RelayCallback['from']) => oneLine(u.username ? `@${u.username}` : u.first_name || String(u.id)).slice(0, 64);

/** `updateId` 는 폴러가 텔레그램에서 직접 받은 응답에만 있다 (우편함에서 꺼낸 응답에는 없다 — 그건 늘 이 서버 것이다). */
async function handleCallback(st: TgState, cq: RelayCallback, t: number, updateId?: number) {
  const cfg = st.config;
  const m = telegramText();
  const match = CALLBACK_DATA.exec(cq.data ?? '');
  if (!match) return;
  const [, verb, id] = match;
  const req = st.byId.get(id);
  const relay = st.relay;
  if (!req) {
    // 이 서버의 요청이 아니다. 같은 봇을 쓰는 다른 서버가 기다리면 그 우편함으로 넘긴다 — 누른 사람 검사와 결정은
    // 그 주인이 자기 설정으로 한다. 끝난 요청에 다시 온 응답(폴러가 죽어 재전송)은 알림만 답하고 메시지는 두며,
    // 주인 표시를 못 읽으면 남의 메시지일 수 있으니 아무것도 건드리지 않는다.
    const owner = shared('read a request owner', () => ownerState(relay, id, t), 'unknown' as const);
    if (owner === 'live') {
      if (updateId !== undefined) shared('relay a button press', () => putInbox(relay, id, updateId, cq), undefined);
      return;
    }
    if (owner === 'unknown') return;
    if (owner === 'done') return answerCallback(cfg, cq.id, m.toastExpired);
  }
  // 채팅과 누른 사람을 둘 다 본다 — 승인 봇을 다른 채팅에 끌어들이거나, 그룹의 다른 사람이 누른 버튼은 인정하지 않는다.
  // 다른 서버의 폴러가 넘겨 준 응답도 여기서 이 서버의 설정으로 다시 검사한다.
  const inChat = cq.message !== undefined && String(cq.message.chat.id) === cfg.chatId;
  if (!inChat || !cfg.userIds.has(String(cq.from.id))) {
    process.stderr.write(`[mimi-seed] telegram approval: ignored a button from user ${cq.from.id} (not allowed)\n`);
    await answerCallback(cfg, cq.id, m.toastNotAllowed);
    return;
  }
  if (!req) {
    // 주인이 없다 (죽었거나 만료) — 버튼을 내린다.
    await answerCallback(cfg, cq.id, m.toastExpired);
    if (cq.message) await closeMessage(cfg, cq.message.message_id, cq.message.text, m.expiredLine);
    return;
  }
  if (req.status !== 'pending' || req.expiresAt <= t || req.messageId !== cq.message?.message_id) {
    // 이미 끝났거나 만료된 이 서버의 요청 — 버튼 알림만 답한다.
    await answerCallback(cfg, cq.id, m.toastExpired);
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

/** 다른 서버의 폴러가 이 서버 앞으로 넘긴 버튼 응답을 처리한다. */
async function drainInbox(st: TgState, now: () => number) {
  const relay = st.relay;
  for (const req of [...st.byId.values()]) {
    if (req.status !== 'pending') continue;
    // 눌린 순서대로 — 처음 인정된 응답이 결정하고, 뒤의 것은 "이미 끝남" 알림만 받는다 (직접 받을 때와 같다).
    for (const cq of shared('read the approval inbox', () => takeInbox(relay, req.id), [])) await handleCallback(st, cq, now());
  }
}

/** 한 번 물러난 뒤 다시 묻기 전에 쉬는 시간 (무작위 — 동시에 폴러가 된 두 서버가 또 겹치지 않게). */
const CONFLICT_RETRY_MS = () => 200 + Math.floor(Math.random() * 600);

/** 폴러가 아닐 때 다음 확인까지 쉬는 시간. 다른 폴러가 넘겨 준 응답을 이 간격으로 본다. */
const RELAY_CHECK_MS = 1000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 한 번 확인한다. 같은 봇을 쓰는 다른 서버가 이미 묻고 있으면 텔레그램에 묻지 않고 우편함만 본다 (잠시 쉰 뒤).
 * 아니면 이 서버가 폴러로서 묻고, 받은 응답 중 남의 것은 그 주인의 우편함에 넣는다.
 */
export function pollOnce(st: TgState, timeoutSeconds: number, now: () => number): Promise<void> {
  if (st.poll) return st.poll;
  const relay = st.relay;
  const waitForOther = async () => {
    await drainInbox(st, now);
    if (timeoutSeconds > 0) {
      await sleep(Math.min(RELAY_CHECK_MS, timeoutSeconds * 1000));
      await drainInbox(st, now);
    }
  };
  // 표시를 못 읽으면 "다른 폴러 없음" 으로 보고 직접 묻는다 — 겹치면 409 처리로 돌아온다.
  const otherActive = () => shared('read the poller marker', () => otherPollerActive(relay, now()), false);
  const beat = () => shared('mark this process as the poller', () => beatPoller(relay, now()), undefined);
  const is409 = (e: unknown) => e instanceof TelegramError && e.code === 409;
  st.poll = (async () => {
    await drainInbox(st, now);
    if (otherActive()) return waitForOther();
    beat();
    // 오래된 위치는 믿지 않는다 (OFFSET_TRUST_MS — 일주일 조용하면 텔레그램이 update_id 를 무작위로 다시 고른다).
    const readStart = () =>
      Math.max(
        now() - st.offsetAt < OFFSET_TRUST_MS ? st.offset : 0,
        shared('read the shared offset', () => readOffset(relay, now()), 0),
      );
    let offset = readStart();
    const ask = () => getUpdates(st.config, offset, timeoutSeconds);
    let updates: TgUpdate[];
    try {
      updates = await ask();
    } catch (e) {
      // 409: 다른 getUpdates 와 겹쳤다. 이 PC 의 다른 서버가 거의 같은 때 폴러가 됐을 수 있다 (둘 다 "폴러 없음" 을 보고
      // 각자 표시를 썼다 — 마지막에 쓴 쪽이 409 를 받으면 표시는 자기 것이다). 살아 있는 다른 폴러가 보이면 맡기고,
      // 아니면 잠시 뒤 **한 번만** 다시 묻는다. 그래도 409 면 이 PC 밖(다른 컴퓨터·예전 버전·웹훅)의 문제다.
      if (!is409(e)) throw e;
      if (otherActive()) return waitForOther();
      await sleep(CONFLICT_RETRY_MS());
      if (otherActive()) return waitForOther();
      beat();
      offset = readStart(); // 쉬는 사이 다른 서버가 처리하고 올렸을 수 있다
      try {
        updates = await ask();
      } catch (e2) {
        if (is409(e2) && otherActive()) return waitForOther();
        throw e2;
      }
    }
    let next = offset;
    for (const u of updates) {
      // 처리 전에 살아 있다고 알린다 — 긴 폴링과 느린 처리(응답마다 텔레그램 호출 둘)가 겹쳐도 다른 서버가 끼어들지 않게.
      beat();
      next = Math.max(next, u.update_id + 1);
      if (u.callback_query) await handleCallback(st, u.callback_query, now(), u.update_id);
    }
    beat(); // 마지막 처리까지 끝났다 — 위치를 쓰기 전에 다른 서버가 끼어들어 같은 응답을 다시 받지 않게
    // 처리(우편함 쓰기 포함)를 마친 **뒤에** 위치를 올린다 — 그 사이 죽으면 다음 폴러가 다시 받는다.
    if (next > offset) {
      st.offset = next;
      st.offsetAt = now();
      shared('save the shared offset', () => writeOffset(relay, next, now()), undefined);
    }
  })().finally(() => {
    st.poll = undefined;
  });
  return st.poll;
}
