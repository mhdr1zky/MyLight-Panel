import { telegramBootStore } from '../store/telegramBootStore';
import {
  setMyCommands,
  TelegramApiError,
  telegramApiRequest,
  type TelegramUpdateItem,
} from './api';
import {
  getTelegramAuditSummary,
  handleTelegramUpdate,
  TELEGRAM_BOT_COMMANDS,
} from './handlers';

const rawPollTimeout = Number(process.env.TELEGRAM_POLL_TIMEOUT_SEC);
const POLL_TIMEOUT_SEC =
  Number.isFinite(rawPollTimeout) && rawPollTimeout > 0
    ? Math.max(10, Math.min(50, Math.floor(rawPollTimeout)))
    : 30;

const BACKOFF_STEPS_MS = [5_000, 15_000, 30_000, 60_000];

let running = false;
let pausedForLogin = false;
let abortController: AbortController | null = null;
let pollLoopPromise: Promise<void> | null = null;
let activeTokenFingerprint = '';
let commandsRegisteredForToken = '';
let offset = 0;
let startedAtSec = 0;
let lastError: string | null = null;
let backoffIndex = 0;

function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function shouldRunBot(): { ok: boolean; token?: string } {
  if (process.env.DISABLE_TELEGRAM_CONTROL === '1') {
    return { ok: false };
  }
  if (pausedForLogin) {
    return { ok: false };
  }
  const cfg = telegramBootStore.getRaw();
  if (!cfg.enabled || !cfg.controlEnabled || !telegramBootStore.isConnected(cfg)) {
    return { ok: false };
  }
  const token = telegramBootStore.getBotToken(cfg);
  if (!token) {
    return { ok: false };
  }
  return { ok: true, token };
}

async function runPollLoop(controller: AbortController): Promise<void> {
  const signal = controller.signal;
  startedAtSec = Math.floor(Date.now() / 1000);
  offset = 0;
  let initialDrainDone = false;

  console.log('[MyLight Telegram] Bot kontrol 2-arah aktif (long-polling).');

  try {
    while (running && !signal.aborted) {
      const check = shouldRunBot();
      if (!check.ok || !check.token) {
        break;
      }
      const token = check.token;
      const fp = token.slice(0, 12);
      if (activeTokenFingerprint !== fp) {
        activeTokenFingerprint = fp;
        initialDrainDone = false;
        offset = 0;
      }

      try {
        if (commandsRegisteredForToken !== token) {
          await setMyCommands(token, TELEGRAM_BOT_COMMANDS);
          commandsRegisteredForToken = token;
        }

        if (!initialDrainDone) {
          const drain = await telegramApiRequest<TelegramUpdateItem[]>(
            token,
            'getUpdates',
            { offset: -1, limit: 1, timeout: 0 },
            { timeoutMs: 10_000, signal }
          );
          if (Array.isArray(drain) && drain.length > 0) {
            offset = drain[drain.length - 1].update_id + 1;
          }
          startedAtSec = Math.floor(Date.now() / 1000);
          initialDrainDone = true;
          backoffIndex = 0;
          lastError = null;
        }

        const updates = await telegramApiRequest<TelegramUpdateItem[]>(
          token,
          'getUpdates',
          {
            offset,
            limit: 20,
            timeout: POLL_TIMEOUT_SEC,
            allowed_updates: ['message', 'callback_query'],
          },
          { timeoutMs: (POLL_TIMEOUT_SEC + 15) * 1000, signal }
        );

        backoffIndex = 0;
        lastError = null;

        if (Array.isArray(updates) && updates.length > 0) {
          for (const upd of updates) {
            offset = Math.max(offset, upd.update_id + 1);
            await handleTelegramUpdate(token, upd, startedAtSec);
          }
        }
      } catch (err) {
        if (signal.aborted || !running) {
          break;
        }
        const msg = err instanceof Error ? err.message : String(err);
        lastError = msg.slice(0, 260);

        if (err instanceof TelegramApiError && err.retryAfterSec) {
          await sleepWithSignal(err.retryAfterSec * 1000, signal);
          continue;
        }

        if (err instanceof TelegramApiError && (err.isUnauthorized || err.isConflict)) {
          console.warn(`[MyLight Telegram] Polling warning: ${lastError}`);
          await sleepWithSignal(60_000, signal);
          continue;
        }

        const delayMs = BACKOFF_STEPS_MS[Math.min(backoffIndex, BACKOFF_STEPS_MS.length - 1)];
        backoffIndex = Math.min(backoffIndex + 1, BACKOFF_STEPS_MS.length - 1);
        await sleepWithSignal(delayMs, signal);
      }
    }
  } finally {
    if (abortController === controller) {
      running = false;
      abortController = null;
      pollLoopPromise = null;
      console.log('[MyLight Telegram] Bot kontrol 2-arah berhenti.');
    }
  }
}

export function startTelegramBotController(): void {
  const check = shouldRunBot();
  if (!check.ok) {
    void stopTelegramBotController();
    return;
  }
  if (running) return;
  running = true;
  const controller = new AbortController();
  abortController = controller;
  pollLoopPromise = runPollLoop(controller);
}

export async function stopTelegramBotController(): Promise<void> {
  running = false;
  const prevController = abortController;
  const prevPromise = pollLoopPromise;
  if (prevController) {
    prevController.abort(new Error('Telegram bot stopped'));
  }
  if (prevPromise) {
    await Promise.race([
      prevPromise.catch(() => undefined),
      new Promise<void>((r) => {
        const t = setTimeout(r, 3_000);
        t.unref?.();
      }),
    ]);
  }
  abortController = null;
  pollLoopPromise = null;
}

export function syncTelegramBotController(): void {
  const check = shouldRunBot();
  if (check.ok) {
    startTelegramBotController();
  } else {
    void stopTelegramBotController();
  }
}

export async function pauseTelegramBotForLogin(): Promise<void> {
  pausedForLogin = true;
  await stopTelegramBotController();
}

export function resumeTelegramBotAfterLogin(): void {
  pausedForLogin = false;
  syncTelegramBotController();
}

export function getTelegramBotRuntimeStatus(): {
  running: boolean;
  pausedForLogin: boolean;
  lastCommandAt: string | null;
  lastError: string | null;
  recentAuditCount: number;
} {
  const audit = getTelegramAuditSummary();
  return {
    running,
    pausedForLogin,
    lastCommandAt: audit.lastCommandAt,
    lastError,
    recentAuditCount: audit.recentAuditCount,
  };
}
