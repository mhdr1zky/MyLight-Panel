import crypto from 'crypto';
import path from 'path';
import { sshPool } from '../ssh/sshPool';
import type { DeployHistoryEntry, DeployProgress, GitCommitInfo, StoredDeployment } from '../types';
import {
  assertValidGitSha,
  redactSecrets,
  shellQuote,
} from '../utils/sanitize';
import { deployStore } from '../store/deployStore';

const activeLocks = new Set<string>();
const activeProgress = new Map<string, Omit<DeployProgress, 'elapsedMs'>>();

export function isDeploying(depId: string): boolean {
  return activeLocks.has(depId);
}

export function getDeployProgress(depId: string): DeployProgress | null {
  const cur = activeProgress.get(depId);
  if (!cur) return null;
  const elapsedMs = Math.max(0, Date.now() - Date.parse(cur.startedAt));
  return { ...cur, elapsedMs };
}

function setProgress(
  depId: string,
  patch: Partial<Omit<DeployProgress, 'elapsedMs'>> & {
    action?: DeployProgress['action'];
  }
): void {
  const existing = activeProgress.get(depId);
  const base: Omit<DeployProgress, 'elapsedMs'> = existing || {
    action: patch.action || 'deploy',
    phase: 'prepare',
    message: 'Mempersiapkan proses...',
    percent: 5,
    startedAt: new Date().toISOString(),
  };
  activeProgress.set(depId, {
    ...base,
    ...patch,
    percent: Math.max(0, Math.min(100, Math.round(patch.percent ?? base.percent))),
  });
}

function normalizeGitOutput(raw: string): string {
  return raw
    .split('\n')
    .map((line) => {
      if (!line.includes('\r')) return line;
      const parts = line.split('\r').filter((p) => p.trim().length > 0);
      return parts.length > 0 ? parts[parts.length - 1] : '';
    })
    .join('\n')
    .trim();
}

function createProgressParser(
  depId: string,
  action: DeployProgress['action'],
  secretList: string[]
): (chunk: string) => void {
  let tail = '';
  return (chunk: string) => {
    const clean = redactSecrets(chunk, secretList);
    const combined = tail + clean;
    const segments = combined.split(/[\r\n]+/);
    tail = segments.pop() || '';
    for (const rawLine of segments) {
      const line = rawLine.trim();
      if (!line) continue;

      if (line.startsWith('STEP:prepare')) {
        setProgress(depId, { action, phase: 'prepare', message: 'Mempersiapkan folder & environment di STB...', percent: 8 });
        continue;
      }
      if (line.startsWith('STEP:backup')) {
        setProgress(depId, { action, phase: 'backup', message: 'Membackup file lokal yang dilindungi...', percent: 16 });
        continue;
      }
      if (line.startsWith('STEP:clone')) {
        setProgress(depId, { action, phase: 'clone', message: 'Meng-clone repository dari GitHub...', percent: 22 });
        continue;
      }
      if (line.startsWith('STEP:fetch')) {
        setProgress(depId, { action, phase: 'fetch', message: 'Mengunduh commit terbaru dari GitHub...', percent: 28 });
        continue;
      }
      if (line.startsWith('STEP:checkout')) {
        setProgress(depId, { action, phase: 'checkout', message: 'Menerapkan perubahan commit ke folder web...', percent: 70 });
        continue;
      }
      if (line.startsWith('STEP:restore')) {
        setProgress(depId, { action, phase: 'restore', message: 'Memulihkan file lokal yang dilindungi...', percent: 82 });
        continue;
      }
      if (line.startsWith('STEP:post')) {
        setProgress(depId, { action, phase: 'post', message: 'Menjalankan post-deploy command...', percent: 89 });
        continue;
      }
      if (line.startsWith('STEP:chown')) {
        setProgress(depId, { action, phase: 'chown', message: 'Mengatur ownership & permission file...', percent: 95 });
        continue;
      }
      if (line.startsWith('STEP:done')) {
        setProgress(depId, { action, phase: 'done', message: 'Menyelesaikan sinkronisasi...', percent: 98 });
        continue;
      }

      const recv = line.match(/Receiving objects:\s+(\d+)%/i);
      if (recv) {
        const pct = Number(recv[1]);
        const mapped = action === 'init' ? 22 + pct * 0.3 : 28 + pct * 0.25;
        setProgress(depId, {
          action,
          phase: 'download',
          message: `Mengunduh objek Git (${pct}%)...`,
          percent: Math.min(60, mapped),
          lastLine: line.slice(0, 140),
        });
        continue;
      }
      const delta = line.match(/Resolving deltas:\s+(\d+)%/i);
      if (delta) {
        const pct = Number(delta[1]);
        const mapped = 55 + pct * 0.1;
        setProgress(depId, {
          action,
          phase: 'resolve',
          message: `Menyusun delta Git (${pct}%)...`,
          percent: Math.min(66, mapped),
          lastLine: line.slice(0, 140),
        });
        continue;
      }
      const upd = line.match(/Updating files:\s+(\d+)%/i);
      if (upd) {
        const pct = Number(upd[1]);
        const mapped = 66 + pct * 0.15;
        setProgress(depId, {
          action,
          phase: 'checkout',
          message: `Mengekstrak file (${pct}%)...`,
          percent: Math.min(82, mapped),
          lastLine: line.slice(0, 140),
        });
        continue;
      }

      if (!line.startsWith('FINAL_') && !line.startsWith('PREV_SHA:')) {
        setProgress(depId, { lastLine: line.slice(0, 140) });
      }
    }
  };
}

