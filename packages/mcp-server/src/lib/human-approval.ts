import { createHash } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { catalog } from '#core/lang.js';
import { requestTelegramApproval } from './telegram-approval.js';

/**
 * 사람 승인 게이트 — 위험한 호출을 **실행 직전에 사용자에게 직접** 묻는다 (MCP form elicitation).
 *
 * 왜: `confirm: true` 는 모델이 채우는 인자다. 스토어 리뷰·SNS 댓글·Drive 문서처럼 도구가 읽어 온 외부 텍스트에
 * 숨은 지시(프롬프트 인젝션)를 모델이 따르면, 사람이 보지 않은 채 preview → confirm 두 번 호출로 출시·IAM 키
 * 생성·공개 게시가 나간다. elicitation 은 서버가 클라이언트 UI 에 직접 띄우는 대화상자라 모델이 대신 답할 수 없다.
 * 무엇을 묻는지는 레지스트라가 정한다 (확인 플래그가 true 인 호출 + manifest `approval` 도구의 모든 호출).
 *
 * 모드 (`MIMI_SEED_APPROVAL`):
 * - `auto` (기본) — 클라이언트가 form elicitation 을 지원하면 묻고, 지원하지 않으면 예전처럼 실행한다.
 * - `required` — 물을 수 없는 클라이언트에서는 실행을 거부한다. **알 수 없는 값도 이것** — 보안 설정의 오타가
 *   조용히 느슨한 쪽으로 풀리면 안 된다.
 * - `telegram` — 대화상자 대신 승인 전용 텔레그램 봇으로 사람에게 묻는다 (lib/telegram-approval.ts). 사람이 옆에 없는
 *   봇·헤드리스 에이전트용. 클라이언트의 elicitation 지원과 무관하게 이 채널만 쓴다. 설정이 틀리면 거부한다.
 * - `off` — 묻지 않는다. 사람이 없는 자동화(예약 실행·헤드리스)용 — 그 대가로 이 게이트도 없다.
 */

export type ApprovalMode = 'auto' | 'required' | 'off' | 'telegram';

export const APPROVAL_ENV = 'MIMI_SEED_APPROVAL';

/** 사용자가 답할 시간. SDK 기본 60초는 미리보기를 읽고 판단하기엔 짧다. */
export const APPROVAL_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * 사용자가 거절한 **같은 호출**(도구 + 인자)은 이 시간 동안 대화상자 없이 거부한다. 인젝션된 에이전트가 같은 요청을
 * 반복해 사용자가 지쳐 승인하게 만드는 것(approval fatigue)을 막는다. 인자를 바꾼 호출은 다시 묻는다.
 *
 * "거절"은 대화상자를 **본** 사용자의 답이다 — `decline`, 또는 체크하지 않은 채 확인(`accept` + `approve: false`).
 * (Claude Code 의 `decline` 은 사용자가 설정한 Elicitation 훅이 막았을 때도 온다 — 그것도 사용자 쪽 결정이라 거절로 친다.)
 * `cancel` 은 다르다: 사용자가 Esc 로 닫았을 수도 있지만, 클라이언트가 대화상자를 **띄우지 못했을 때도** 이 값이 온다
 * (form elicitation 을 선언해 놓고 화면에 그리지 못하는 클라이언트 — Claude Code 는 대화상자를 못 띄운 모든 경로의
 * 기본 답이 `cancel` 이다). 그래서 같은 호출의 첫 `cancel` 은 쿨다운을 걸지 않고 "대화상자가 안 보였을 수 있다"고
 * 알린다. 쿨다운 창 안에서 같은 호출이 **다시** `cancel` 되면 그때 쿨다운을 건다 — 피로 공격도 호출당 두 번에서 멈춘다.
 * 시간 초과·중단·오류는 거절이 아니라 아예 제외한다.
 */
export const DECLINE_COOLDOWN_MS = 5 * 60 * 1000;

