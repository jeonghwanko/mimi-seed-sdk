import { fetchWithTimeout } from './http.js';
import { oneLine } from './approval-call.js';
import type { TelegramConfig } from './telegram-config.js';
import { telegramText } from './telegram-messages.js';
import type { RelayCallback } from './telegram-relay.js';

const API_TIMEOUT_MS = 15_000;

export class TelegramError extends Error {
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

export interface TgUpdate { update_id: number; callback_query?: RelayCallback }

export function getUpdates(cfg: TelegramConfig, offset: number, timeoutSeconds: number): Promise<TgUpdate[]> {
  return telegram<TgUpdate[]>(
    cfg,
    'getUpdates',
    { offset, timeout: timeoutSeconds, allowed_updates: ['callback_query'] },
    timeoutSeconds * 1000 + API_TIMEOUT_MS,
  );
}

export async function sendApprovalMessage(config: TelegramConfig, id: string, text: string): Promise<number> {
  const m = telegramText();
  const sent = await telegram<{ message_id: number }>(config, 'sendMessage', {
    chat_id: config.chatId,
    // parse_mode 없이 평문으로 보낸다 — 인자 값이 서식·링크로 해석되지 않게.
    text,
    link_preview_options: { is_disabled: true },
    reply_markup: {
      inline_keyboard: [[
        { text: m.approveButton, callback_data: `a:${id}` },
        { text: m.declineButton, callback_data: `d:${id}` },
      ]],
    },
  });
  return sent.message_id;
}

/** 메시지 끝에 결과 한 줄을 붙이고 버튼을 없앤다. 원문을 모르면 버튼만 없앤다. */
export async function closeMessage(cfg: TelegramConfig, messageId: number, text: string | undefined, line: string) {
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

export async function answerCallback(cfg: TelegramConfig, id: string, text: string) {
  try {
    await telegram(cfg, 'answerCallbackQuery', { callback_query_id: id, text });
  } catch (e) {
    process.stderr.write(`[mimi-seed] telegram approval: could not answer button (${e instanceof Error ? e.message : String(e)})\n`);
  }
}
