import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { catalog } from '#core/lang.js';
import { oneLine, type ApprovalCall } from './approval-call.js';

/** 텔레그램 메시지 상한은 4096자 — 결과 줄을 덧붙일 여유를 남긴다. */
const MESSAGE_MAX = 3600;

export const telegramText = catalog(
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
      `이 PC 밖의 무언가가 같은 승인 봇(${env})의 업데이트를 받고 있다 — 다른 컴퓨터의 mimi-seed, 예전 버전, 또는 그 봇에 걸린 웹훅. 그 봇은 이 PC 에서만 쓸 것`,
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
      `something outside this PC is receiving updates for the same approval bot (${env}) — mimi-seed on another computer, an older version, or a webhook on that bot. Use that bot on this PC only`,
    aborted: 'call aborted',
  },
);

export function buildMessage(server: McpServer, call: ApprovalCall, id: string, ttlMs: number): string {
  const m = telegramText();
  const client = server.server.getClientVersion()?.name;
  const head = [
    m.title(call.title),
    ...(client ? [m.from(oneLine(client).slice(0, 80))] : []),
    '',
    m.intro,
  ];
  const footer = ['', m.footer(id.slice(0, 6), Math.round(ttlMs / 60_000))];
  let args = call.argLines.length ? call.argLines.join('\n') : `  ${m.none}`;
  let truncated = call.truncated;
  const budget = MESSAGE_MAX - [...head, m.truncated, m.args, ...footer].join('\n').length - 8;
  if (args.length > budget) {
    args = `${args.slice(0, Math.max(0, budget - 2))} …`;
    truncated = true;
  }
  return [...head, ...(truncated ? ['', m.truncated] : []), '', m.args, args, ...footer].join('\n');
}