const A = catalog(
  {
    title: (title: string) => `⚠️ 실행 승인 요청 — ${title}`,
    intro: 'AI 에이전트가 되돌리기 어렵거나 외부에 공개되거나 자격증명을 다루는 작업을 실행하려 한다. 아래 인자가 의도한 것과 같을 때만 승인한다.',
    args: '실행 인자 (문자열은 따옴표·이스케이프 그대로 표시):',
    none: '(없음)',
    truncated: '⚠️ 일부 값이 너무 길어 가운데를 생략했다. 생략된 부분을 확인할 수 없다면 거절한다.',
    approveTitle: '이 작업 실행을 승인합니다',
    approveDescription: '체크하고 확인을 눌러야 실행된다. 거절·취소·체크 해제면 아무것도 바뀌지 않는다.',
    declined: (name: string) =>
      `⛔ 사용자가 \`${name}\` 실행을 승인하지 않아 아무것도 바꾸지 않았다. 자동으로 다시 시도하지 말고, 사용자에게 어떻게 할지 물을 것.`,
    notShown: (name: string, env: string) =>
      `⛔ \`${name}\` 승인 대화상자가 답 없이 닫혀 아무것도 바꾸지 않았다. ` +
      `사용자가 대화상자를 보지 못했을 수 있다 — 승인 대화상자를 지원한다고 선언하고도 화면에 띄우지 못하는 MCP 클라이언트가 있다. ` +
      `자동으로 다시 시도하지 말고, 사용자에게 승인 대화상자를 봤는지 물을 것. 봤는데 닫았다면 그대로 멈춘다. ` +
      `못 봤다면 다시 호출해도 같은 결과다 — 대화상자를 띄우는 클라이언트(예: 터미널의 Claude Code)에서 실행하거나, ` +
      `사용자가 직접 이 MCP 서버의 ${env} 설정을 정해야 한다. 에이전트가 이 설정을 바꾸지 말 것.`,
    closedAgain: (name: string, minutes: number) =>
      `⛔ \`${name}\` 승인 대화상자가 또 답 없이 닫혀 아무것도 바꾸지 않았다. 같은 요청은 ${minutes}분 동안 다시 묻지 않는다. ` +
      `다시 시도하지 말고 사용자에게 물을 것 — 대화상자를 본 적이 없다고 하면 이 클라이언트가 띄우지 못하는 것이다.`,
    failed: (name: string, reason: string) =>
      `⛔ \`${name}\` 실행 승인을 받지 못해 아무것도 바꾸지 않았다 (${reason}). 자동으로 다시 시도하지 말 것.`,
    cooldown: (name: string, minutes: number) =>
      `⛔ 같은 \`${name}\` 요청을 사용자가 방금 승인하지 않아(거절했거나 대화상자가 두 번 답 없이 닫혔다) 다시 묻지 않고 거부했다 (${minutes}분 후 다시 물을 수 있다). ` +
      `다시 시도하지 말고 사용자에게 물을 것. 대화상자를 본 적이 없다고 하면 이 클라이언트가 띄우지 못하는 것이다.`,
    busy: (name: string) =>
      `⛔ 다른 승인 요청이 이미 사용자 앞에 열려 있어 \`${name}\` 은(는) 실행하지 않았다. 앞의 요청이 끝난 뒤 사용자에게 물을 것.`,
    unsupported: (name: string, env: string) =>
      `⛔ \`${name}\` 은(는) 사용자 직접 승인이 필요한데, 이 MCP 클라이언트는 승인 대화상자(elicitation)를 지원하지 않는다 (${env}=required). ` +
      `아무것도 바꾸지 않았다. 지원하는 클라이언트에서 실행하거나, 사용자가 ${env} 설정을 바꿔야 한다.`,
    badMode: (env: string, value: string) =>
      `[mimi-seed] ${env}="${value}" 은(는) 알 수 없는 값이라 가장 엄격한 required 로 동작한다 (auto · required · telegram · off).`,
    telegram: (problem: string | undefined) =>
      problem
        ? `telegram — 승인 채널 설정이 올바르지 않아 확정 작업을 거부한다 (${problem})`
        : 'telegram — 확정 작업마다 텔레그램으로 사용자 승인을 받는다 (답을 기다리는 동안 ⏳ 가 오면 같은 호출을 그대로 다시 한다)',
    status: (mode: ApprovalMode, can: boolean) =>
      mode === 'off'
        ? 'off — 확정 작업도 묻지 않는다 (무인 실행 설정)'
        : can
          ? `${mode} — 확정 작업마다 이 클라이언트에 승인 대화상자를 요청한다 (대화상자가 안 보이고 ⛔ 만 오면 이 클라이언트가 띄우지 못하는 것 — ${APPROVAL_ENV} 참고)`
          : mode === 'required'
            ? 'required — 이 클라이언트는 승인 대화상자를 지원하지 않아 확정 작업을 거부한다'
            : 'auto — 이 클라이언트는 승인 대화상자를 지원하지 않아 에이전트의 confirm 만으로 실행한다 (사람 확인 없음)',
  },
  {
    title: (title: string) => `⚠️ Approval needed — ${title}`,
    intro: 'An AI agent is about to run an action that is hard to undo, publishes externally, or handles credentials. Approve only if the arguments below are what you intended.',
    args: 'Arguments (strings shown quoted and escaped):',
    none: '(none)',
    truncated: '⚠️ Some values were too long and their middle is omitted. Decline if you cannot check the omitted part.',
    approveTitle: 'I approve running this action',
    approveDescription: 'It runs only if this is checked and you confirm. Declining, cancelling, or leaving it unchecked changes nothing.',
    declined: (name: string) =>
      `⛔ The user did not approve \`${name}\`, so nothing was changed. Do not retry automatically — ask the user how to proceed.`,
    notShown: (name: string, env: string) =>
      `⛔ The approval dialog for \`${name}\` closed without an answer, so nothing was changed. ` +
      `The user may never have seen it — some MCP clients declare approval-dialog support but cannot display it. ` +
      `Do not retry automatically; ask the user whether they saw an approval dialog. If they saw it and closed it, stop there. ` +
      `If they did not, calling again gives the same result — run it from a client that shows the dialog (e.g. Claude Code in a terminal), ` +
      `or the user must decide the ${env} setting for this MCP server themselves. Do not change that setting yourself.`,
    closedAgain: (name: string, minutes: number) =>
      `⛔ The approval dialog for \`${name}\` closed without an answer again, so nothing was changed. This same request will not be asked again for ${minutes} min. ` +
      `Do not retry — ask the user. If they never saw a dialog, this client cannot display it.`,
    failed: (name: string, reason: string) =>
      `⛔ Could not get approval for \`${name}\`, so nothing was changed (${reason}). Do not retry automatically.`,
    cooldown: (name: string, minutes: number) =>
      `⛔ The user just did not approve this same \`${name}\` request (they declined, or the dialog closed without an answer twice), so it was refused without asking again (it can be asked again in ${minutes} min). ` +
      `Do not retry — ask the user. If they never saw a dialog, this client cannot display it.`,
    busy: (name: string) =>
      `⛔ Another approval request is already open in front of the user, so \`${name}\` did not run. Ask the user after that one is answered.`,
    unsupported: (name: string, env: string) =>
      `⛔ \`${name}\` needs the user's direct approval, but this MCP client does not support approval dialogs (elicitation) (${env}=required). ` +
      `Nothing was changed. Run it from a client that supports them, or the user must change ${env}.`,
    badMode: (env: string, value: string) =>
      `[mimi-seed] Unknown ${env}="${value}"; using the strictest mode, required (auto · required · telegram · off).`,
    telegram: (problem: string | undefined) =>
      problem
        ? `telegram — the approval channel is misconfigured, so confirmed actions are refused (${problem})`
        : 'telegram — every confirmed action asks the user on Telegram (while waiting, ⏳ comes back; repeat the same call unchanged)',
    status: (mode: ApprovalMode, can: boolean) =>
      mode === 'off'
        ? 'off — confirmed actions are not asked about (unattended setting)'
        : can
          ? `${mode} — every confirmed action requests an approval dialog from this client (if only ⛔ comes back with no dialog, this client cannot display it — see ${APPROVAL_ENV})`
          : mode === 'required'
            ? 'required — this client has no approval dialog, so confirmed actions are refused'
            : 'auto — this client has no approval dialog, so the agent’s confirm alone runs them (no human check)',
  },
);

