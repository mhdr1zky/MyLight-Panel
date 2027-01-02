import crypto from 'crypto';
import path from 'path';
import { sshPool } from '../ssh/sshPool';
import { type BackupRunEntry, backupStore } from '../store/backupStore';
import { shellQuote } from '../utils/sanitize';

const runningIds = new Set<string>();
let schedulerTimer: NodeJS.Timeout | null = null;
let ticking = false;

export async function runBackupJob(
  backupId: string,
  trigger: 'manual' | 'scheduled' = 'manual'
): Promise<BackupRunEntry> {
  if (runningIds.has(backupId)) {
    throw new Error('Backup ini sedang berjalan');
  }
  const cfg = backupStore.getById(backupId);
  if (!cfg) throw new Error('Konfigurasi backup tidak ditemukan');
  if (!cfg.targetLocalMount && !cfg.rcloneRemote) {
    throw new Error('Pilih minimal 1 tujuan backup: USB Eksternal (/mnt/*) atau rclone remote');
  }

  runningIds.add(backupId);
  const startMs = Date.now();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeName = cfg.name.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 24) || 'stb';
  const fileName = `stbpanel-${safeName}-${stamp}.tar.gz`;
  const workDirName = `.stbpanel-bkp-${cfg.id.slice(0, 8)}-${Date.now()}`;
  const localDestDir = cfg.targetLocalMount
    ? path.posix.join(cfg.targetLocalMount, cfg.targetLocalSubdir || 'backups')
    : '';
  const localDestPath = localDestDir ? `${localDestDir}/${fileName}` : '';
  const includeDbs = cfg.includeDatabases !== false;
  const sourcePaths = Array.isArray(cfg.includeSourcePaths) ? cfg.includeSourcePaths : [];
  const excludeArgs = (Array.isArray(cfg.excludePatterns) ? cfg.excludePatterns : [])
    .map((pat) => `--exclude=${shellQuote(pat)}`)
    .join(' ');

  const dbDumpBlock = includeDbs
    ? cfg.databases.length > 0
      ? cfg.databases
          .map(
            (db) =>
              `mysqldump --single-transaction --routines --triggers ${shellQuote(db)} 2>/dev/null | gzip -c > "$WORK_DIR/db/${db}.sql.gz"`
          )
          .join('\n')
      : [
          `DBS=$(mysql -N -e "SHOW DATABASES;" 2>/dev/null | grep -vE '^(information_schema|performance_schema|mysql|sys)$' || true)`,
          'for db in $DBS; do',
          `  mysqldump --single-transaction --routines --triggers "$db" 2>/dev/null | gzip -c > "$WORK_DIR/db/$db.sql.gz" || true`,
          'done',
        ].join('\n')
    : 'echo "DB_SKIPPED"';

  const sourceArchiveBlock =
    sourcePaths.length > 0
      ? [
          'echo "=== ARCHIVING SOURCE CODE ==="',
          'mkdir -p "$WORK_DIR/sources"',
          ...sourcePaths.map((srcPath, idx) => {
            const slug =
              srcPath
                .replace(/^\/+/, '')
                .replace(/[^a-zA-Z0-9._-]/g, '_')
                .slice(-64) || `src_${idx}`;
            return [
              `SRC_REAL=$(readlink -f ${shellQuote(srcPath)} 2>/dev/null || echo "")`,
              `if [ -n "$SRC_REAL" ] && [ -e "$SRC_REAL" ]; then`,
              `  SRC_PARENT=$(dirname "$SRC_REAL")`,
              `  SRC_BASE=$(basename "$SRC_REAL")`,
              `  tar -czf "$WORK_DIR/sources/${slug}.tar.gz" ${excludeArgs} -C "$SRC_PARENT" "$SRC_BASE" 2>&1`,
              `  echo "SRC_SAVED:${srcPath}"`,
              'else',
              `  echo "SRC_MISSING:${srcPath}"`,
              'fi',
            ].join('\n');
          }),
        ].join('\n')
      : 'true';

  const envCopyBlock = cfg.includeEnvPaths
    .map((p) => {
      const safeRel = p.replace(/^\/+/, '').replace(/\//g, '__');
      return `[ -f ${shellQuote(p)} ] && cp -a ${shellQuote(p)} "$WORK_DIR/env/${safeRel}" || true`;
    })
    .join('\n');

  const workDirPick = cfg.targetLocalMount
    ? `if mountpoint -q ${shellQuote(cfg.targetLocalMount)}; then WORK_DIR=${shellQuote(
        path.posix.join(cfg.targetLocalMount, workDirName)
      )}; else WORK_DIR=${shellQuote(`/var/tmp/${workDirName}`)}; fi`
    : `if [ -d /var/tmp ] && [ -w /var/tmp ]; then WORK_DIR=${shellQuote(
        `/var/tmp/${workDirName}`
      )}; else WORK_DIR=${shellQuote(`/tmp/${workDirName}`)}; fi`;

  const scriptLines = [
    'set -e',
    workDirPick,
    'trap \'rm -rf "$WORK_DIR"\' EXIT',
    `ARCHIVE_TMP="$WORK_DIR/${fileName}"`,
    'mkdir -p "$WORK_DIR/db" "$WORK_DIR/env"',
    'echo "WORK_DIR:$WORK_DIR"',
    'echo "=== DUMPING DATABASES ==="',
    dbDumpBlock,
    sourceArchiveBlock,
    cfg.includeNginx
      ? 'if [ -d /etc/nginx ]; then cp -a /etc/nginx "$WORK_DIR/nginx"; echo "NGINX_INCLUDED"; fi'
      : 'true',
    envCopyBlock || 'true',
    'TAR_ITEMS="db env"',
    '[ -d "$WORK_DIR/sources" ] && TAR_ITEMS="$TAR_ITEMS sources"',
    '[ -d "$WORK_DIR/nginx" ] && TAR_ITEMS="$TAR_ITEMS nginx"',
    'tar -czf "$ARCHIVE_TMP" -C "$WORK_DIR" $TAR_ITEMS 2>&1',
    'SIZE=$(stat -c %s "$ARCHIVE_TMP" 2>/dev/null || echo 0)',
    'echo "ARCHIVE_SIZE:$SIZE"',
  ];

  if (localDestDir) {
    scriptLines.push(
      `if ! mountpoint -q ${shellQuote(cfg.targetLocalMount!)}; then echo "ERR:Mount point ${cfg.targetLocalMount} tidak aktif"; exit 12; fi`,
      `mkdir -p ${shellQuote(localDestDir)}`,
      `cp -f "$ARCHIVE_TMP" ${shellQuote(localDestPath)}`,
      `echo "LOCAL_SAVED:${localDestPath}"`,
      // Retention cleanup
      `ls -1t ${shellQuote(localDestDir)}/stbpanel-${safeName}-*.tar.gz 2>/dev/null | tail -n +${cfg.keepLast + 1} | xargs -r rm -f`
    );
  }

  if (cfg.rcloneRemote) {
    const remoteDir = cfg.rcloneRemote.replace(/\/+$/, '');
    const remotePrefix = `stbpanel-${safeName}-`;
    scriptLines.push(
      'if ! command -v rclone >/dev/null 2>&1; then echo "ERR:rclone tidak terpasang"; exit 13; fi',
      `rclone copyto "$ARCHIVE_TMP" ${shellQuote(`${remoteDir}/${fileName}`)} 2>&1`,
      `echo "RCLONE_SAVED:${remoteDir}/${fileName}"`,
      // Remote retention cleanup (keep latest cfg.keepLast matching files)
      `OLD_REMOTE=$(rclone lsf --files-only ${shellQuote(remoteDir)} 2>/dev/null | grep -E '^${remotePrefix}.*\\.tar\\.gz$' | sort -r | tail -n +${cfg.keepLast + 1} || true)`,
      'if [ -n "$OLD_REMOTE" ]; then',
      '  printf "%s\\n" "$OLD_REMOTE" | while IFS= read -r rf; do',
      '    [ -n "$rf" ] || continue',
      `    rclone deletefile ${shellQuote(`${remoteDir}/`)}"$rf" 2>/dev/null || true`,
      '    echo "RCLONE_PRUNED:$rf"',
      '  done',
      'fi'
    );
  }

  scriptLines.push('echo "BACKUP_DONE"');

  try {
    const res = await sshPool.exec(cfg.deviceId, scriptLines.join('\n'), 600_000);
    const output = `${res.stdout}\n${res.stderr}`.trim();
    const sizeBytes = Number(output.match(/ARCHIVE_SIZE:(\d+)/)?.[1] || 0);
    const ok = res.code === 0 && /BACKUP_DONE/.test(output);

    const entry: BackupRunEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      trigger,
      ok,
      durationMs: Date.now() - startMs,
      fileName,
      sizeBytes,
      localPath: localDestPath && /LOCAL_SAVED:/.test(output) ? localDestPath : undefined,
      rcloneTarget:
        cfg.rcloneRemote && /RCLONE_SAVED:/.test(output)
          ? `${cfg.rcloneRemote.replace(/\/+$/, '')}/${fileName}`
          : undefined,
      output: output.slice(0, 8000),
    };
    backupStore.recordRun(cfg.id, entry);
    return entry;
  } catch (err) {
    const entry: BackupRunEntry = {
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      trigger,
      ok: false,
      durationMs: Date.now() - startMs,
      fileName,
      sizeBytes: 0,
      output: err instanceof Error ? err.message : 'Backup gagal',
    };
    backupStore.recordRun(cfg.id, entry);
    return entry;
  } finally {
    runningIds.delete(backupId);
  }
}

