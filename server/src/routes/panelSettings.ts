import { Router } from 'express';
import { getActiveGateCode, isGateEnabled } from '../auth';
import { isAutoRestartSupported } from '../updater';
import { detectLocalIps } from '../utils/localServer';
import {
  applyUfwRule,
  deleteUfwRule,
  ensurePanelPortOpenInUfw,
  getSuggestedPanelUrls,
  getUfwStatus,
  isPortAvailable,
  readEnvSummary,
  setUfwEnabled,
  suggestFreePort,
  updateEnvValues,
  validatePortNumber,
  type UfwProto,
} from '../utils/panelSettings';

const router = Router();

function getRuntimePort(): number {
  return Number(process.env.PORT) || 4100;
}

function getRuntimeHost(): string {
  return process.env.HOST || '127.0.0.1';
}

// Get current panel port, bind host, gate, access URLs, and UFW status
router.get('/settings', async (_req, res) => {
  try {
    const runtimePort = getRuntimePort();
    const runtimeHost = getRuntimeHost();
    const env = readEnvSummary();
    const configuredPort = validatePortNumber(env.values.PORT) ?? runtimePort;
    const configuredHost = env.values.HOST || runtimeHost;
    const gateCode = getActiveGateCode();
    const ufw = await getUfwStatus(configuredPort);

    res.json({
      port: runtimePort,
      configuredPort,
      host: runtimeHost,
      configuredHost,
      pendingRestart: configuredPort !== runtimePort || configuredHost !== runtimeHost,
      envFilePath: env.path,
      envWritable: env.writable,
      autoRestartSupported: isAutoRestartSupported(),
      gateEnabled: isGateEnabled(),
      gateCode,
      localIps: detectLocalIps(),
      suggestedUrls: getSuggestedPanelUrls(configuredPort, configuredHost, gateCode),
      ufw,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal memuat pengaturan panel.',
    });
  }
});

// Suggest an available random port
router.get('/suggest-port', async (req, res) => {
  try {
    const host = req.query.host === '127.0.0.1' ? '127.0.0.1' : '0.0.0.0';
    const port = await suggestFreePort(host);
    res.json({ port });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal mencari port kosong.',
    });
  }
});

// Update panel PORT & HOST in .env, optionally open UFW & restart systemd
router.put('/network', async (req, res) => {
  try {
    const newPort = validatePortNumber(req.body?.port);
    if (!newPort) {
      res.status(400).json({ error: 'Port tidak valid. Masukkan angka antara 1 sampai 65535.' });
      return;
    }

    const rawHost = String(req.body?.host || '0.0.0.0').trim();
    const newHost =
      rawHost === '127.0.0.1' || rawHost === 'localhost' ? '127.0.0.1' : '0.0.0.0';
    const openUfw = Boolean(req.body?.openUfw ?? newHost === '0.0.0.0');
    const restartNow = Boolean(req.body?.restartNow ?? true);
    const removeOldUfw = Boolean(req.body?.removeOldUfw ?? false);

    const runtimePort = getRuntimePort();
    const runtimeHost = getRuntimeHost();
    const env = readEnvSummary();

    if (!env.writable) {
      res.status(403).json({
        error: `Tidak memiliki izin menulis file ${env.path}. Jalankan panel sebagai root atau ubah file .env secara manual.`,
      });
      return;
    }

    if (newPort !== runtimePort) {
      const free = await isPortAvailable(newPort, newHost);
      if (!free) {
        res.status(409).json({
          error: `Port ${newPort} sedang dipakai oleh layanan lain di server ini. Pilih port lain atau klik "Port Acak".`,
        });
        return;
      }
    }

    // Save PORT & HOST into .env atomically
    updateEnvValues({
      PORT: String(newPort),
      HOST: newHost,
    });

    let ufwResult: { changed: boolean; skippedReason?: string; error?: string } = {
      changed: false,
      skippedReason: openUfw ? undefined : 'Opsi auto-buka UFW tidak dipilih.',
    };

    if (openUfw && newHost === '0.0.0.0') {
      ufwResult = await ensurePanelPortOpenInUfw(newPort, 'MyLight Panel');
    }

    // Optionally clean up old MyLight Panel rule if port changed
    if (removeOldUfw && newPort !== runtimePort) {
      const oldStatus = await getUfwStatus(runtimePort);
      if (oldStatus.available && oldStatus.canManage && oldStatus.active) {
        const oldMatches = oldStatus.rules
          .filter(
            (r) =>
              !r.v6 &&
              r.action.startsWith('ALLOW') &&
              r.comment.toLowerCase().includes('mylight panel') &&
              r.to.replace(/\(v6\)/gi, '').trim().startsWith(`${runtimePort}`)
          )
          .sort((a, b) => b.index - a.index);
        for (const r of oldMatches) {
          await deleteUfwRule(r.index, false).catch(() => null);
        }
      }
    }

    const canAutoRestart = isAutoRestartSupported();
    const shouldRestart =
      restartNow && canAutoRestart && (newPort !== runtimePort || newHost !== runtimeHost);
    const gateCode = getActiveGateCode();
    const suggestedUrls = getSuggestedPanelUrls(newPort, newHost, gateCode);

    const ufwNote = ufwResult.changed
      ? ` Port ${newPort}/tcp otomatis dibuka di UFW.`
      : ufwResult.error
        ? ` Catatan UFW: ${ufwResult.error}`
        : '';

    const message = shouldRestart
      ? `Konfigurasi disimpan (Port ${newPort}, Host ${newHost}).${ufwNote} Panel sedang restart otomatis ke alamat baru...`
      : newPort !== runtimePort || newHost !== runtimeHost
        ? `Konfigurasi disimpan (Port ${newPort}, Host ${newHost}).${ufwNote} Silakan restart layanan untuk menerapkan perubahan.`
        : `Konfigurasi disimpan.${ufwNote}`;

    res.json({
      ok: true,
      port: newPort,
      host: newHost,
      restarting: shouldRestart,
      autoRestartSupported: canAutoRestart,
      ufwResult,
      suggestedUrls,
      message,
    });

    if (shouldRestart) {
      setTimeout(() => {
        console.log(`[MyLight Panel] Restarting via systemd to apply PORT=${newPort} HOST=${newHost}...`);
        process.exit(0);
      }, 900);
    }
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal menyimpan pengaturan port panel.',
    });
  }
});