let warnedValue: string | undefined;

export function approvalMode(env: NodeJS.ProcessEnv = process.env): ApprovalMode {
  const raw = env[APPROVAL_ENV]?.trim().toLowerCase();
  if (!raw) return 'auto';
  if (raw === 'auto' || raw === 'required' || raw === 'off' || raw === 'telegram') return raw;
  if (warnedValue !== raw) {
    warnedValue = raw;
    // stdout 은 MCP 프로토콜 전용 — 진단은 stderr.
    process.stderr.write(`${A().badMode(APPROVAL_ENV, raw)}\n`);
  }
  return 'required';
}

/** `mimi_seed_status` 한 줄 — 팀이 게이트가 실제로 살아 있는지 확인할 수 있게. */
export function describeApproval(status: { mode: ApprovalMode; clientCanElicit: boolean; telegramProblem?: string }): string {
  if (status.mode === 'telegram') return A().telegram(status.telegramProblem);
  return A().status(status.mode, status.clientCanElicit);
}

/** 클라이언트가 form elicitation 을 선언했는가. SDK 가 빈 `elicitation: {}` 를 `{ form: {} }` 로 정규화한다. */
export function clientCanElicit(server: McpServer): boolean {
  return Boolean(server.server.getClientCapabilities()?.elicitation?.form);
}