async function schedulerTick(): Promise<void> {
  if (ticking) return;
  ticking = true;
  try {
    const now = new Date();
    const all = backupStore.listAll();
    for (const cfg of all) {
      if (!cfg.enabled || runningIds.has(cfg.id)) continue;
      if (now.getHours() !== cfg.hour || now.getMinutes() !== cfg.minute) continue;
      if (cfg.schedule === 'weekly' && now.getDay() !== 0) continue; // Sunday
      if (cfg.lastRunAt) {
        const elapsedMin = (now.getTime() - Date.parse(cfg.lastRunAt)) / 60000;
        if (elapsedMin < 2) continue;
      }
      void runBackupJob(cfg.id, 'scheduled').catch(() => undefined);
    }
  } finally {
    ticking = false;
  }
}

export function stopBackupScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}

export function syncBackupScheduler(): void {
  if (process.env.DISABLE_BACKUP_SCHEDULER === '1') {
    stopBackupScheduler();
    return;
  }
  const hasEnabled = backupStore.listAll().some((b) => b.enabled);
  if (!hasEnabled) {
    stopBackupScheduler();
    return;
  }
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    void schedulerTick();
  }, 60_000);
  schedulerTimer.unref?.();
}

export function startBackupScheduler(): void {
  syncBackupScheduler();
}