// Get live UFW status and numbered rules on local server
router.get('/ufw', async (_req, res) => {
  try {
    const env = readEnvSummary();
    const checkPort = validatePortNumber(env.values.PORT) ?? getRuntimePort();
    const status = await getUfwStatus(checkPort);
    res.json(status);
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Gagal membaca status UFW.',
    });
  }
});

// Add ALLOW rule in UFW (defaults to current panel port/tcp)
router.post('/ufw/allow', async (req, res) => {
  try {
    const env = readEnvSummary();
    const defaultPort = String(validatePortNumber(env.values.PORT) ?? getRuntimePort());
    const port = String(req.body?.port ?? defaultPort).trim();
    const proto: UfwProto =
      req.body?.proto === 'udp' || req.body?.proto === 'any' ? req.body.proto : 'tcp';
    const from = String(req.body?.from || '').trim();
    const comment = String(req.body?.comment || (port === defaultPort ? 'MyLight Panel' : '')).trim();

    const result = await applyUfwRule({
      action: 'allow',
      port,
      proto,
      from,
      comment,
    });
    const status = await getUfwStatus(Number(defaultPort));
    res.json({ ok: true, message: result.output, ufw: status });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal membuka port di UFW.',
    });
  }
});

// Add DENY rule in UFW
router.post('/ufw/deny', async (req, res) => {
  try {
    const env = readEnvSummary();
    const defaultPort = validatePortNumber(env.values.PORT) ?? getRuntimePort();
    const port = String(req.body?.port ?? '').trim();
    const proto: UfwProto =
      req.body?.proto === 'udp' || req.body?.proto === 'any' ? req.body.proto : 'tcp';
    const from = String(req.body?.from || '').trim();
    const comment = String(req.body?.comment || '').trim();
    const force = Boolean(req.body?.force);

    const result = await applyUfwRule({
      action: 'deny',
      port,
      proto,
      from,
      comment,
      force,
    });
    const status = await getUfwStatus(defaultPort);
    res.json({ ok: true, message: result.output, ufw: status });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menambah rule DENY di UFW.',
    });
  }
});

// Delete a UFW rule by rule number
router.delete('/ufw/rules/:num', async (req, res) => {
  try {
    const num = Number(req.params.num);
    const force = req.query.force === 'true' || req.body?.force === true;
    const result = await deleteUfwRule(num, force);
    const env = readEnvSummary();
    const checkPort = validatePortNumber(env.values.PORT) ?? getRuntimePort();
    const status = await getUfwStatus(checkPort);
    res.json({ ok: true, message: result.output, ufw: status });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal menghapus rule UFW.',
    });
  }
});

// Toggle UFW enabled/disabled safely
router.post('/ufw/toggle', async (req, res) => {
  try {
    const enable = Boolean(req.body?.enable);
    const env = readEnvSummary();
    const panelPort = validatePortNumber(env.values.PORT) ?? getRuntimePort();
    const panelHost = env.values.HOST || getRuntimeHost();
    const result = await setUfwEnabled(enable, panelPort, panelHost);
    const status = await getUfwStatus(panelPort);
    res.json({ ok: true, message: result.output, ufw: status });
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Gagal mengubah status UFW.',
    });
  }
});

export default router;
