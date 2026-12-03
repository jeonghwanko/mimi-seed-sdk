import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CREDENTIAL_DIR_MODE, CREDENTIAL_FILE_MODE, writeFileAtomic } from '#core/atomic-write.js';

/**
 * 한 승인 봇을 이 PC 의 여러 mimi-seed 프로세스가 함께 쓰게 하는 공유 상태 (lib/telegram-approval.ts 가 쓴다).
 *
 * 텔레그램은 한 봇의 업데이트를 한 번에 한 `getUpdates` 에게만 주고, 받아 간 업데이트는 다시 주지 않는다. 그래서
 * 승인을 기다리는 프로세스 중 **하나만** 텔레그램에 묻고(폴러), 받은 버튼 응답 중 남의 요청 것은 그 요청 주인의
 * 우편함에 넣는다. 주인은 우편함을 읽고 **자기 설정으로 다시 검사한 뒤** 스스로 결정한다 — 폴러는 전달만 한다.
 *
 * - `owners/<id>.json`: 요청 주인 표시 (pid · 인스턴스 · 만료). 메시지를 보내기 **전에** 쓴다 — 버튼이 빨리 눌려도
 *   폴러가 주인을 찾는다. 주인이 살아 있지 않은 요청에만 폴러가 "만료" 로 답하고 버튼을 내린다.
 * - `inbox/<id>.<update_id>.json`: 전달된 버튼 응답 하나 + HMAC 서명 (키는 봇 토큰에서 만든다). 서명이 틀린 파일은 무시하고 지운다 —
 *   "이 폴더에 JSON 이 있다" 가 승인이 되지 않게.
 * - `offset`: 다음 `getUpdates` 위치. 우편함에 넣은 **뒤에** 올린다 — 폴러가 그 사이에 죽으면 다음 폴러가 같은
 *   업데이트를 다시 받고, 이미 끝난 요청에 대한 응답은 아무 일도 하지 않는다.
 * - `poller.json`: 지금 묻고 있는 프로세스와 그 마지막 시각. 살아 있는 다른 폴러가 있으면 묻지 않고 우편함만 본다.
 *   잠금이 아니라 안내다 — 둘이 동시에 물어도 텔레그램이 한쪽에 409 를 줄 뿐이고, 그쪽은 우편함으로 물러나거나
 *   잠시 뒤 한 번 다시 묻는다.
 *
 * 이 파일의 함수는 파일 시스템 오류를 던진다. 부르는 쪽(telegram-approval.ts)이 감싸서, 공유 상태를 못 써도 도구
 * 호출이 예외로 깨지지 않고 "실패" 나 "기다림" 으로 끝나게 한다.
 *
 * 위치: `~/.mimi-seed/telegram-approval/<봇 id>/` (`MIMI_SEED_APPROVAL_STATE_DIR` 로 바꾼다). 봇 id 는 토큰의 앞 숫자로,
 * 공개 정보다. 비밀이 아니므로 자격증명 규칙(암호화 봉투)은 쓰지 않고, 원자적 쓰기·0600 만 쓴다.
 *
 * 지키지 못하는 것: 셸을 가진 에이전트는 이 폴더를 지우거나 우편함을 비워 승인을 막을 수 있다(서명 때문에 만들 수는
 * 없다). 승인 게이트 전체와 같은 위협 모델이다 — MCP 도구로만 움직이는 에이전트를 막는다.
 */

export const APPROVAL_STATE_DIR_ENV = 'MIMI_SEED_APPROVAL_STATE_DIR';

/** 폴러가 이보다 오래 소식이 없으면 죽은 것으로 본다 — 긴 폴링(10초) + API 타임아웃(15초)보다 길게. */
export const POLLER_STALE_MS = 30_000;
/** 우편함·주인 표시의 최대 수명 — 요청 수명(30분)보다 조금 길게. */
const LEFTOVER_MS = 35 * 60 * 1000;
const REQUEST_LIFETIME_MS = 30 * 60 * 1000;