const refuse = (text: string): CallToolResult => ({ isError: true, content: [{ type: 'text', text }] });

/** 서버(프로세스)마다의 상태 — stdio 서버 하나는 클라이언트 하나를 섬긴다. 테스트가 서버마다 새로 만든다. */
interface GateState {
  pending: boolean;
  refusedUntil: Map<string, number>;
  /** 같은 호출이 답 없이 닫힌(cancel) 마지막 시각 — 두 번째 cancel 에 쿨다운을 건다. */
  cancelledAt: Map<string, number>;
}
const states = new WeakMap<McpServer, GateState>();
const stateOf = (server: McpServer): GateState => {
  let s = states.get(server);
  if (!s) states.set(server, (s = { pending: false, refusedUntil: new Map(), cancelledAt: new Map() }));
  return s;
};

/**
 * 클라이언트가 보낸 문자열을 로그·결과 한 줄에 넣을 수 있게 — 제어 문자(Cc), 서식 문자(Cf: 방향 제어 · 폭 없는 문자),
 * 줄·문단 구분자(Zl · Zp)는 공백으로 바꾸고 — 단어가 붙지 않게 —, 짝 없는 서로게이트(Cs)와 보이지 않는 문자
 * (서식 Cf · 기본 무시 문자: 방향 제어 · 폭 없는 문자 · 한글 채움 문자 · 변이 선택자)는 지운다 — 공백으로 바꾸면
 * ❤️ 같은 이모지 시퀀스가 "❤ " 로 갈라진다. 코드 포인트 단위로 200개에서 자른다 (서로게이트 쌍을 가르지 않게).
 * 아주 긴 입력도 앞부분만 본다 — 401 UTF-16 단위면 온전한 코드 포인트가 늘 200개 이상이다.
 */
