import { Router } from 'express';
import { runBackupJob, syncBackupScheduler } from '../backups/runner';
import { sshPool } from '../ssh/sshPool';
import { backupStore } from '../store/backupStore';

const router = Router();

// Detect available rclone remotes, /mnt/* mounts, databases, and source code paths
router.get('/:id/backups/targets', async (req, res) => {
  try {
    const cmd = [
      'echo "===RCLONE==="',
      'command -v rclone >/dev/null 2>&1 && rclone listremotes 2>/dev/null || echo "__NO_RCLONE__"',
      'echo "===MOUNTS==="',
      'findmnt -rn -o TARGET,FSTYPE,SOURCE 2>/dev/null | grep "^/mnt/" || true',
      'echo "===DATABASES==="',
      '(mariadb -N -B -e "SHOW DATABASES;" 2>/dev/null || mysql -N -B -e "SHOW DATABASES;" 2>/dev/null || true) | grep -vE "^(information_schema|performance_schema|mysql|sys)$" || true',
      'echo "===SOURCES==="',
      'for d in /var/www/* /mnt/*/www/*; do [ -d "$d" ] && echo "$d"; done',
      'grep -hE "^[[:space:]]*root[[:space:]]+" /etc/nginx/sites-available/* /etc/nginx/conf.d/*.conf 2>/dev/null | awk \'{print $2}\' | tr -d ";" | grep -vE "^/var/www/html$" || true',
    ].join('\n');

    const result = await sshPool.exec(req.params.id, cmd, 12000);
    const rcloneRaw = (result.stdout.match(/===RCLONE===\n([\s\S]*?)===MOUNTS===/)?.[1] || '').trim();
    const mountsRaw = (result.stdout.match(/===MOUNTS===\n([\s\S]*?)===DATABASES===/)?.[1] || '').trim();
    const dbsRaw = (result.stdout.match(/===DATABASES===\n([\s\S]*?)===SOURCES===/)?.[1] || '').trim();
    const sourcesRaw = (result.stdout.match(/===SOURCES===\n([\s\S]*)$/)?.[1] || '').trim();

    const rcloneInstalled = rcloneRaw !== '__NO_RCLONE__';
    const rcloneRemotes = rcloneInstalled
      ? rcloneRaw
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      : [];

    const mounts = mountsRaw
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [mountPoint, fstype, source] = l.split(/\s+/);
        return { mountPoint, fstype: fstype || '', source: source || '' };
      });

    const databases = Array.from(
      new Set(
        dbsRaw
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean)
      )
    );

    const sourcePaths = Array.from(
      new Set(
        sourcesRaw
          .split(/\r?\n/)
          .map((l) => l.trim().replace(/\/+$/, ''))
          .filter((p) => p.startsWith('/') && !p.includes('.bak-migrated-'))
      )
    ).sort();

    res.json({ rcloneInstalled, rcloneRemotes, mounts, databases, sourcePaths });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'Gagal membaca target backup' });
  }
});

// List backup configs for device
router.get('/:id/backups', (req, res) => {
  res.json({ backups: backupStore.listByDevice(req.params.id) });
});

// Create backup config
router.post('/:id/backups', (req, res) => {
  try {
    const created = backupStore.create({
      ...req.body,
      deviceId: req.params.id,
      name: String(req.body?.name || 'Backup Harian'),
    });
    syncBackupScheduler();
    res.status(201).json(created);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menyimpan backup config' });
  }
});

// Update backup config
router.put('/:id/backups/:bkpId', (req, res) => {
  try {
    const existing = backupStore.getById(req.params.bkpId);
    if (!existing || existing.deviceId !== req.params.id) {
      res.status(404).json({ error: 'Konfigurasi backup tidak ditemukan' });
      return;
    }
    const updated = backupStore.update(req.params.bkpId, req.body || {});
    syncBackupScheduler();
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal memperbarui backup config' });
  }
});

// Delete backup config
router.delete('/:id/backups/:bkpId', (req, res) => {
  const existing = backupStore.getById(req.params.bkpId);
  if (!existing || existing.deviceId !== req.params.id) {
    res.status(404).json({ error: 'Konfigurasi backup tidak ditemukan' });
    return;
  }
  backupStore.delete(req.params.bkpId);
  syncBackupScheduler();
  res.json({ ok: true });
});

// Trigger backup now
router.post('/:id/backups/:bkpId/run', async (req, res) => {
  try {
    const existing = backupStore.getById(req.params.bkpId);
    if (!existing || existing.deviceId !== req.params.id) {
      res.status(404).json({ error: 'Konfigurasi backup tidak ditemukan' });
      return;
    }
    const entry = await runBackupJob(req.params.bkpId, 'manual');
    res.status(entry.ok ? 200 : 400).json({ ok: entry.ok, entry, backup: backupStore.getById(req.params.bkpId) });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Gagal menjalankan backup' });
  }
});

export default router;
