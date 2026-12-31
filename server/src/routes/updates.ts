import { Router } from 'express';
import {
  applyUpdate,
  checkForUpdates,
  getUpdateStatus,
  saveUpdateConfig,
} from '../updater';

const router = Router();

router.get('/status', (_req, res) => {
  res.json(getUpdateStatus());
});

router.get('/check', async (req, res) => {
  const force = req.query.force === '1' || req.query.force === 'true';
  const result = await checkForUpdates(force);
  res.json(result);
});

router.put('/config', (req, res) => {
  const patch: { autoCheck?: boolean; autoApply?: boolean } = {};
  if (typeof req.body?.autoCheck === 'boolean') {
    patch.autoCheck = req.body.autoCheck;
  }
  if (typeof req.body?.autoApply === 'boolean') {
    patch.autoApply = req.body.autoApply;
  }
  const config = saveUpdateConfig(patch);
  res.json({ ok: true, config });
});

router.post('/apply', async (_req, res) => {
  try {
    const result = await applyUpdate({ trigger: 'manual' });
    res.json(result);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal memperbarui MyLight Panel',
    });
  }
});

export default router;