const isCode = (e: unknown, code: string) => (e as NodeJS.ErrnoException | undefined)?.code === code;

export interface RelayCallback {
  id: string;
  from: { id: number; first_name?: string; username?: string };
  message?: { message_id: number; chat: { id: number }; text?: string };
  data?: string;
}

export interface Relay {
  dir: string;
  /** 이 McpServer 상태를 구분하는 값 — 같은 프로세스의 다른 서버와도 다르다. */
  instance: string;
  key: Buffer;
}

export function openRelay(token: string, env: NodeJS.ProcessEnv): Relay {
  const base = env[APPROVAL_STATE_DIR_ENV]?.trim() || path.join(os.homedir(), '.mimi-seed', 'telegram-approval');
  const botId = token.split(':')[0];
  const dir = path.join(path.resolve(base), botId);
  for (const sub of ['owners', 'inbox']) fs.mkdirSync(path.join(dir, sub), { recursive: true, mode: CREDENTIAL_DIR_MODE });
  return {
    dir,
    instance: randomUUID(),
    key: createHash('sha256').update(`mimi-seed telegram-approval inbox\0${token}`).digest(),
  };
}

/** 같은 pid 면 살아 있다 (이 프로세스). EPERM 은 다른 사용자의 살아 있는 프로세스. */
function pidAlive(pid: unknown): boolean {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return isCode(e, 'EPERM');
  }
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    // 없는 파일 = 기록 없음. 깨진 파일(쓰는 도중이 아니라 원자적 쓰기라 드물다)도 기록 없음으로 본다 — 어느 쪽도
    // 승인을 만들지 않는다: 주인 표시가 없으면 "만료" 쪽, 우편함이 없으면 계속 기다림.
    if (isCode(e, 'ENOENT') || e instanceof SyntaxError) return undefined;
    throw e;
  }
}

/** 비밀이 아니라 봉투 없이 쓴다 — 원자적으로, 0600. */
const writeState = (file: string, value: unknown) =>
  writeFileAtomic(file, JSON.stringify(value), { mode: CREDENTIAL_FILE_MODE, dirMode: CREDENTIAL_DIR_MODE });

const removeQuietly = (file: string) => fs.rmSync(file, { force: true });

// ── 요청 주인 ───────────────────────────────────────────────────────────────

export function markOwner(r: Relay, id: string, expiresAt: number): void {
  writeState(path.join(r.dir, 'owners', `${id}.json`), { pid: process.pid, instance: r.instance, expiresAt });
}

/**
 * 요청이 끝났다 (승인을 썼거나 거절됐다). 표시를 지우지 않고 "끝남" 으로 남긴다 — 폴러가 죽어 같은 업데이트가 다시
 * 오면, 끝난 요청에 대한 응답은 아무 일도 하지 않아야 한다 (지우면 "주인 없음" 으로 보여 만료 줄로 덮어쓴다).
 */
export function finishOwner(r: Relay, id: string, expiresAt: number): void {
  writeState(path.join(r.dir, 'owners', `${id}.json`), { done: true, expiresAt });
}

/** 메시지를 보내지 못해 요청이 생기지 않았다 — 표시를 지운다. */
export function dropOwner(r: Relay, id: string): void {
  removeQuietly(path.join(r.dir, 'owners', `${id}.json`));
}

/**
 * - `live`: 살아 있는 주인이 기다린다 (다른 프로세스, 또는 같은 프로세스의 다른 서버) → 우편함으로 전달한다.
 * - `done`: 끝난 요청 → 아무것도 하지 않는다.
 * - `none`: 주인이 없다 (죽었거나 만료) → "만료" 로 답하고 버튼을 내린다.
 */
export function ownerState(r: Relay, id: string, now: number): 'live' | 'done' | 'none' {
  const owner = readJson(path.join(r.dir, 'owners', `${id}.json`)) as { pid?: unknown; expiresAt?: unknown; done?: unknown } | undefined;
  if (!owner || typeof owner.expiresAt !== 'number') return 'none';
  if (owner.done === true) return 'done';
  return owner.expiresAt > now && pidAlive(owner.pid) ? 'live' : 'none';
}