const BREAK_CHAR = /[\p{Cc}\p{Zl}\p{Zp}]/u;
const HIDDEN_CHAR = /[\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/u;
export const ONE_LINE_MAX = 200;
export const oneLine = (text: string) =>
  Array.from(text.slice(0, ONE_LINE_MAX * 2 + 1))
    .slice(0, ONE_LINE_MAX)
    .map((ch) => (BREAK_CHAR.test(ch) ? ' ' : HIDDEN_CHAR.test(ch) ? '' : ch))
    .join('');

/** 지난 기록을 버린다 — 인자를 바꿔 가며 부르는 호출이 프로세스 수명 내내 맵을 키우지 않게. */
function prune(state: GateState, t: number) {
  for (const [k, until] of state.refusedUntil) if (until <= t) state.refusedUntil.delete(k);
  for (const [k, at] of state.cancelledAt) if (t - at >= DECLINE_COOLDOWN_MS) state.cancelledAt.delete(k);
}

/** 클라이언트 답의 분류 — 사용자가 본 거절(`declined`) 과 대화상자가 안 보였을 수도 있는 닫힘(`closed`) 을 가른다. */
type Answer = 'approved' | 'declined' | 'closed';

function classify(result: { action: string; content?: Record<string, unknown> }): Answer {
  // accept 만으로는 부족하다 — 체크박스까지 true 여야 한다 (엔터 한 번에 실행되지 않게).
  if (result.action === 'accept' && result.content?.approve === true) return 'approved';
  // 거절 버튼, 또는 폼을 보고 체크하지 않은 채 제출 — 사용자가 대화상자를 본 답이다.
  if (result.action === 'decline') return 'declined';
  if (result.action === 'accept' && result.content?.approve === false) return 'declined';
  // cancel, 또는 내용 없는 accept — 클라이언트가 폼을 그리지 못했을 때도 이렇게 온다.
  return 'closed';
}

/** stderr 진단 한 줄 — 어떤 클라이언트가 무엇을 돌려주는지 남긴다. 인자 값은 절대 쓰지 않는다 (stdout 은 프로토콜 전용). */
function logAnswer(name: string, result: { action: string; content?: Record<string, unknown> }, elapsedMs: number, answer: Answer) {
  // decline/cancel 의 content 는 스키마 검증을 받지 않는다 — 클라이언트 문자열을 그대로 쓰면 로그 줄을 위조할 수 있다.
  const v = result.content?.approve;
  const approve = typeof v === 'boolean' ? String(v) : v === undefined ? 'absent' : `(${typeof v})`;
  process.stderr.write(
    `[mimi-seed] approval ${name}: client answered action=${result.action} approve=${approve} after ${elapsedMs}ms → ${answer}\n`,
  );
}

/** 승인이 묶이는 호출의 정체 — 도구 이름 + 인자 전체. 인자가 하나라도 바뀌면 다른 호출이다. */
export const callKey = (name: string, args: Record<string, unknown>) =>
  createHash('sha256').update(name).update('\0').update(JSON.stringify(args)).digest('hex');

export interface ApprovalCall {
  name: string;
  title: string;
  /** 실행 인자 원본 — 쿨다운 키에만 쓴다 (화면에는 argLines). */
  args: Record<string, unknown>;
  /** 비밀을 가리고 이스케이프한 인자 줄 (tool-registrar 의 approvalArgLines). */
  argLines: string[];
  /** 어떤 값의 가운데를 생략했는가. */
  truncated: boolean;
}

/** 승인되면 `null`, 아니면 실행 대신 돌려줄 결과. */
export async function requestHumanApproval(
  server: McpServer,
  call: ApprovalCall,
  options: { signal?: AbortSignal; mode?: ApprovalMode; now?: () => number; env?: NodeJS.ProcessEnv } = {},
): Promise<CallToolResult | null> {
  const mode = options.mode ?? approvalMode(options.env);
  if (mode === 'off') return null;
  if (mode === 'telegram') return requestTelegramApproval(server, call, { signal: options.signal, now: options.now, env: options.env });
  if (!clientCanElicit(server)) {
    return mode === 'required' ? refuse(A().unsupported(call.name, APPROVAL_ENV)) : null;
  }

  const m = A();
  const now = options.now ?? Date.now;
  const state = stateOf(server);
  const key = callKey(call.name, call.args);
  prune(state, now());
  const until = state.refusedUntil.get(key);
  if (until !== undefined && until > now()) {
    return refuse(m.cooldown(call.name, Math.ceil((until - now()) / 60_000)));
  }
  // 대화상자는 한 번에 하나 — 동시에 여러 개를 띄워 하나쯤 승인되길 노리는 호출을 막는다.
  if (state.pending) return refuse(m.busy(call.name));

  const message = [
    m.title(call.title),
    '',
    m.intro,
    ...(call.truncated ? ['', m.truncated] : []),
    '',
    m.args,
    ...(call.argLines.length ? call.argLines : [`  ${m.none}`]),
  ].join('\n');

  state.pending = true;
  const askedAt = now();
  try {
    const result = await server.server.elicitInput(
      {
        mode: 'form',
        message,
        requestedSchema: {
          type: 'object',
          properties: { approve: { type: 'boolean', title: m.approveTitle, description: m.approveDescription } },
          required: ['approve'],
        },
      },
      { timeout: APPROVAL_TIMEOUT_MS, signal: options.signal },
    );
    // 턴이 중단(Esc)되면 클라이언트가 취소 통지보다 먼저 cancel 로 답할 수 있다 — 중단은 답이 아니므로 아무것도 기록하지 않는다.
    if (options.signal?.aborted) {
      process.stderr.write(`[mimi-seed] approval ${call.name}: call aborted after ${now() - askedAt}ms (client answered action=${result.action})\n`);
      return refuse(m.failed(call.name, 'aborted'));
    }
    const answer = classify(result);
    logAnswer(call.name, result, now() - askedAt, answer);
    if (answer === 'approved') {
      state.refusedUntil.delete(key);
      state.cancelledAt.delete(key);
      return null;
    }
    if (answer === 'declined') {
      state.cancelledAt.delete(key);
      state.refusedUntil.set(key, now() + DECLINE_COOLDOWN_MS);
      return refuse(m.declined(call.name));
    }
    // closed — 첫 번째는 쿨다운 없이 "안 보였을 수 있다"고 알린다. 창 안의 두 번째는 거절처럼 쿨다운.
    const prev = state.cancelledAt.get(key);
    if (prev !== undefined && now() - prev < DECLINE_COOLDOWN_MS) {
      state.cancelledAt.delete(key);
      state.refusedUntil.set(key, now() + DECLINE_COOLDOWN_MS);
      return refuse(m.closedAgain(call.name, Math.ceil(DECLINE_COOLDOWN_MS / 60_000)));
    }
    state.cancelledAt.set(key, now());
    return refuse(m.notShown(call.name, APPROVAL_ENV));
  } catch (e) {
    // 지원을 선언한 클라이언트에서의 실패(타임아웃·중단·응답 오류)는 모드와 무관하게 거부한다 — 실패를 승인으로 치지 않는다.
    // 다만 쿨다운은 걸지 않는다: 사용자가 거절한 게 아니다. 클라이언트의 tools/call 타임아웃(SDK 기본 60초)이나
    // 사용자가 턴을 중단(Esc)한 경우를 거절로 기록하면, "응, 실행해" 라고 한 뒤의 같은 호출이 5분간 막혔다.
    // 오류 메시지는 클라이언트가 보낸 JSON-RPC 오류 문자열일 수 있다 — 제어 문자를 지우고 길이를 자른다 (줄 위조 방지).
    const reason = oneLine(e instanceof Error ? e.message : String(e));
    process.stderr.write(`[mimi-seed] approval ${call.name}: no answer after ${now() - askedAt}ms (${reason})\n`);
    return refuse(m.failed(call.name, reason));
  } finally {
    state.pending = false;
  }
}