const DEPLOY_SSH_TIMEOUT_MS = 600_000;
const DEPLOY_GIT_TIMEOUT_SEC = 540;
const ROLLBACK_SSH_TIMEOUT_MS = 300_000;
const ROLLBACK_GIT_TIMEOUT_SEC = 270;
const CHECK_SSH_TIMEOUT_MS = 30_000;
const CHECK_GIT_TIMEOUT_SEC = 25;

function resolveEffectiveRepoUrl(dep: StoredDeployment): string {
  const raw = dep.repoUrl.trim();
  if (dep.authMode === 'ssh_key') {
    const m = raw.match(/^https:\/\/([^/]+)\/([^/]+\/[^/]+?)(?:\.git)?\/?$/i);
    if (m) {
      return `git@${m[1]}:${m[2]}.git`;
    }
  }
  return raw;
}

function wrapGitTimeout(gitCmd: string, timeoutSec: number): string {
  return `(if command -v timeout >/dev/null 2>&1; then timeout -k 10 ${timeoutSec} env ${gitCmd}; else ${gitCmd}; fi)`;
}

function buildGitPrefix(dep: StoredDeployment, token?: string): { prefix: string; secretList: string[] } {
  const secretList: string[] = [];
  const envParts = ['GIT_TERMINAL_PROMPT=0'];
  const configParts: string[] = [];

  if (dep.authMode === 'pat' && token) {
    secretList.push(token);
    const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
    secretList.push(basic);
    let hostOrigin = 'https://github.com/';
    try {
      const u = new URL(dep.repoUrl);
      hostOrigin = `${u.protocol}//${u.host}/`;
    } catch {
      hostOrigin = 'https://github.com/';
    }
    configParts.push(
      `-c ${shellQuote(`http.${hostOrigin}.extraheader=AUTHORIZATION: basic ${basic}`)}`
    );
  } else if (dep.authMode === 'ssh_key') {
    const keyPath = (dep.deployKeyPath || '~/.ssh/stbpanel_deploy_ed25519').replace(/^~\//, '$HOME/');
    envParts.push(
      `GIT_SSH_COMMAND=${shellQuote(
        `ssh -i ${keyPath} -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=15 -o ServerAliveCountMax=4`
      )}`
    );
  }

  const prefix = `${envParts.join(' ')} git ${configParts.join(' ')}`.trim();
  return { prefix, secretList };
}

function buildMountGuardLines(targetPath: string): string[] {
  const qTarget = shellQuote(targetPath);
  return [
    `ML_CHECK_PATH=${qTarget}`,
    `if [ -L ${qTarget} ]; then ML_CHECK_PATH="$(readlink -m ${qTarget} 2>/dev/null || readlink ${qTarget} 2>/dev/null || echo ${qTarget})"; fi`,
    'case "$ML_CHECK_PATH" in',
    '  /mnt/*)',
    '    ML_MNT_ROOT="/mnt/$(printf \'%s\' "${ML_CHECK_PATH#/mnt/}" | cut -d/ -f1)"',
    '    if ! mountpoint -q "$ML_MNT_ROOT" 2>/dev/null; then',
    '      echo "ERR_EXT_UNMOUNTED:Penyimpanan eksternal $ML_MNT_ROOT belum ter-mount. Operasi Git dibatalkan agar tidak menulis ke eMMC."',
    '      exit 12',
    '    fi',
    '    ;;',
    'esac',
  ];
}

function buildSafeDirLines(targetPath: string): string[] {
  const qTarget = shellQuote(targetPath);
  return [
    `git config --global --add safe.directory ${qTarget} 2>/dev/null || true`,
    `if [ -L ${qTarget} ]; then`,
    `  ML_REAL_DIR="$(readlink -f ${qTarget} 2>/dev/null || true)"`,
    '  if [ -n "$ML_REAL_DIR" ]; then git config --global --add safe.directory "$ML_REAL_DIR" 2>/dev/null || true; fi',
    'fi',
  ];
}

function buildHistoryEntry(opts: {
  trigger: DeployHistoryEntry['trigger'];
  prevSha: string;
  newSha: string;
  commitMessage: string;
  ok: boolean;
  durationMs: number;
  output: string;
}): DeployHistoryEntry {
  return {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    ...opts,
    output: opts.output.slice(0, 12000),
  };
}

export async function checkDeploymentUpdates(depId: string): Promise<{
  status: StoredDeployment['status'];
  localSha: string;
  remoteSha: string;
  commitMessage: string;
  hasUpdate: boolean;
  error?: string;
}> {
  const dep = deployStore.getRawById(depId);
  if (!dep) throw new Error('Konfigurasi deploy tidak ditemukan');

  const token = deployStore.getToken(dep);
  const { prefix, secretList } = buildGitPrefix(dep, token);
  const qTarget = shellQuote(dep.targetPath);
  const qRepo = shellQuote(resolveEffectiveRepoUrl(dep));
  const qBranch = shellQuote(dep.branch);

  const cmd = [
    ...buildMountGuardLines(dep.targetPath),
    ...buildSafeDirLines(dep.targetPath),
    `if [ -d ${qTarget}/.git ]; then`,
    '  echo "IS_GIT:1"',
    `  echo "LOCAL_SHA:$(git -C ${qTarget} rev-parse HEAD 2>/dev/null || echo '')"`,
    `  echo "LOCAL_MSG:$(git -C ${qTarget} log -1 --format=%s 2>/dev/null || echo '')"`,
    'else',
    '  echo "IS_GIT:0"',
    '  echo "LOCAL_SHA:"',
    '  echo "LOCAL_MSG:"',
    'fi',
    `REMOTE_LINE=$(${wrapGitTimeout(`${prefix} ls-remote --heads ${qRepo} ${qBranch}`, CHECK_GIT_TIMEOUT_SEC)} 2>&1 || true)`,
    'echo "===REMOTE==="',
    'echo "$REMOTE_LINE"',
  ].join('\n');

  const res = await sshPool.exec(dep.deviceId, cmd, CHECK_SSH_TIMEOUT_MS);
  const cleanOut = redactSecrets(`${res.stdout}\n${res.stderr}`, secretList);
  const now = new Date().toISOString();

  if (/ERR_EXT_UNMOUNTED:/.test(cleanOut)) {
    const errMsg =
      cleanOut.match(/ERR_EXT_UNMOUNTED:([^\r\n]+)/)?.[1]?.trim() ||
      'Penyimpanan eksternal belum ter-mount.';
    deployStore.patchRuntime(dep.id, {
      lastCheckedAt: now,
      lastError: errMsg.slice(0, 500),
      status: 'failed',
    });
    return {
      status: 'failed',
      localSha: dep.lastLocalSha || '',
      remoteSha: dep.lastRemoteSha || '',
      commitMessage: dep.lastCommitMsg || '',
      hasUpdate: false,
      error: errMsg,
    };
  }

  const isGit = /IS_GIT:1/.test(cleanOut);
  const localSha = (cleanOut.match(/LOCAL_SHA:([a-fA-F0-9]*)/)?.[1] || '').trim();
  const localMsg = (cleanOut.match(/LOCAL_MSG:([^\r\n]*)/)?.[1] || '').trim();

  const remoteSection = cleanOut.split('===REMOTE===')[1] || '';
  const shaMatch = remoteSection.match(/([a-fA-F0-9]{40})\s+refs\/heads\//);
  const remoteSha = shaMatch?.[1] || '';

  if (!remoteSha) {
    const errMsg = remoteSection.trim() || 'Gagal membaca commit terbaru dari GitHub';
    deployStore.patchRuntime(dep.id, {
      lastCheckedAt: now,
      lastLocalSha: localSha || undefined,
      lastError: errMsg.slice(0, 500),
      status: isGit ? 'failed' : 'uninitialized',
    });
    return {
      status: isGit ? 'failed' : 'uninitialized',
      localSha,
      remoteSha: '',
      commitMessage: localMsg,
      hasUpdate: false,
      error: errMsg,
    };
  }

  if (!isGit) {
    deployStore.patchRuntime(dep.id, {
      lastCheckedAt: now,
      lastLocalSha: undefined,
      lastRemoteSha: remoteSha,
      lastError: undefined,
      status: 'uninitialized',
    });
    return {
      status: 'uninitialized',
      localSha: '',
      remoteSha,
      commitMessage: '',
      hasUpdate: false,
    };
  }

  const hasUpdate = localSha !== remoteSha;
  const nextStatus: StoredDeployment['status'] = hasUpdate ? 'update_available' : 'synced';
  deployStore.patchRuntime(dep.id, {
    lastCheckedAt: now,
    lastLocalSha: localSha,
    lastRemoteSha: remoteSha,
    lastCommitMsg: localMsg,
    lastError: undefined,
    status: nextStatus,
  });

  return {
    status: nextStatus,
    localSha,
    remoteSha,
    commitMessage: localMsg,
    hasUpdate,
  };
}

export async function initDeployment(
  depId: string,
  adoptExisting = true
): Promise<DeployHistoryEntry> {
  if (activeLocks.has(depId)) {
    throw new Error('Proses deploy untuk repo ini sedang berjalan');
  }
  const dep = deployStore.getRawById(depId);
  if (!dep) throw new Error('Konfigurasi deploy tidak ditemukan');

  activeLocks.add(depId);
  const startMs = Date.now();
  const token = deployStore.getToken(dep);
  const { prefix, secretList } = buildGitPrefix(dep, token);

  deployStore.patchRuntime(depId, { status: 'deploying', lastError: undefined });

  const qTarget = shellQuote(dep.targetPath);
  const qRepo = shellQuote(resolveEffectiveRepoUrl(dep));
  const qBranch = shellQuote(dep.branch);
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const stagingPath = `${dep.targetPath}.staging-${stamp}`;
  setProgress(depId, {
    action: 'init',
    phase: 'prepare',
    message: 'Menghubungi STB & mempersiapkan folder target...',
    percent: 6,
    startedAt: new Date(startMs).toISOString(),
    lastLine: '',
  });
  const backupPath = `${dep.targetPath}.bak-git-${stamp}`;
  const qStaging = shellQuote(stagingPath);
  const qBackup = shellQuote(backupPath);
  const parentDir = path.posix.dirname(dep.targetPath);

  const preserveLines = (dep.preservePaths || []).map((rel) => {
    const qRel = shellQuote(rel);
    return [
      `if [ -d ${qTarget}/${qRel} ]; then`,
      `  mkdir -p ${qStaging}/${qRel}`,
      `  cp -a ${qTarget}/${qRel}/. ${qStaging}/${qRel}/`,
      `  echo "PRESERVED:${rel}"`,
      `elif [ -e ${qTarget}/${qRel} ]; then`,
      `  mkdir -p "$(dirname ${qStaging}/${qRel})"`,
      `  cp -a ${qTarget}/${qRel} ${qStaging}/${qRel}`,
      `  echo "PRESERVED:${rel}"`,
      'fi',
    ].join('\n');
  });

  const postCmdLines = (dep.postDeployCommands || []).map(
    (c) => `echo ">>> ${c.replace(/"/g, '\\"')}"\n${c}`
  );

  const chownLine = dep.chownUser
    ? `chown -R ${shellQuote(dep.chownUser)} ${qTarget} 2>&1 || true`
    : 'true';

  const cloneStagingCmd = wrapGitTimeout(
    `${prefix} clone --progress --depth 1 --branch ${qBranch} --single-branch ${qRepo} ${qStaging}`,
    DEPLOY_GIT_TIMEOUT_SEC
  );
  const cloneTargetCmd = wrapGitTimeout(
    `${prefix} clone --progress --depth 1 --branch ${qBranch} --single-branch ${qRepo} ${qTarget}`,
    DEPLOY_GIT_TIMEOUT_SEC
  );

  const scriptLines = [
    'set -e',
    'echo "STEP:prepare"',
    ...buildMountGuardLines(dep.targetPath),
    `mkdir -p ${shellQuote(parentDir)}`,
    `if [ -d ${qTarget}/.git ]; then`,
    '  echo "ALREADY_GIT_REPO"',
    `elif [ -d ${qTarget} ] && [ "$(ls -A ${qTarget} 2>/dev/null)" != "" ]; then`,
    adoptExisting
      ? [
          `echo "ADOPTING_EXISTING_FOLDER"`,
          'echo "STEP:clone"',
          `rm -rf ${qStaging}`,
          `${cloneStagingCmd} 2>&1 || { rm -rf ${qStaging}; exit 1; }`,
          'echo "STEP:restore"',
          ...preserveLines,
          `mv ${qTarget} ${qBackup}`,
          `mv ${qStaging} ${qTarget}`,
          `echo "BACKUP_CREATED:${backupPath}"`,
        ].join('\n')
      : 'echo "TARGET_NOT_EMPTY"; exit 11',
    'else',
    '  echo "STEP:clone"',
    `  rm -rf ${qTarget}`,
    `  ${cloneTargetCmd} 2>&1 || { rm -rf ${qTarget}; exit 1; }`,
    'fi',
    ...buildSafeDirLines(dep.targetPath),
    `cd ${qTarget}`,
    'export COMPOSER_ALLOW_SUPERUSER=1',
    postCmdLines.length > 0 ? 'echo "STEP:post"' : 'true',
    ...postCmdLines,
    'echo "STEP:chown"',
    chownLine,
    'echo "STEP:done"',
    `echo "FINAL_SHA:$(git -C ${qTarget} rev-parse HEAD 2>/dev/null || echo '')"`,
    `echo "FINAL_MSG:$(git -C ${qTarget} log -1 --format=%s 2>/dev/null || echo '')"`,
  ];

  const onInitChunk = createProgressParser(depId, 'init', secretList);
  try {
    const res = await sshPool.exec(dep.deviceId, scriptLines.join('\n'), DEPLOY_SSH_TIMEOUT_MS, onInitChunk);
    const output = normalizeGitOutput(redactSecrets(`${res.stdout}\n${res.stderr}`, secretList));
    const durationMs = Date.now() - startMs;

    if (res.code !== 0) {
      const entry = buildHistoryEntry({
        trigger: 'init',
        prevSha: '',
        newSha: '',
        commitMessage: 'Init/Clone gagal',
        ok: false,
        durationMs,
        output,
      });
      deployStore.patchRuntime(
        depId,
        { status: 'failed', lastError: output.slice(0, 500) },
        entry
      );
      return entry;
    }

    const newSha = (output.match(/FINAL_SHA:([a-fA-F0-9]*)/)?.[1] || '').trim();
    const commitMsg = (output.match(/FINAL_MSG:([^\r\n]*)/)?.[1] || '').trim();
    const entry = buildHistoryEntry({
      trigger: 'init',
      prevSha: '',
      newSha,
      commitMessage: commitMsg || 'Initial clone',
      ok: true,
      durationMs,
      output,
    });
    const now = new Date().toISOString();
    deployStore.patchRuntime(
      depId,
      {
        status: 'synced',
        lastCheckedAt: now,
        lastDeployedAt: now,
        lastLocalSha: newSha,
        lastRemoteSha: newSha,
        lastCommitMsg: commitMsg,
        lastError: undefined,
      },
      entry
    );
    return entry;
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : 'Init gagal', secretList);
    const entry = buildHistoryEntry({
      trigger: 'init',
      prevSha: '',
      newSha: '',
      commitMessage: 'Error saat init',
      ok: false,
      durationMs: Date.now() - startMs,
      output: msg,
    });
    deployStore.patchRuntime(depId, { status: 'failed', lastError: msg.slice(0, 500) }, entry);
    return entry;
  } finally {
    activeProgress.delete(depId);
    activeLocks.delete(depId);
  }
}

export async function runDeployment(
  depId: string,
  trigger: 'manual' | 'auto' = 'manual'
): Promise<DeployHistoryEntry> {
  if (activeLocks.has(depId)) {
    throw new Error('Proses deploy untuk repo ini sedang berjalan');
  }
  const dep = deployStore.getRawById(depId);
  if (!dep) throw new Error('Konfigurasi deploy tidak ditemukan');

  activeLocks.add(depId);
  const startMs = Date.now();
  const token = deployStore.getToken(dep);
  const { prefix, secretList } = buildGitPrefix(dep, token);

  setProgress(depId, {
    action: 'deploy',
    phase: 'prepare',
    message: 'Menghubungi STB & memeriksa status repo...',
    percent: 6,
    startedAt: new Date(startMs).toISOString(),
    lastLine: '',
  });
  deployStore.patchRuntime(depId, { status: 'deploying', lastError: undefined });

  const qTarget = shellQuote(dep.targetPath);
  const qRepo = shellQuote(resolveEffectiveRepoUrl(dep));
  const qBranch = shellQuote(dep.branch);
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const tmpKeepDir = `/tmp/stbpanel-keep-${dep.id.slice(0, 8)}-${stamp}`;
  const qKeep = shellQuote(tmpKeepDir);

  const backupPreserve = (dep.preservePaths || []).map((rel) => {
    const qRel = shellQuote(rel);
    return [
      `if [ -d ${qTarget}/${qRel} ]; then`,
      `  mkdir -p ${qKeep}/${qRel}`,
      `  cp -a ${qTarget}/${qRel}/. ${qKeep}/${qRel}/`,
      `elif [ -e ${qTarget}/${qRel} ]; then`,
      `  mkdir -p "$(dirname ${qKeep}/${qRel})"`,
      `  cp -a ${qTarget}/${qRel} ${qKeep}/${qRel}`,
      'fi',
    ].join('\n');
  });

  const restorePreserve = (dep.preservePaths || []).map((rel) => {
    const qRel = shellQuote(rel);
    return [
      `if [ -d ${qKeep}/${qRel} ]; then`,
      `  mkdir -p ${qTarget}/${qRel}`,
      `  cp -a ${qKeep}/${qRel}/. ${qTarget}/${qRel}/`,
      `  echo "PRESERVED:${rel}"`,
      `elif [ -e ${qKeep}/${qRel} ]; then`,
      `  mkdir -p "$(dirname ${qTarget}/${qRel})"`,
      `  cp -a ${qKeep}/${qRel} ${qTarget}/${qRel}`,
      `  echo "PRESERVED:${rel}"`,
      'fi',
    ].join('\n');
  });

  const postCmdLines = (dep.postDeployCommands || []).map(
    (c) => `echo ">>> ${c.replace(/"/g, '\\"')}"\n${c}`
  );
  const chownLine = dep.chownUser
    ? `chown -R ${shellQuote(dep.chownUser)} ${qTarget} 2>&1 || true`
    : 'true';

  const fetchShallowCmd = wrapGitTimeout(
    `${prefix} -C ${qTarget} fetch --progress --depth 1 origin ${qBranch}`,
    DEPLOY_GIT_TIMEOUT_SEC
  );
  const fetchFullCmd = wrapGitTimeout(
    `${prefix} -C ${qTarget} fetch --progress origin ${qBranch}`,
    DEPLOY_GIT_TIMEOUT_SEC
  );

  const scriptLines = [
    'set -e',
    'echo "STEP:prepare"',
    ...buildMountGuardLines(dep.targetPath),
    `if [ ! -d ${qTarget}/.git ]; then echo "NOT_A_GIT_REPO"; exit 10; fi`,
    ...buildSafeDirLines(dep.targetPath),
    `cd ${qTarget}`,
    dep.authMode === 'ssh_key' ? `git -C ${qTarget} remote set-url origin ${qRepo} 2>/dev/null || true` : 'true',
    'PREV_SHA=$(git rev-parse HEAD 2>/dev/null || echo "")',
    'echo "PREV_SHA:$PREV_SHA"',
    'echo "STEP:backup"',
    `mkdir -p ${qKeep}`,
    ...backupPreserve,
    'echo "STEP:fetch"',
    `if [ -f ${qTarget}/.git/shallow ]; then`,
    `  ${fetchShallowCmd} 2>&1`,
    'else',
    `  ${fetchFullCmd} 2>&1`,
    'fi',
    'echo "STEP:checkout"',
    `git -C ${qTarget} checkout -f -B ${qBranch} origin/${qBranch} 2>&1`,
    `git -C ${qTarget} reset --hard origin/${qBranch} 2>&1`,
    'echo "STEP:restore"',
    ...restorePreserve,
    `rm -rf ${qKeep}`,
    'export COMPOSER_ALLOW_SUPERUSER=1',
    postCmdLines.length > 0 ? 'echo "STEP:post"' : 'true',
    ...postCmdLines,
    'echo "STEP:chown"',
    chownLine,
    'echo "STEP:done"',
    `echo "FINAL_SHA:$(git -C ${qTarget} rev-parse HEAD 2>/dev/null || echo '')"`,
    `echo "FINAL_MSG:$(git -C ${qTarget} log -1 --format=%s 2>/dev/null || echo '')"`,
  ];

  const onDeployChunk = createProgressParser(depId, 'deploy', secretList);
  try {
    const res = await sshPool.exec(dep.deviceId, scriptLines.join('\n'), DEPLOY_SSH_TIMEOUT_MS, onDeployChunk);
    const output = normalizeGitOutput(redactSecrets(`${res.stdout}\n${res.stderr}`, secretList));
    const prevSha = (output.match(/PREV_SHA:([a-fA-F0-9]*)/)?.[1] || dep.lastLocalSha || '').trim();
    const durationMs = Date.now() - startMs;

    if (res.code !== 0) {
      const entry = buildHistoryEntry({
        trigger,
        prevSha,
        newSha: prevSha,
        commitMessage: 'Deploy gagal',
        ok: false,
        durationMs,
        output,
      });
      deployStore.patchRuntime(
        depId,
        { status: 'failed', lastError: output.slice(0, 500) },
        entry
      );
      return entry;
    }

    const newSha = (output.match(/FINAL_SHA:([a-fA-F0-9]*)/)?.[1] || '').trim();
    const commitMsg = (output.match(/FINAL_MSG:([^\r\n]*)/)?.[1] || '').trim();
    const entry = buildHistoryEntry({
      trigger,
      prevSha,
      newSha,
      commitMessage: commitMsg || 'Deployed',
      ok: true,
      durationMs,
      output,
    });
    const now = new Date().toISOString();
    deployStore.patchRuntime(
      depId,
      {
        status: 'synced',
        lastCheckedAt: now,
        lastDeployedAt: now,
        lastLocalSha: newSha,
        lastRemoteSha: newSha,
        lastCommitMsg: commitMsg,
        lastError: undefined,
      },
      entry
    );
    return entry;
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : 'Deploy gagal', secretList);
    const entry = buildHistoryEntry({
      trigger,
      prevSha: dep.lastLocalSha || '',
      newSha: dep.lastLocalSha || '',
      commitMessage: 'Error saat deploy',
      ok: false,
      durationMs: Date.now() - startMs,
      output: msg,
    });
    deployStore.patchRuntime(depId, { status: 'failed', lastError: msg.slice(0, 500) }, entry);
    return entry;
  } finally {
    activeLocks.delete(depId);
  }
}