// ── 우편함 ─────────────────────────────────────────────────────────────────

const sign = (r: Relay, body: string) => createHmac('sha256', r.key).update(body).digest('hex');

/**
 * 버튼 응답 하나를 주인의 우편함에 넣는다. 응답마다 파일이 따로다 (`<id>.<update_id>.json`) — 한 요청에 눌린 버튼이
 * 여럿이어도(그룹의 다른 사람, 거절 뒤 승인) 뒤의 것이 앞의 것을 덮지 않고, 주인은 눌린 순서대로 처리한다.
 */
export function putInbox(r: Relay, id: string, updateId: number, cq: RelayCallback): void {
  const body = JSON.stringify({ id, updateId, cq });
  writeState(path.join(r.dir, 'inbox', `${id}.${updateId}.json`), { body, sig: sign(r, body) });
}

/** 이 요청 앞으로 온 버튼 응답을 눌린 순서대로 꺼낸다 (꺼내면 지운다). 서명이 맞지 않는 것은 지우고 건너뛴다. */
export function takeInbox(r: Relay, id: string): RelayCallback[] {
  const inbox = path.join(r.dir, 'inbox');
  let names: string[];
  try {
    names = fs.readdirSync(inbox);
  } catch (e) {
    if (isCode(e, 'ENOENT')) return []; // 폴더가 지워졌다 — 받은 응답이 없다
    throw e;
  }
  const found: { updateId: number; cq: RelayCallback }[] = [];
  // 쓰는 도중의 임시 파일(….json.<pid>.<uuid>.tmp)은 .json 으로 끝나지 않아 걸러진다.
  for (const name of names.filter((n) => n.startsWith(`${id}.`) && n.endsWith('.json'))) {
    const file = path.join(inbox, name);
    const entry = readJson(file) as { body?: unknown; sig?: unknown } | undefined;
    removeQuietly(file);
    if (!entry || typeof entry.body !== 'string' || typeof entry.sig !== 'string') continue;
    const want = Buffer.from(sign(r, entry.body), 'hex');
    const got = Buffer.from(entry.sig, 'hex');
    if (got.length !== want.length || !timingSafeEqual(got, want)) {
      process.stderr.write(`[mimi-seed] telegram approval: dropped an unsigned relay entry for ${id}\n`);
      continue;
    }
    const parsed = JSON.parse(entry.body) as { id?: unknown; updateId?: unknown; cq?: RelayCallback };
    if (parsed.id === id && typeof parsed.updateId === 'number' && parsed.cq) found.push({ updateId: parsed.updateId, cq: parsed.cq });
  }
  return found.sort((a, b) => a.updateId - b.updateId).map((f) => f.cq);
}

// ── getUpdates 위치 ─────────────────────────────────────────────────────────

/**
 * 저장한 위치를 믿는 기간. 텔레그램은 확인하지 않은 업데이트를 24시간만 두고, 일주일 넘게 업데이트가 없으면 다음
 * update_id 를 **무작위로** 고른다 — 오래된 위치가 새 ID 보다 크면 그 아래 응답을 영영 받지 못한다. 위치는 폴러가
 * 처리한 뒤 죽은 경우의 중복을 줄이려는 것뿐이니, 오래된 값은 버리고 처음부터(0) 받는다 (다시 온 응답은 무해하다).
 *
 * 72시간: 24시간에 딱 맞추면, 확인 전에 끝난 마지막 응답을 텔레그램이 조금 더 쥐고 있다가 다시 줄 때 끝남 표시(35분)는
 * 이미 지워져 그 메시지의 "승인됨" 줄이 "만료" 로 덮인다. 무작위로 다시 고르는 일주일보다는 넉넉히 짧다.
 */
export const OFFSET_TRUST_MS = 72 * 60 * 60 * 1000;

