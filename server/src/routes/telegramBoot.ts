import { Router } from 'express';
import {
  cancelTelegramLogin,
  connectTelegramManual,
  disconnectTelegram,
  getTelegramBootPublicStatus,
  pollTelegramLogin,
  sendIpNotificationNow,
  startTelegramLogin,
  updateTelegramBootSettings,
} from '../notifications/telegramBootNotifier';

const router = Router();

router.get('/', async (req, res) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const data = await getTelegramBootPublicStatus(refresh);
    res.json(data);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal memuat status notifikasi Telegram.',
    });
  }
});

router.put('/', async (req, res) => {
  try {
    const data = await updateTelegramBootSettings({
      enabled: req.body?.enabled,
      notifyOnIpChange: req.body?.notifyOnIpChange,
      controlEnabled: req.body?.controlEnabled,
      controlLevel: req.body?.controlLevel,
      allowShellExec: req.body?.allowShellExec,
      allowedChatIds: req.body?.allowedChatIds,
      defaultDeviceId: req.body?.defaultDeviceId,
    });
    res.json(data);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan notifikasi Telegram.',
    });
  }
});

router.post('/login/start', async (req, res) => {
  try {
    const pending = await startTelegramLogin(req.body?.botToken);
    res.json(pending);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memulai login Telegram.',
    });
  }
});

router.post('/login/poll', async (req, res) => {
  try {
    const result = await pollTelegramLogin(req.body?.sessionId);
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memeriksa status login Telegram.',
    });
  }
});

router.post('/login/cancel', (_req, res) => {
  cancelTelegramLogin();
  res.json({ ok: true });
});

router.post('/connect-manual', async (req, res) => {
  try {
    const data = await connectTelegramManual(req.body?.botToken, req.body?.chatId);
    res.json(data);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menghubungkan Telegram secara manual.',
    });
  }
});

router.post('/send-now', async (_req, res) => {
  try {
    const data = await sendIpNotificationNow();
    res.json(data);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal mengirim IP server ke Telegram.',
    });
  }
});

router.post('/logout', async (_req, res) => {
  try {
    const data = await disconnectTelegram();
    res.json(data);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal memutuskan koneksi Telegram.',
    });
  }
});

export default router;