export async function rollbackDeployment(
  depId: string,
  targetShaRaw?: string
): Promise<DeployHistoryEntry> {
  if (activeLocks.has(depId)) {
    throw new Error('Proses deploy untuk repo ini sedang berjalan');
  }
  const dep = deployStore.getRawById(depId);
  if (!dep) throw new Error('Konfigurasi deploy tidak ditemukan');

  let targetSha = targetShaRaw ? assertValidGitSha(targetShaRaw) : '';
  if (!targetSha) {
    const prevSuccess = dep.history.find((h) => h.ok && h.prevSha && h.prevSha !== h.newSha);
    if (!prevSuccess) {
      throw new Error('Tidak ada commit sebelumnya di riwayat untuk rollback');
    }
    targetSha = assertValidGitSha(prevSuccess.prevSha);
  }

  activeLocks.add(depId);
  const startMs = Date.now();
  const token = deployStore.getToken(dep);
  const { prefix, secretList } = buildGitPrefix(dep, token);
  setProgress(depId, {
    action: 'rollback',
    phase: 'prepare',
    message: `Menyiapkan rollback ke ${targetSha.slice(0, 7)}...`,
    percent: 10,
    startedAt: new Date(startMs).toISOString(),
    lastLine: '',
  });
  deployStore.patchRuntime(depId, { status: 'deploying', lastError: undefined });

  const qTarget = shellQuote(dep.targetPath);
  const qRepo = shellQuote(resolveEffectiveRepoUrl(dep));
  const qSha = shellQuote(targetSha);
  const postCmdLines = (dep.postDeployCommands || []).map(
    (c) => `echo ">>> ${c.replace(/"/g, '\\"')}"\n${c}`
  );
  const chownLine = dep.chownUser
    ? `chown -R ${shellQuote(dep.chownUser)} ${qTarget} 2>&1 || true`
    : 'true';
  const fetchShaCmd = wrapGitTimeout(
    `${prefix} -C ${qTarget} fetch --progress --depth 1 origin ${qSha}`,
    ROLLBACK_GIT_TIMEOUT_SEC
  );

  const scriptLines = [
    'set -e',
    'echo "STEP:prepare"',
    ...buildMountGuardLines(dep.targetPath),
    `if [ ! -d ${qTarget}/.git ]; then echo "NOT_A_GIT_REPO"; exit 10; fi`,
    ...buildSafeDirLines(dep.targetPath),
    `cd ${qTarget}`,
    dep.authMode === 'ssh_key' ? `git -C ${qTarget} remote set-url origin ${qRepo} 2>/dev/null || true` : 'true',
    'PREV_SHA=$(git rev-parse HEAD 2>/dev/null || echo "")',
    'echo "PREV_SHA:$PREV_SHA"',
    `if ! git -C ${qTarget} cat-file -e ${qSha}^{commit} 2>/dev/null; then`,
    '  echo "STEP:fetch"',
    `  ${fetchShaCmd} 2>&1`,
    'fi',
    'echo "STEP:checkout"',
    `git -C ${qTarget} reset --hard ${qSha} 2>&1`,
    'export COMPOSER_ALLOW_SUPERUSER=1',
    postCmdLines.length > 0 ? 'echo "STEP:post"' : 'true',
    ...postCmdLines,
    'echo "STEP:chown"',
    chownLine,
    'echo "STEP:done"',
    `echo "FINAL_SHA:$(git -C ${qTarget} rev-parse HEAD 2>/dev/null || echo '')"`,
    `echo "FINAL_MSG:$(git -C ${qTarget} log -1 --format=%s 2>/dev/null || echo '')"`,
  ];

  const onRollbackChunk = createProgressParser(depId, 'rollback', secretList);
  try {
    const res = await sshPool.exec(dep.deviceId, scriptLines.join('\n'), ROLLBACK_SSH_TIMEOUT_MS, onRollbackChunk);
    const output = normalizeGitOutput(redactSecrets(`${res.stdout}\n${res.stderr}`, secretList));
    const prevSha = (output.match(/PREV_SHA:([a-fA-F0-9]*)/)?.[1] || '').trim();
    const durationMs = Date.now() - startMs;

    if (res.code !== 0) {
      const entry = buildHistoryEntry({
        trigger: 'rollback',
        prevSha,
        newSha: prevSha,
        commitMessage: `Rollback ke ${targetSha.slice(0, 7)} gagal`,
        ok: false,
        durationMs,
        output,
      });
      deployStore.patchRuntime(depId, { status: 'failed', lastError: output.slice(0, 500) }, entry);
      return entry;
    }

    const newSha = (output.match(/FINAL_SHA:([a-fA-F0-9]*)/)?.[1] || targetSha).trim();
    const commitMsg = (output.match(/FINAL_MSG:([^\r\n]*)/)?.[1] || '').trim();
    const entry = buildHistoryEntry({
      trigger: 'rollback',
      prevSha,
      newSha,
      commitMessage: `Rollback: ${commitMsg}`,
      ok: true,
      durationMs,
      output,
    });
    const now = new Date().toISOString();
    deployStore.patchRuntime(
      depId,
      {
        status: dep.lastRemoteSha && newSha !== dep.lastRemoteSha ? 'update_available' : 'synced',
        lastDeployedAt: now,
        lastLocalSha: newSha,
        lastCommitMsg: commitMsg,
        lastError: undefined,
      },
      entry
    );
    return entry;
  } finally {
    activeProgress.delete(depId);
    activeLocks.delete(depId);
  }
}

export async function getGitCommits(dep: StoredDeployment): Promise<GitCommitInfo[]> {
  const qTarget = shellQuote(dep.targetPath);
  const cmd = [
    ...buildMountGuardLines(dep.targetPath),
    ...buildSafeDirLines(dep.targetPath),
    `if [ ! -d ${qTarget}/.git ]; then exit 0; fi`,
    `git -C ${qTarget} log -n 15 --format="%H|%h|%an|%ai|%s" 2>/dev/null || true`,
  ].join('\n');

  const res = await sshPool.exec(dep.deviceId, cmd, 12000);
  const commits: GitCommitInfo[] = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('|');
    if (parts.length < 5) continue;
    commits.push({
      sha: parts[0].trim(),
      shortSha: parts[1].trim(),
      author: parts[2].trim(),
      date: parts[3].trim(),
      subject: parts.slice(4).join('|').trim(),
    });
  }
  return commits;
}