export function readOffset(r: Relay, now: number): number {
  const v = readJson(path.join(r.dir, 'offset.json')) as { offset?: unknown; at?: unknown } | undefined;
  if (typeof v?.at !== 'number' || now - v.at >= OFFSET_TRUST_MS) return 0;
  return typeof v.offset === 'number' && Number.isInteger(v.offset) && v.offset >= 0 ? v.offset : 0;
}

/** 위치는 (믿을 수 있는 동안) 앞으로만 간다 — 느린 폴러가 뒤늦게 더 작은 값을 써서 처리한 응답을 다시 받게 하지 않는다. */
export function writeOffset(r: Relay, offset: number, now: number): void {
  writeState(path.join(r.dir, 'offset.json'), { offset: Math.max(offset, readOffset(r, now)), at: now });
}

// ── 폴러 ──────────────────────────────────────────────────────────────────

/** 지금 다른 (살아 있는) 폴러가 묻고 있는가. */
export function otherPollerActive(r: Relay, now: number): boolean {
  const p = readJson(path.join(r.dir, 'poller.json')) as { pid?: unknown; instance?: unknown; at?: unknown } | undefined;
  if (!p || p.instance === r.instance) return false;
  return typeof p.at === 'number' && now - p.at < POLLER_STALE_MS && pidAlive(p.pid);
}

/** 묻기 직전에 부른다 — 이 인스턴스가 폴러라고 알린다. */
export function beatPoller(r: Relay, now: number): void {
  writeState(path.join(r.dir, 'poller.json'), { pid: process.pid, instance: r.instance, at: now });
}

/** 기다림이 끝나면 자리를 내준다 — 다른 프로세스가 오래된 표시를 기다리지 않고 바로 이어받게. */
export function releasePoller(r: Relay): void {
  const file = path.join(r.dir, 'poller.json');
  const p = readJson(file) as { instance?: unknown } | undefined;
  if (p?.instance === r.instance) removeQuietly(file);
}

// ── 청소 ──────────────────────────────────────────────────────────────────

/** 만료된 주인 표시와 아무도 꺼내 가지 않은 우편함을 지운다. */
export function pruneRelay(r: Relay, now: number): void {
  // 잠긴 파일 하나(Windows 백신 등) 때문에 나머지 청소를 멈추지 않는다 — 끝까지 돌고 첫 오류만 알린다.
  let firstError: Error | undefined;
  for (const sub of ['', 'owners', 'inbox'] as const) {
    let names: string[];
    try {
      names = fs.readdirSync(path.join(r.dir, sub));
    } catch (e) {
      if (isCode(e, 'ENOENT')) continue; // 폴더가 지워졌다 — 다음 openRelay 가 다시 만든다
      throw e;
    }
    for (const name of names) {
      const file = path.join(r.dir, sub, name);
      // 맨 위 폴더에서는 offset.json · poller.json 을 쓰다 남은 임시 파일만 본다.
      if (sub === '' && !name.endsWith('.tmp')) continue;
      try {
        if (name.endsWith('.tmp')) {
          // 다른 프로세스가 쓰는 도중일 수 있다 (막 만든 임시 파일은 비어 있어 깨진 파일처럼 읽힌다) — 오래된 것만 지운다.
          if (now - fs.statSync(file).mtimeMs > LEFTOVER_MS) removeQuietly(file);
        } else if (sub === 'owners') {
          // 끝남 표시는 다시 오는 업데이트를 막으려고 조금 더 둔다.
          const o = readJson(file) as { expiresAt?: unknown } | undefined;
          if (!o || typeof o.expiresAt !== 'number' || o.expiresAt + (LEFTOVER_MS - REQUEST_LIFETIME_MS) <= now) removeQuietly(file);
        } else if (now - fs.statSync(file).mtimeMs > LEFTOVER_MS) {
          removeQuietly(file);
        }
      } catch (e) {
        // ENOENT: 그 사이 다른 프로세스가 지웠다. 그 밖의 오류는 기억해 두고 다음 파일로 간다.
        if (!isCode(e, 'ENOENT')) firstError ??= e instanceof Error ? e : new Error(String(e));
      }
    }
  }
  if (firstError) throw firstError;
}
