export interface TelegramMeResponse {
  id: number;
  username?: string;
  first_name?: string;
}

export interface TelegramInlineKeyboardButton {
  text: string;
  callback_data?: string;
  url?: string;
}

export interface TelegramInlineKeyboardMarkup {
  inline_keyboard: TelegramInlineKeyboardButton[][];
}

export interface TelegramMessage {
  message_id?: number;
  date?: number;
  text?: string;
  chat: {
    id: number;
    type?: string;
    title?: string;
    username?: string;
  };
  from?: {
    id?: number;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
}

export interface TelegramCallbackQuery {
  id: string;
  from?: {
    id?: number;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
  message?: TelegramMessage;
  data?: string;
}

export interface TelegramUpdateItem {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallbackQuery;
}

export interface TelegramBotCommand {
  command: string;
  description: string;
}

export class TelegramApiError extends Error {
  status?: number;
  errorCode?: number;
  isConflict: boolean;
  isUnauthorized: boolean;
  retryAfterSec?: number;

  constructor(
    message: string,
    meta?: {
      status?: number;
      errorCode?: number;
      isConflict?: boolean;
      isUnauthorized?: boolean;
      retryAfterSec?: number;
    }
  ) {
    super(message);
    this.name = 'TelegramApiError';
    this.status = meta?.status;
    this.errorCode = meta?.errorCode;
    this.isConflict = Boolean(meta?.isConflict);
    this.isUnauthorized = Boolean(meta?.isUnauthorized);
    this.retryAfterSec = meta?.retryAfterSec;
  }
}

export function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function truncateText(text: string, maxChars = 3400): string {
  const str = String(text ?? '');
  if (str.length <= maxChars) return str;
  const keep = Math.max(0, maxChars - 32);
  return `${str.slice(0, keep)}\n... (dipotong, total ${str.length} karakter)`;
}

function createCombinedSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timeoutId: NodeJS.Timeout | null = null;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error('Aborted'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason ?? new Error('Aborted'));
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  if (timeoutMs > 0) {
    timeoutId = setTimeout(() => {
      controller.abort(new Error(`Request timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    timeoutId.unref?.();
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

export async function telegramApiRequest<T>(
  token: string,
  method: string,
  body?: Record<string, unknown>,
  optionsOrTimeout?: number | { timeoutMs?: number; signal?: AbortSignal }
): Promise<T> {
  const timeoutMs =
    typeof optionsOrTimeout === 'number'
      ? optionsOrTimeout
      : optionsOrTimeout?.timeoutMs ?? 10_000;
  const externalSignal =
    typeof optionsOrTimeout === 'object' ? optionsOrTimeout?.signal : undefined;

  const url = `https://api.telegram.org/bot${token}/${method}`;
  const { signal, cleanup } = createCombinedSignal(timeoutMs, externalSignal);

  let resp: Response;
  try {
    resp = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (externalSignal?.aborted) {
      throw err instanceof Error ? err : new Error('Request aborted');
    }
    throw new TelegramApiError(
      `Tidak dapat terhubung ke server Telegram: ${
        err instanceof Error ? err.message : 'jaringan error'
      }`
    );
  } finally {
    cleanup();
  }

  const json = (await resp.json().catch(() => ({}))) as {
    ok?: boolean;
    result?: T;
    description?: string;
    error_code?: number;
    parameters?: { retry_after?: number };
  };

  const desc = json.description || '';
  const isConflict = resp.status === 409 || json.error_code === 409 || /webhook/i.test(desc);
  if (isConflict) {
    throw new TelegramApiError(
      'Bot sedang menggunakan webhook aktif atau dipoll instance lain (409 Conflict).',
      { status: resp.status, errorCode: json.error_code, isConflict: true }
    );
  }

  if (!resp.ok || !json.ok) {
    const isUnauthorized = resp.status === 401 || json.error_code === 401;
    const retryAfterSec =
      resp.status === 429 && Number.isFinite(json.parameters?.retry_after)
        ? Number(json.parameters?.retry_after)
        : undefined;
    const msg = isUnauthorized
      ? 'Bot Token Telegram tidak valid. Periksa kembali token dari @BotFather.'
      : desc || `Telegram API error (HTTP ${resp.status})`;
    throw new TelegramApiError(msg, {
      status: resp.status,
      errorCode: json.error_code,
      isUnauthorized,
      retryAfterSec,
    });
  }

  return json.result as T;
}

export async function sendHtmlMessage(
  token: string,
  chatId: string | number,
  html: string,
  replyMarkup?: TelegramInlineKeyboardMarkup,
  signal?: AbortSignal
): Promise<TelegramMessage> {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text: truncateText(html, 3950),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }
  return telegramApiRequest<TelegramMessage>(token, 'sendMessage', payload, {
    timeoutMs: 12_000,
    signal,
  });
}

export async function editHtmlMessage(
  token: string,
  chatId: string | number,
  messageId: number,
  html: string,
  replyMarkup?: TelegramInlineKeyboardMarkup,
  signal?: AbortSignal
): Promise<TelegramMessage | null> {
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    message_id: messageId,
    text: truncateText(html, 3950),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (replyMarkup) {
    payload.reply_markup = replyMarkup;
  }
  try {
    return await telegramApiRequest<TelegramMessage>(token, 'editMessageText', payload, {
      timeoutMs: 12_000,
      signal,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/message is not modified/i.test(msg)) {
      return null;
    }
    throw err;
  }
}

export async function answerCallbackQuery(
  token: string,
  callbackQueryId: string,
  text?: string,
  showAlert = false
): Promise<void> {
  const payload: Record<string, unknown> = {
    callback_query_id: callbackQueryId,
  };
  if (text) payload.text = text.slice(0, 190);
  if (showAlert) payload.show_alert = true;
  try {
    await telegramApiRequest(token, 'answerCallbackQuery', payload, { timeoutMs: 8_000 });
  } catch {
    // ignore expired callback query errors
  }
}

export async function setMyCommands(
  token: string,
  commands: TelegramBotCommand[]
): Promise<void> {
  await telegramApiRequest(token, 'setMyCommands', { commands }, { timeoutMs: 10_000 });
}
