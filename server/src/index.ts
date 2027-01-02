import { startWatchdog } from './alerts/watchdog';
import { startBackupScheduler } from './backups/runner';
import { startDeployPoller } from './deploy/poller';
import {
  startTelegramBootNotifier,
  stopTelegramBootNotifier,
} from './notifications/telegramBootNotifier';
import { sshPool } from './ssh/sshPool';
import { deviceStore } from './store/deviceStore';
import { telegramBootStore } from './store/telegramBootStore';
import {
  startTelegramBotController,
  stopTelegramBotController,
} from './telegram/botController';
import { startUpdateChecker } from './updater';
import { getLocalServerInfo, registerLocalDevice } from './utils/localServer';
import {
  getPanelRunMode,
  startWebServer,
  stopWebServer,
} from './webServerController';

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[MyLight Panel] Received ${signal}, shutting down cleanly...`);
  try {
    await stopTelegramBotController();
    stopTelegramBootNotifier();
    await stopWebServer();
  } catch (err) {
    console.warn(
      `[MyLight Panel] Shutdown warning: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  process.exit(0);
}

async function bootstrap(): Promise<void> {
  const panelMode = getPanelRunMode();

  if (panelMode === 'hybrid') {
    await startWebServer();
  } else {
    console.log(
      '[MyLight Panel] Mode: TELEGRAM-ONLY (Web UI tidak dimuat — hemat RAM & 0 port HTTP terbuka).'
    );
  }

  if (process.env.DISABLE_DEPLOY_POLLER !== '1') {
    startDeployPoller();
  } else {
    console.log('[MyLight Panel] Deploy poller disabled via env.');
  }
  if (process.env.DISABLE_BACKUP_SCHEDULER !== '1') {
    startBackupScheduler();
  } else {
    console.log('[MyLight Panel] Backup scheduler disabled via env.');
  }
  if (process.env.DISABLE_WATCHDOG !== '1') {
    startWatchdog();
  } else {
    console.log('[MyLight Panel] Alert watchdog disabled via env.');
  }
  if (process.env.DISABLE_UPDATE_CHECK !== '1') {
    startUpdateChecker();
  }
  if (process.env.DISABLE_TELEGRAM_BOOT_NOTIFY !== '1') {
    startTelegramBootNotifier();
  } else {
    console.log('[MyLight Panel] Telegram boot notifier disabled via env.');
  }
  if (process.env.DISABLE_TELEGRAM_CONTROL !== '1') {
    startTelegramBotController();
    if (panelMode === 'telegram') {
      const tgCfg = telegramBootStore.getRaw();
      if (!telegramBootStore.isConnected(tgCfg)) {
        console.warn(
          '[MyLight Panel] WARNING: Mode TELEGRAM-ONLY aktif tetapi bot belum terhubung. Jalankan: sudo mylight telegram pair'
        );
      } else if (!tgCfg.enabled || !tgCfg.controlEnabled) {
        console.warn(
          '[MyLight Panel] WARNING: Mode TELEGRAM-ONLY aktif tetapi kontrol bot 2-arah nonaktif. Jalankan: sudo mylight telegram on'
        );
      }
    }
  } else {
    console.log('[MyLight Panel] Telegram bot control disabled via env.');
  }
  if (process.env.DISABLE_AUTO_LOCAL_DEVICE !== '1') {
    const statusFn = (id: string) => sshPool.getStatus(id);
    if (deviceStore.listPublic(statusFn).length === 0) {
      const localInfo = getLocalServerInfo(statusFn);
      if (localInfo.canAutoRegister) {
        registerLocalDevice(statusFn)
          .then(({ device, created }) => {
            if (created) {
              console.log(
                `[MyLight Panel] Local server auto-registered: ${device.name} (${device.host}:${device.port})`
              );
            }
          })
          .catch((err) => {
            console.warn(
              `[MyLight Panel] Local server auto-detect skipped: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          });
      }
    }
  }
}

process.on('SIGINT', () => {
  void shutdown('SIGINT');
});
process.on('SIGTERM', () => {
  void shutdown('SIGTERM');
});

bootstrap().catch((err) => {
  console.error(
    `[MyLight Panel] Fatal startup error: ${err instanceof Error ? err.message : String(err)}`
  );
  process.exit(1);
});
