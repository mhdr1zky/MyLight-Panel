import { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  MessageCircle,
  Power,
  PowerOff,
  RefreshCw,
  RotateCcw,
  Route,
  Save,
  Server,
  Settings,
  Trash2,
  UserPlus,
  Users,
  UserX,
  X,
} from 'lucide-react';
import { api, formatBytes } from '../api';
import type {
  FluffyChatBackupList,
  FluffyChatMatrixStatus,
  FluffyChatMatrixUsersResponse,
  FluffyChatReleaseInfo,
  FluffyChatStatusResponse,
} from '../types';

interface FluffyChatModalProps {
  deviceId: string;
  deviceHost: string;
  onClose: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
  onChanged?: () => void;
  onOpenCloudflare?: () => void;
}

type ModalTab = 'setup' | 'matrix' | 'users' | 'backup' | 'routing' | 'config';

export function FluffyChatModal({
  deviceId,
  deviceHost,
  onClose,
  onNotify,
  onChanged,
  onOpenCloudflare,
}: FluffyChatModalProps) {
  const [tab, setTab] = useState<ModalTab>('setup');
  const [status, setStatus] = useState<FluffyChatStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Install & update
  const [installDir, setInstallDir] = useState('/var/www/fluffychat');
  const [port, setPort] = useState(8088);
  const [serverMode, setServerMode] = useState<'standalone' | 'nginx' | 'auto'>('auto');
  const [serverName, setServerName] = useState('_');
  const [checkingPort, setCheckingPort] = useState(false);
  const [portCheck, setPortCheck] = useState<{
    port: number;
    free: boolean;
    usedByCurrentFluffy: boolean;
    process: string | null;
    suggestedPort: number;
  } | null>(null);
  const [releaseInfo, setReleaseInfo] = useState<FluffyChatReleaseInfo | null>(null);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [removeFiles, setRemoveFiles] = useState(false);

  // config.json structured fields
  const [appName, setAppName] = useState('FluffyChat');
  const [defaultHomeserver, setDefaultHomeserver] = useState('matrix.org');
  const [presetHomeserver, setPresetHomeserver] = useState('');
  const [welcomeText, setWelcomeText] = useState('');
  const [privacyUrl, setPrivacyUrl] = useState('');
  const [rawMode, setRawMode] = useState(false);
  const [rawConfigJson, setRawConfigJson] = useState('');

  // Homeserver test result
  const [testingHs, setTestingHs] = useState(false);
  const [hsResult, setHsResult] = useState<{
    ok: boolean;
    resolvedUrl: string;
    wellKnownUsed: boolean;
    latencyMs: number;
    versions?: string[];
    error?: string;
  } | null>(null);

  // Matrix lightweight server (Continuwuity)
  const [matrixStatus, setMatrixStatus] = useState<FluffyChatMatrixStatus | null>(null);
  const [matrixLoading, setMatrixLoading] = useState(false);
  const [mxServerName, setMxServerName] = useState('');
  const [mxHomeserverUrl, setMxHomeserverUrl] = useState('');
  const [mxPort, setMxPort] = useState(6167);
  const [mxAllowReg, setMxAllowReg] = useState(true);
  const [mxRegMode, setMxRegMode] = useState<'off' | 'token' | 'open'>('token');
  const [mxRegToken, setMxRegToken] = useState('');
  const [mxAllowFed, setMxAllowFed] = useState(false);
  const [mxLockPreset, setMxLockPreset] = useState(false);
  const [mxRemoveData, setMxRemoveData] = useState(false);

  // Matrix user management
  const [mxUsersData, setMxUsersData] = useState<FluffyChatMatrixUsersResponse | null>(null);
  const [mxUsersLoading, setMxUsersLoading] = useState(false);
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [mxUserOutput, setMxUserOutput] = useState<string | null>(null);

  // Backup & restore
  const [backups, setBackups] = useState<FluffyChatBackupList | null>(null);
  const [backupsLoading, setBackupsLoading] = useState(false);
  const [backupSchedule, setBackupSchedule] = useState<'off' | 'daily' | 'weekly'>('off');
  const [backupHour, setBackupHour] = useState(3);
  const [backupKeepCount, setBackupKeepCount] = useState(7);

  const applyStatus = (res: FluffyChatStatusResponse) => {
    setStatus(res);
    setInstallDir(res.installDir || '/var/www/fluffychat');
    setPort(res.port || 8088);
    setServerMode(
      res.standaloneInstalled
        ? 'standalone'
        : res.serverMode === 'nginx' && res.nginxInstalled
        ? 'nginx'
        : res.nginxInstalled
        ? 'auto'
        : 'standalone'
    );
    setServerName(res.serverName || '_');
    const c = res.configJson || {};
    setAppName(String(c.applicationName ?? 'FluffyChat'));
    setDefaultHomeserver(String(c.defaultHomeserver ?? 'matrix.org'));
    setPresetHomeserver(String(c.presetHomeserver ?? ''));
    setWelcomeText(String(c.welcomeText ?? ''));
    setPrivacyUrl(String(c.privacyUrl ?? ''));
    setRawConfigJson(res.rawConfigJson || '');
  };

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getFluffyChatStatus(deviceId);
      applyStatus(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat status FluffyChat');
    } finally {
      setLoading(false);
    }
  }, [deviceId, onNotify]);

  const loadMatrixStatus = useCallback(async () => {
    setMatrixLoading(true);
    try {
      const m = await api.getFluffyChatMatrixStatus(deviceId);
      setMatrixStatus(m);
      if (m.config) {
        setMxServerName(m.config.serverName || '');
        setMxPort(m.config.port || 6167);
        const allow = Boolean(m.config.allowRegistration);
        const pubOpen = Boolean(m.config.publicOpen);
        const tok = m.config.registrationToken || '';
        setMxAllowReg(allow);
        setMxRegToken(tok);
        setMxRegMode(!allow ? 'off' : pubOpen ? 'open' : tok ? 'token' : 'open');
        setMxAllowFed(Boolean(m.config.allowFederation));
        setMxHomeserverUrl((prev) => prev || `https://${m.config!.serverName}`);
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat status Matrix server');
    } finally {
      setMatrixLoading(false);
    }
  }, [deviceId, onNotify]);

  const loadBackups = useCallback(async () => {
    setBackupsLoading(true);
    try {
      const res = await api.listFluffyChatBackups(deviceId);
      setBackups(res);
      setBackupSchedule(res.schedule);
      setBackupHour(res.hour);
      setBackupKeepCount(res.keepCount);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat daftar backup');
    } finally {
      setBackupsLoading(false);
    }
  }, [deviceId, onNotify]);

  useEffect(() => {
    void loadStatus();
    void loadMatrixStatus();
  }, [loadStatus, loadMatrixStatus]);

  useEffect(() => {
    if (tab === 'backup') {
      void loadBackups();
    }
  }, [tab, loadBackups]);

  const handleSaveBackupSchedule = async () => {
    setBusy(true);
    try {
      const res = await api.saveFluffyChatBackupSchedule(deviceId, {
        schedule: backupSchedule,
        hour: backupHour,
        keepCount: backupKeepCount,
      });
      onNotify('success', res.output);
      await loadBackups();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan jadwal backup');
    } finally {
      setBusy(false);
    }
  };

  const handleRunBackupNow = async () => {
    setBusy(true);
    try {
      const res = await api.runFluffyChatBackupNow(deviceId, backupKeepCount);
      onNotify('success', res.output);
      await loadBackups();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membuat backup');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteBackup = async (filename: string) => {
    if (!window.confirm(`Hapus file backup ${filename}?`)) return;
    setBusy(true);
    try {
      const res = await api.deleteFluffyChatBackup(deviceId, filename);
      onNotify('success', res.output);
      await loadBackups();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus backup');
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreBackup = async (filename: string) => {
    if (
      !window.confirm(
        `Pulihkan backup ${filename}?\nDatabase Matrix (/var/lib/conduwuit), konfigurasi conduwuit.toml, dan config.json FluffyChat akan ditimpa. Service Matrix akan berhenti sebentar selama proses restore.`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await api.restoreFluffyChatBackup(deviceId, filename);
      onNotify('success', res.output);
      await Promise.all([loadMatrixStatus(), loadStatus(), loadBackups()]);
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memulihkan backup');
    } finally {
      setBusy(false);
    }
  };

  const handleInstallMatrix = async () => {
    if (!mxServerName.trim()) {
      onNotify('error', 'Isi domain / server_name Matrix terlebih dahulu (mis: chat.mhdrizky.my.id)');
      return;
    }
    setBusy(true);
    try {
      const targetUrl = mxHomeserverUrl.trim() || `https://${mxServerName.trim()}`;
      const res = await api.installFluffyChatMatrix(deviceId, {
        serverName: mxServerName.trim(),
        port: mxPort,
        allowRegistration: mxAllowReg,
        registrationToken: mxRegToken.trim() || undefined,
        allowFederation: mxAllowFed,
        pointFluffy: true,
        homeserverUrl: targetUrl,
      });
      if (res.registrationToken) setMxRegToken(res.registrationToken);
      onNotify('success', res.output);
      await Promise.all([loadMatrixStatus(), loadStatus()]);
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memasang server Matrix');
    } finally {
      setBusy(false);
    }
  };

  const handleMatrixService = async (action: 'start' | 'stop' | 'restart') => {
    setBusy(true);
    try {
      const res = await api.fluffyChatMatrixService(deviceId, action);
      onNotify('success', res.output);
      await loadMatrixStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : `Gagal ${action} server Matrix`);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMatrixConfig = async () => {
    const allowRegistration = mxRegMode !== 'off';
    const tokenToSave = mxRegMode === 'token' ? mxRegToken.trim() : '';
    if (mxRegMode === 'token' && !tokenToSave) {
      onNotify('error', 'Isi Token Registrasi atau pilih mode Publik Terbuka / Mati.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.saveFluffyChatMatrixConfig(deviceId, {
        allowRegistration,
        publicOpen: mxRegMode === 'open',
        registrationToken: tokenToSave,
        allowFederation: mxAllowFed,
      });
      onNotify('success', res.output);
      await loadMatrixStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi Matrix');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadMatrixUsers = async () => {
    setMxUsersLoading(true);
    setMxUserOutput(null);
    try {
      const res = await api.listFluffyChatMatrixUsers(deviceId);
      setMxUsersData(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat daftar pengguna');
    } finally {
      setMxUsersLoading(false);
    }
  };

  const handleCreateMatrixUser = async () => {
    const u = newUsername.trim().toLowerCase();
    if (!u || newPassword.length < 6) {
      onNotify('error', 'Isi username dan password (minimal 6 karakter).');
      return;
    }
    setBusy(true);
    setMxUserOutput(null);
    try {
      const res = await api.createFluffyChatMatrixUser(deviceId, {
        username: u,
        password: newPassword,
      });
      setMxUserOutput(res.output);
      setNewUsername('');
      setNewPassword('');
      setMxUsersData((prev) => ({
        serverName: matrixStatus?.config?.serverName || prev?.serverName || '',
        users: res.users,
        raw: res.output,
      }));
      onNotify('success', `Akun ${res.userId} dibuat.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membuat akun Matrix');
    } finally {
      setBusy(false);
    }
  };

  const handleResetMatrixPassword = async (userId: string) => {
    const username = userId.replace(/^@/, '').split(':')[0];
    const custom = window.prompt(
      `Password baru untuk ${userId} (kosongkan agar Continuwuity membuat password acak):`,
      ''
    );
    if (custom === null) return;
    setBusy(true);
    setMxUserOutput(null);
    try {
      const res = await api.resetFluffyChatMatrixPassword(deviceId, {
        username,
        password: custom.trim() || undefined,
      });
      setMxUserOutput(res.output);
      onNotify('success', `Password ${userId} di-reset.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mereset password');
    } finally {
      setBusy(false);
    }
  };

  const handleDeactivateMatrixUser = async (userId: string) => {
    const username = userId.replace(/^@/, '').split(':')[0];
    if (!window.confirm(`Nonaktifkan akun ${userId}? Akun akan dikeluarkan dari semua ruang chat.`)) {
      return;
    }
    setBusy(true);
    setMxUserOutput(null);
    try {
      const res = await api.deactivateFluffyChatMatrixUser(deviceId, username);
      setMxUserOutput(res.output);
      setMxUsersData((prev) => ({
        serverName: matrixStatus?.config?.serverName || prev?.serverName || '',
        users: res.users,
        raw: res.output,
      }));
      onNotify('success', `Akun ${userId} dinonaktifkan.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menonaktifkan akun');
    } finally {
      setBusy(false);
    }
  };

  const randomToken = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const arr = new Uint8Array(16);
    crypto.getRandomValues(arr);
    setMxRegToken(Array.from(arr, (b) => chars[b % chars.length]).join(''));
  };

  const handlePointFluffy = async () => {
    const targetUrl = mxHomeserverUrl.trim() || (mxServerName.trim() ? `https://${mxServerName.trim()}` : '');
    if (!targetUrl) {
      onNotify('error', 'Isi URL Homeserver terlebih dahulu');
      return;
    }
    setBusy(true);
    try {
      const res = await api.pointFluffyChatToMatrix(deviceId, {
        homeserverUrl: targetUrl,
        lockPreset: mxLockPreset,
      });
      onNotify('success', res.output);
      await loadStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengarahkan FluffyChat');
    } finally {
      setBusy(false);
    }
  };

  const handleUninstallMatrix = async () => {
    if (
      !window.confirm(
        mxRemoveData
          ? 'Hapus server Matrix (Continuwuity) beserta SEMUA database & akun chat?'
          : 'Hapus binary/service Matrix (database chat tetap disimpan)?'
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await api.uninstallFluffyChatMatrix(deviceId, mxRemoveData);
      onNotify('success', res.output);
      await loadMatrixStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus server Matrix');
    } finally {
      setBusy(false);
    }
  };

  const copyText = (text: string, label: string) => {
    void navigator.clipboard.writeText(text).then(
      () => onNotify('success', `${label} disalin ke clipboard`),
      () => onNotify('error', `Gagal menyalin ${label}`)
    );
  };

  const handleCheckPort = async (targetPort = port) => {
    setCheckingPort(true);
    try {
      const res = await api.checkFluffyChatPort(deviceId, targetPort);
      setPortCheck(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memeriksa port');
    } finally {
      setCheckingPort(false);
    }
  };

  const handleInstallOrUpdate = async (isUpdate: boolean) => {
    setBusy(true);
    try {
      const res = await api.installFluffyChat(deviceId, {
        installDir: installDir.trim() || '/var/www/fluffychat',
        port,
        serverMode,
        serverName: serverName.trim() || '_',
        applicationName: appName.trim() || 'FluffyChat',
        defaultHomeserver: defaultHomeserver.trim() || 'matrix.org',
        presetHomeserver: presetHomeserver.trim(),
        welcomeText: welcomeText.trim(),
        privacyUrl: privacyUrl.trim(),
        startNow: true,
        isUpdate,
      });
      onNotify('success', res.output);
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : isUpdate
          ? 'Gagal memperbarui FluffyChat Web'
          : 'Gagal menginstall FluffyChat Web'
      );
    } finally {
      setBusy(false);
    }
  };

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const info = await api.checkFluffyChatUpdate(deviceId);
      setReleaseInfo(info);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memeriksa update FluffyChat');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleToggle = async (enable: boolean) => {
    setBusy(true);
    try {
      const res = await api.toggleFluffyChat(deviceId, enable);
      onNotify('success', res.output);
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengubah status FluffyChat');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRouting = async () => {
    setBusy(true);
    try {
      const res = await api.updateFluffyChatRouting(deviceId, {
        installDir,
        port,
        serverMode,
        serverName: serverName.trim() || '_',
        enable: true,
      });
      setPortCheck(null);
      onNotify('success', res.output);
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan routing port');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveConfig = async () => {
    setBusy(true);
    try {
      const payload = rawMode
        ? { installDir, rawConfigJson }
        : {
            installDir,
            config: {
              ...(status?.configJson || {}),
              applicationName: appName.trim() || 'FluffyChat',
              defaultHomeserver: defaultHomeserver.trim() || 'matrix.org',
              presetHomeserver: presetHomeserver.trim(),
              welcomeText: welcomeText.trim(),
              privacyUrl: privacyUrl.trim(),
            },
          };
      const res = await api.saveFluffyChatConfig(deviceId, payload);
      setRawConfigJson(res.rawConfigJson);
      onNotify('success', res.output);
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan config.json');
    } finally {
      setBusy(false);
    }
  };

  const handleTestHomeserver = async () => {
    const target = (presetHomeserver || defaultHomeserver).trim();
    if (!target) {
      onNotify('error', 'Isi Default atau Preset Homeserver terlebih dahulu');
      return;
    }
    setTestingHs(true);
    setHsResult(null);
    try {
      const res = await api.testFluffyChatHomeserver(deviceId, target);
      setHsResult(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengetes homeserver');
    } finally {
      setTestingHs(false);
    }
  };

  const handleUninstall = async () => {
    if (
      !window.confirm(
        removeFiles
          ? `Hapus FluffyChat Web beserta semua file di ${installDir}?`
          : 'Hapus konfigurasi Nginx FluffyChat (file aplikasi tetap disimpan)?'
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await api.uninstallFluffyChat(deviceId, removeFiles);
      onNotify('success', res.output);
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus FluffyChat');
    } finally {
      setBusy(false);
    }
  };

  const localUrl = `http://127.0.0.1:${port}`;
  const lanUrl = `http://${deviceHost}:${port}`;
  const domainUrl =
    serverName && serverName !== '_' ? `http://${serverName.split(/\s+/)[0]}:${port}` : null;
  const openUrl = domainUrl || lanUrl;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2.5 sm:p-4">
      <div className="flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#0f172a] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-violet-500/30 bg-violet-500/10 text-violet-300">
              <MessageCircle className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-100">FluffyChat Web Controller</h3>
              <p className="text-[11px] text-slate-400">
                Install, aktifkan, arahkan port/domain &amp; atur homeserver Matrix (<code>config.json</code>)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {status?.installed && status.siteEnabled && status.nginxActive === 'active' && (
              <a
                href={openUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 text-[11px] font-semibold text-violet-200 hover:bg-violet-500/25"
              >
                <ExternalLink className="h-3 w-3" />
                Buka Web
              </a>
            )}
            <button
              onClick={() => void loadStatus()}
              disabled={loading || busy}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-60"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Status pills */}
        {status && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800/80 bg-slate-950/60 px-4 py-2 text-[10px] sm:px-5">
            <span
              className={`rounded-full border px-2 py-0.5 font-semibold ${
                status.installed
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-slate-700 bg-slate-900 text-slate-400'
              }`}
            >
              {status.installed ? `Terpasang ${status.installedVersion || ''}` : 'Belum Terpasang'}
            </span>
            {status.installed && (
              <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-300">
                Ukuran: {status.diskUsage}
              </span>
            )}
            <span
              className={`rounded-full border px-2 py-0.5 font-semibold ${
                status.standaloneInstalled || !status.nginxInstalled
                  ? 'border-sky-500/30 bg-sky-500/10 text-sky-300'
                  : status.nginxActive === 'active'
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
              }`}
            >
              {status.standaloneInstalled || !status.nginxInstalled
                ? `Standalone: ${status.standaloneActive || 'inactive'}`
                : `Nginx: ${status.nginxActive}`}
            </span>
            <span
              className={`rounded-full border px-2 py-0.5 font-semibold ${
                status.siteEnabled
                  ? 'border-cyan-500/30 bg-cyan-500/10 text-cyan-300'
                  : 'border-slate-700 bg-slate-900 text-slate-400'
              }`}
            >
              {status.siteEnabled ? `Aktif (127.0.0.1:${status.port})` : 'Mati'}
            </span>
            {matrixStatus && (
              <span
                className={`rounded-full border px-2 py-0.5 font-semibold ${
                  matrixStatus.serviceActive === 'active'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-slate-700 bg-slate-900 text-slate-400'
                }`}
              >
                Matrix: {matrixStatus.installed ? matrixStatus.serviceActive : 'belum terpasang'}
                {matrixStatus.serviceActive === 'active' && matrixStatus.memoryBytes > 0
                  ? ` (${formatBytes(matrixStatus.memoryBytes, 0)})`
                  : ''}
              </span>
            )}
          </div>
        )}

        {/* Tabs */}
        <div className="flex gap-1 overflow-x-auto border-b border-slate-800 px-4 pt-2 sm:px-5">
          {(
            [
              { id: 'setup', label: 'Install & Aktivasi', icon: Download },
              { id: 'matrix', label: 'Server Matrix (Ringan)', icon: Server },
              { id: 'users', label: 'Pengguna', icon: Users },
              { id: 'backup', label: 'Backup', icon: Archive },
              { id: 'routing', label: 'Arahkan (Port & Tunnel)', icon: Route },
              { id: 'config', label: 'Atur (Homeserver & JSON)', icon: Settings },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition ${
                tab === id
                  ? 'border-violet-400 text-violet-200'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 text-xs sm:p-5">
          {loading && !status ? (
            <div className="flex items-center justify-center gap-2 py-12 text-slate-400">
              <RefreshCw className="h-4 w-4 animate-spin text-violet-400" />
              Memeriksa status FluffyChat...
            </div>
          ) : tab === 'setup' ? (
            <div className="space-y-4">
              {!status?.installed ? (
                <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                  <p className="text-[11px] leading-relaxed text-slate-300">
                    Mengunduh rilis resmi <strong>FluffyChat Web</strong> langsung dari GitHub (<code>krille-chan/fluffychat</code>) sebagai file statis ringan — <strong>tidak butuh Docker</strong> dan sangat hemat RAM untuk STB/VPS.
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">Folder Instalasi</label>
                      <input
                        value={installDir}
                        onChange={(e) => setInstallDir(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">Port (otomatis dicek bentrok)</label>
                      <div className="flex gap-1.5">
                        <input
                          type="number"
                          min={1}
                          max={65535}
                          value={port}
                          onChange={(e) => {
                            setPort(Number(e.target.value));
                            setPortCheck(null);
                          }}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                        />
                        <button
                          type="button"
                          onClick={() => void handleCheckPort(port)}
                          disabled={checkingPort}
                          className="shrink-0 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/20"
                        >
                          {checkingPort ? 'Cek...' : 'Cek Port'}
                        </button>
                      </div>
                    </div>
                    <div>
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">Default Homeserver Matrix</label>
                      <input
                        value={defaultHomeserver}
                        onChange={(e) => setDefaultHomeserver(e.target.value)}
                        placeholder="matrix.org atau matrix.domain.com"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">Domain (Opsional)</label>
                      <input
                        value={serverName}
                        onChange={(e) => setServerName(e.target.value)}
                        placeholder="_ (semua domain/IP)"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                  </div>
                  {portCheck && (
                    <div
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border p-2.5 text-[11px] ${
                        portCheck.free
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                          : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                      }`}
                    >
                      <span>
                        {portCheck.free
                          ? portCheck.usedByCurrentFluffy
                            ? `Port :${portCheck.port} dipakai FluffyChat saat ini (aman).`
                            : `Port :${portCheck.port} bebas dan siap dipakai!`
                          : `Port :${portCheck.port} bentrok (dipakai oleh "${portCheck.process}").`}
                      </span>
                      {!portCheck.free && portCheck.suggestedPort !== portCheck.port && (
                        <button
                          type="button"
                          onClick={() => {
                            setPort(portCheck.suggestedPort);
                            setPortCheck(null);
                          }}
                          className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-emerald-500"
                        >
                          Pakai :{portCheck.suggestedPort}
                        </button>
                      )}
                    </div>
                  )}
                  {!status?.nginxInstalled && (
                    <div className="rounded-xl border border-sky-500/30 bg-sky-500/10 p-2.5 text-[11px] text-sky-200">
                      Mode <strong>Standalone (Node.js)</strong> otomatis dipakai karena Nginx tidak terpasang — tidak mengganggu Apache/aaPanel dan langsung aktif di <code>127.0.0.1:{port}</code>.
                    </div>
                  )}
                  <button
                    onClick={() => void handleInstallOrUpdate(false)}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                  >
                    {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                    Install FluffyChat Web
                  </button>
                </div>
              ) : (
                <>
                  <div className="grid gap-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4 sm:grid-cols-2">
                    <div className="space-y-1 text-[11px]">
                      <div className="text-slate-400">Folder Instalasi: <code className="text-slate-200">{status.installDir}</code></div>
                      <div className="text-slate-400">Versi Terpasang: <strong className="text-emerald-300">{status.installedVersion || 'tidak diketahui'}</strong></div>
                      <div className="text-slate-400">Konfigurasi Nginx: <code className="text-slate-200">{status.nginxConfigPath || 'belum dibuat'}</code></div>
                    </div>
                    <div className="flex flex-wrap items-center justify-start gap-2 sm:justify-end">
                      {status.siteEnabled ? (
                        <button
                          onClick={() => void handleToggle(false)}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                        >
                          <PowerOff className="h-3.5 w-3.5" />
                          Nonaktifkan
                        </button>
                      ) : (
                        <button
                          onClick={() => void handleToggle(true)}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                        >
                          <Power className="h-3.5 w-3.5" />
                          Aktifkan
                        </button>
                      )}
                      <button
                        onClick={() => void handleCheckUpdate()}
                        disabled={checkingUpdate || busy}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                        Cek Update
                      </button>
                    </div>
                  </div>

                  {releaseInfo && (
                    <div className="space-y-2 rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-3 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          Rilis terbaru: <strong className="text-cyan-200">{releaseInfo.latestVersion}</strong>
                          {releaseInfo.publishedAt && (
                            <span className="ml-2 text-slate-400">
                              ({new Date(releaseInfo.publishedAt).toLocaleDateString()})
                            </span>
                          )}
                        </div>
                        <button
                          onClick={() => void handleInstallOrUpdate(true)}
                          disabled={busy}
                          className="inline-flex items-center gap-1 rounded-lg bg-cyan-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                        >
                          <Download className="h-3 w-3" />
                          Update Sekarang (config.json aman)
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="space-y-2 rounded-xl border border-rose-500/20 bg-rose-500/5 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="flex items-center gap-1.5 text-[11px] text-rose-200">
                        <input
                          type="checkbox"
                          checked={removeFiles}
                          onChange={(e) => setRemoveFiles(e.target.checked)}
                        />
                        Hapus juga file aplikasi di <code>{status.installDir}</code>
                      </label>
                      <button
                        onClick={() => void handleUninstall()}
                        disabled={busy}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Uninstall FluffyChat
                      </button>
                    </div>
                  </div>
                </>
              )}
            </div>
          ) : tab === 'matrix' ? (
            <div className="space-y-4">
              {matrixLoading && !matrixStatus ? (
                <div className="flex items-center justify-center gap-2 py-10 text-slate-400">
                  <RefreshCw className="h-4 w-4 animate-spin text-emerald-400" />
                  Memeriksa server Matrix (Continuwuity)...
                </div>
              ) : !matrixStatus?.installed ? (
                <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                  <p className="text-[11px] leading-relaxed text-slate-300">
                    Pasang <strong>Continuwuity</strong> (server Matrix Rust statis, <strong>~30–50 MB RAM</strong>, tanpa Docker &amp; tanpa PostgreSQL) langsung di server ini. Semua request <code>/_matrix/*</code> otomatis di-proxy lewat server FluffyChat (<strong>1 port saja: :{port}</strong>)!
                  </p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">
                        Server Name Matrix (permanen untuk ID @user:domain)
                      </label>
                      <input
                        value={mxServerName}
                        onChange={(e) => {
                          setMxServerName(e.target.value);
                          setMxHomeserverUrl(e.target.value ? `https://${e.target.value}` : '');
                        }}
                        placeholder="chat.mhdrizky.my.id atau mail.tiger-fish.ts.net"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">
                        Port Internal Matrix (lokal saja)
                      </label>
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={mxPort}
                        onChange={(e) => setMxPort(Number(e.target.value))}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">
                        URL Homeserver untuk FluffyChat (contoh Tailscale Funnel: https://mail.tiger-fish.ts.net/chat)
                      </label>
                      <input
                        value={mxHomeserverUrl}
                        onChange={(e) => setMxHomeserverUrl(e.target.value)}
                        placeholder="https://chat.mhdrizky.my.id"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">
                        Token Registrasi (kosongkan untuk acak otomatis)
                      </label>
                      <input
                        value={mxRegToken}
                        onChange={(e) => setMxRegToken(e.target.value)}
                        placeholder="Otomatis dibuat aman saat install"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-slate-100"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-4 text-[11px] text-slate-300">
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={mxAllowReg}
                        onChange={(e) => setMxAllowReg(e.target.checked)}
                      />
                      Izinkan daftar akun (wajib token)
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={mxAllowFed}
                        onChange={(e) => setMxAllowFed(e.target.checked)}
                      />
                      Federation antar server Matrix (default OFF agar hemat RAM)
                    </label>
                  </div>
                  <button
                    onClick={() => void handleInstallMatrix()}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    {busy ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Server className="h-3.5 w-3.5" />}
                    Install Server Matrix Ringan + Hubungkan FluffyChat
                  </button>
                </div>
              ) : (
                <>
                  <div className="grid gap-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4 sm:grid-cols-2">
                    <div className="space-y-1 text-[11px]">
                      <div className="text-slate-400">
                        Server Name: <code className="text-emerald-300">{matrixStatus.config?.serverName}</code>
                      </div>
                      <div className="text-slate-400">
                        Versi: <strong className="text-slate-200">{matrixStatus.version || '-'}</strong> · Arch: {matrixStatus.arch}
                      </div>
                      <div className="text-slate-400">
                        Port Internal: <code>127.0.0.1:{matrixStatus.config?.port || 6167}</code> · DB: {matrixStatus.diskUsage}
                      </div>
                      {matrixStatus.memoryBytes > 0 && (
                        <div className="text-slate-400">
                          RAM Aktif: <strong className="text-cyan-300">{formatBytes(matrixStatus.memoryBytes)}</strong> (batas 160 MB)
                        </div>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-start gap-2 sm:justify-end">
                      {matrixStatus.serviceActive === 'active' ? (
                        <>
                          <button
                            onClick={() => void handleMatrixService('restart')}
                            disabled={busy}
                            className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                          >
                            Restart
                          </button>
                          <button
                            onClick={() => void handleMatrixService('stop')}
                            disabled={busy}
                            className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                          >
                            Stop
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => void handleMatrixService('start')}
                          disabled={busy}
                          className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                        >
                          Start
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Registration & Federation Settings */}
                  <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="font-bold text-slate-100">Signup Publik &amp; Federation</h4>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                          mxRegMode === 'off'
                            ? 'border-slate-700 bg-slate-900 text-slate-400'
                            : mxRegMode === 'open'
                            ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                            : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                        }`}
                      >
                        {mxRegMode === 'off'
                          ? 'Signup: Mati'
                          : mxRegMode === 'open'
                          ? 'Signup: Publik Terbuka'
                          : 'Signup: Publik + Token'}
                      </span>
                    </div>

                    <div className="grid gap-2 sm:grid-cols-3">
                      {(
                        [
                          { id: 'off', label: 'Mati (Admin saja)', desc: 'Tombol Sign up disembunyikan' },
                          { id: 'token', label: 'Publik + Token', desc: 'Daftar pakai token rahasia' },
                          { id: 'open', label: 'Publik Terbuka', desc: 'Siapa pun daftar tanpa token' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setMxRegMode(opt.id)}
                          className={`rounded-xl border p-2.5 text-left transition ${
                            mxRegMode === opt.id
                              ? 'border-violet-500/60 bg-violet-500/15 text-violet-100'
                              : 'border-slate-800 bg-slate-900/60 text-slate-400 hover:border-slate-700'
                          }`}
                        >
                          <div className="text-[11px] font-semibold">{opt.label}</div>
                          <div className="mt-0.5 text-[10px] opacity-80">{opt.desc}</div>
                        </button>
                      ))}
                    </div>

                    {mxRegMode === 'token' && (
                      <div className="flex items-center gap-2">
                        <input
                          value={mxRegToken}
                          onChange={(e) => setMxRegToken(e.target.value)}
                          placeholder="Token registrasi rahasia"
                          className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-emerald-300"
                        />
                        <button
                          type="button"
                          onClick={randomToken}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[10px] font-semibold text-slate-200 hover:bg-slate-800"
                        >
                          Acak
                        </button>
                        {mxRegToken && (
                          <button
                            type="button"
                            onClick={() => copyText(mxRegToken, 'Registration token')}
                            className="rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-300 hover:bg-slate-800"
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    )}

                    {mxRegMode === 'open' && (
                      <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-2.5 text-[10px] text-amber-200">
                        Mode <strong>Publik Terbuka</strong> mengizinkan siapa saja membuat akun tanpa token. Aktifkan <strong>Publik + Token</strong> atau <strong>Mati</strong> kapan saja jika mulai ada akun spam.
                      </div>
                    )}

                    {mxRegMode !== 'off' && (defaultHomeserver || mxHomeserverUrl) && (
                      <div className="flex items-center gap-2 text-[11px]">
                        <span className="shrink-0 text-slate-400">Link Daftar:</span>
                        <code className="flex-1 truncate rounded border border-slate-700 bg-slate-900 px-2 py-1 text-cyan-300">
                          {`${(defaultHomeserver || mxHomeserverUrl).replace(/\/+$/, '')}${
                            (defaultHomeserver || mxHomeserverUrl).includes('.ts.net') ? '/chat' : ''
                          }/register`}
                        </code>
                        <button
                          type="button"
                          onClick={() =>
                            copyText(
                              `${(defaultHomeserver || mxHomeserverUrl).replace(/\/+$/, '')}${
                                (defaultHomeserver || mxHomeserverUrl).includes('.ts.net') ? '/chat' : ''
                              }/register`,
                              'Link pendaftaran'
                            )
                          }
                          className="rounded border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800"
                        >
                          <Copy className="h-3 w-3" />
                        </button>
                      </div>
                    )}

                    <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
                      <input
                        type="checkbox"
                        checked={mxAllowFed}
                        onChange={(e) => setMxAllowFed(e.target.checked)}
                      />
                      Federation antar server Matrix aktif
                    </label>

                    <div className="flex justify-end">
                      <button
                        onClick={() => void handleSaveMatrixConfig()}
                        disabled={busy}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" /> Simpan Pengaturan Matrix
                      </button>
                    </div>
                  </div>

                  {/* 1-click Point FluffyChat */}
                  <div className="space-y-2.5 rounded-2xl border border-violet-500/30 bg-violet-500/5 p-4">
                    <h4 className="font-bold text-violet-100">Arahkan FluffyChat ke Server Ini</h4>
                    <input
                      value={mxHomeserverUrl}
                      onChange={(e) => setMxHomeserverUrl(e.target.value)}
                      placeholder="https://chat.mhdrizky.my.id atau https://mail.tiger-fish.ts.net/chat"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-slate-100"
                    />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
                        <input
                          type="checkbox"
                          checked={mxLockPreset}
                          onChange={(e) => setMxLockPreset(e.target.checked)}
                        />
                        Kunci login hanya ke server ini (presetHomeserver)
                      </label>
                      <button
                        onClick={() => void handlePointFluffy()}
                        disabled={busy}
                        className="rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                      >
                        Arahkan FluffyChat
                      </button>
                    </div>
                  </div>

                  {/* Uninstall Matrix */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/20 bg-rose-500/5 p-3">
                    <label className="flex items-center gap-1.5 text-[11px] text-rose-200">
                      <input
                        type="checkbox"
                        checked={mxRemoveData}
                        onChange={(e) => setMxRemoveData(e.target.checked)}
                      />
                      Hapus juga database chat <code>/var/lib/conduwuit</code>
                    </label>
                    <button
                      onClick={() => void handleUninstallMatrix()}
                      disabled={busy}
                      className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                    >
                      Uninstall Matrix
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : tab === 'users' ? (
            <div className="space-y-4">
              {!matrixStatus?.installed ? (
                <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-6 text-center text-[11px] text-slate-400">
                  Server Matrix (Continuwuity) belum terpasang. Pasang dulu di tab{' '}
                  <strong>Server Matrix (Ringan)</strong>.
                </div>
              ) : (
                <>
                  {/* Create User */}
                  <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                    <div>
                      <h4 className="font-bold text-slate-100">Buat Akun Matrix (Admin)</h4>
                      <p className="mt-0.5 text-[11px] text-slate-400">
                        Bisa membuat akun kapan saja <strong>meskipun signup publik dimatikan</strong>.
                      </p>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <label className="mb-1 block text-[10px] font-semibold text-slate-400">
                          Username (huruf kecil, tanpa spasi)
                        </label>
                        <input
                          value={newUsername}
                          onChange={(e) =>
                            setNewUsername(e.target.value.toLowerCase().replace(/[^a-z0-9._=-]/g, ''))
                          }
                          placeholder="contoh: budi"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-slate-100"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-[10px] font-semibold text-slate-400">
                          Password (min 6 karakter, tanpa spasi)
                        </label>
                        <input
                          type="password"
                          value={newPassword}
                          onChange={(e) => setNewPassword(e.target.value)}
                          placeholder="Password akun"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-mono text-[10px] text-violet-300">
                        ID: @{newUsername || 'user'}:{matrixStatus.config?.serverName || 'server'}
                      </span>
                      <button
                        onClick={() => void handleCreateMatrixUser()}
                        disabled={busy}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                      >
                        <UserPlus className="h-3.5 w-3.5" /> Buat Akun
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                    Continuwuity tidak menyediakan REST Admin API bawaan, sehingga baca/tambah/reset/nonaktifkan akun menjeda <code>conduwuit.service</code> sebentar (~2–5 detik) lalu otomatis aktif kembali.
                  </div>

                  {mxUserOutput && (
                    <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-xl border border-cyan-500/30 bg-slate-950 p-3 font-mono text-[10px] text-cyan-200">
                      {mxUserOutput}
                    </pre>
                  )}

                  {/* User List */}
                  <div className="space-y-2.5 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="font-bold text-slate-100">
                        Daftar Pengguna Lokal
                        {mxUsersData && (
                          <span className="ml-2 text-[11px] font-normal text-slate-400">
                            ({mxUsersData.users.length} akun)
                          </span>
                        )}
                      </h4>
                      <button
                        onClick={() => void handleLoadMatrixUsers()}
                        disabled={mxUsersLoading || busy}
                        className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3 w-3 ${mxUsersLoading ? 'animate-spin' : ''}`} />
                        {mxUsersData ? 'Refresh Pengguna' : 'Muat Daftar Pengguna'}
                      </button>
                    </div>

                    {!mxUsersData ? (
                      <div className="rounded-xl border border-dashed border-slate-800 py-8 text-center text-[11px] text-slate-500">
                        Klik <strong>Muat Daftar Pengguna</strong> untuk membaca akun dari database Matrix.
                      </div>
                    ) : mxUsersData.users.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-slate-800 py-8 text-center text-[11px] text-slate-500">
                        Belum ada akun terdaftar. Buat akun pertama di form atas atau lewat halaman <code>/register</code>.
                      </div>
                    ) : (
                      <div className="divide-y divide-slate-800/80 overflow-hidden rounded-xl border border-slate-800">
                        {mxUsersData.users.map((userId) => (
                          <div
                            key={userId}
                            className="flex flex-wrap items-center justify-between gap-2 bg-slate-900/40 px-3 py-2.5 text-[11px]"
                          >
                            <code className="font-semibold text-emerald-300">{userId}</code>
                            <div className="flex items-center gap-1.5">
                              <button
                                onClick={() => void handleResetMatrixPassword(userId)}
                                disabled={busy}
                                className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                              >
                                <KeyRound className="h-3 w-3" /> Reset Password
                              </button>
                              <button
                                onClick={() => void handleDeactivateMatrixUser(userId)}
                                disabled={busy}
                                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                              >
                                <UserX className="h-3 w-3" /> Nonaktifkan
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          ) : tab === 'backup' ? (
            <div className="space-y-4">
              <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="font-bold text-slate-100">Jadwal Backup Rutin</h4>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Mencadangkan database Matrix (<code>/var/lib/conduwuit</code>),{' '}
                      <code>conduwuit.toml</code>, dan <code>config.json</code> FluffyChat ke{' '}
                      <code>{backups?.backupDir || '/var/backups/fluffychat'}</code>.
                    </p>
                  </div>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                      backups?.schedule && backups.schedule !== 'off'
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                        : 'border-slate-700 bg-slate-900 text-slate-400'
                    }`}
                  >
                    {backups?.schedule === 'daily'
                      ? `Harian ${String(backups.hour).padStart(2, '0')}:00`
                      : backups?.schedule === 'weekly'
                      ? `Mingguan (Minggu ${String(backups.hour).padStart(2, '0')}:00)`
                      : 'Jadwal Mati'}
                  </span>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold text-slate-400">
                      Frekuensi
                    </label>
                    <select
                      value={backupSchedule}
                      onChange={(e) =>
                        setBackupSchedule(e.target.value as 'off' | 'daily' | 'weekly')
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                    >
                      <option value="off">Mati</option>
                      <option value="daily">Harian</option>
                      <option value="weekly">Mingguan (Minggu)</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold text-slate-400">
                      Jam (0–23)
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={23}
                      value={backupHour}
                      onChange={(e) => setBackupHour(Math.max(0, Math.min(23, Number(e.target.value) || 0)))}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold text-slate-400">
                      Simpan Terbaru (1–60)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={60}
                      value={backupKeepCount}
                      onChange={(e) =>
                        setBackupKeepCount(Math.max(1, Math.min(60, Number(e.target.value) || 1)))
                      }
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                </div>

                <div className="rounded-xl border border-amber-500/25 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                  Saat backup/restore berjalan, <code>conduwuit.service</code> akan{' '}
                  <strong>dijeda sebentar (~1–3 detik)</strong> agar snapshot database RocksDB konsisten
                  dan tidak korup, lalu otomatis dijalankan kembali.
                </div>

                <div className="flex flex-wrap items-center justify-end gap-2">
                  <button
                    onClick={() => void handleRunBackupNow()}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                  >
                    {busy ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Archive className="h-3.5 w-3.5" />
                    )}
                    Backup Sekarang
                  </button>
                  <button
                    onClick={() => void handleSaveBackupSchedule()}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Simpan Jadwal
                  </button>
                </div>
              </div>

              <div className="space-y-2.5 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-bold text-slate-100">
                    Daftar Arsip Backup
                    {backups && (
                      <span className="ml-2 text-[11px] font-normal text-slate-400">
                        ({backups.items.length} file · total {formatBytes(backups.totalBytes)})
                      </span>
                    )}
                  </h4>
                  <button
                    onClick={() => void loadBackups()}
                    disabled={backupsLoading || busy}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[10px] font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3 w-3 ${backupsLoading ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                </div>

                {backupsLoading && !backups ? (
                  <div className="flex items-center justify-center gap-2 py-8 text-slate-400">
                    <RefreshCw className="h-4 w-4 animate-spin text-violet-400" />
                    Memuat daftar backup...
                  </div>
                ) : !backups || backups.items.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-800 py-8 text-center text-[11px] text-slate-500">
                    Belum ada file backup. Klik <strong>Backup Sekarang</strong> atau aktifkan jadwal rutin di atas.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/80 overflow-hidden rounded-xl border border-slate-800">
                    {backups.items.map((item) => (
                      <div
                        key={item.filename}
                        className="flex flex-wrap items-center justify-between gap-2 bg-slate-900/40 px-3 py-2.5 text-[11px]"
                      >
                        <div className="min-w-0">
                          <div className="truncate font-mono font-semibold text-slate-200">
                            {item.filename}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {formatBytes(item.sizeBytes)}
                            {item.createdAt ? ` · ${item.createdAt.replace('T', ' ')}` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => void handleRestoreBackup(item.filename)}
                            disabled={busy}
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Restore
                          </button>
                          <button
                            onClick={() => void handleDeleteBackup(item.filename)}
                            disabled={busy}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[10px] font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                          >
                            <Trash2 className="h-3 w-3" />
                            Hapus
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ) : tab === 'routing' ? (
            <div className="space-y-4">
              <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                <h4 className="font-bold text-slate-100">Atur Port &amp; Server FluffyChat</h4>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold text-slate-400">Port Listen</label>
                    <div className="flex gap-1.5">
                      <input
                        type="number"
                        min={1}
                        max={65535}
                        value={port}
                        onChange={(e) => {
                          setPort(Number(e.target.value));
                          setPortCheck(null);
                        }}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                      />
                      <button
                        type="button"
                        onClick={() => void handleCheckPort(port)}
                        disabled={checkingPort}
                        className="shrink-0 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/20"
                      >
                        {checkingPort ? 'Cek...' : 'Cek Port'}
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold text-slate-400">Mode Web Server</label>
                    <select
                      value={serverMode}
                      onChange={(e) => setServerMode(e.target.value as 'standalone' | 'nginx' | 'auto')}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                    >
                      <option value="standalone">Standalone (Node.js — tanpa Nginx, aman Apache/aaPanel)</option>
                      {status?.nginxInstalled && <option value="nginx">Nginx Vhost</option>}
                    </select>
                  </div>
                </div>
                {serverMode === 'nginx' && (
                  <div>
                    <label className="mb-1 block text-[10px] font-semibold text-slate-400">Domain (server_name)</label>
                    <input
                      value={serverName}
                      onChange={(e) => setServerName(e.target.value)}
                      placeholder="chat.domainanda.com atau _"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                    />
                  </div>
                )}
                {portCheck && (
                  <div
                    className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border p-2.5 text-[11px] ${
                      portCheck.free
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                        : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                    }`}
                  >
                    <span>
                      {portCheck.free
                        ? portCheck.usedByCurrentFluffy
                          ? `Port :${portCheck.port} dipakai FluffyChat saat ini (aman).`
                          : `Port :${portCheck.port} bebas dan siap dipakai!`
                        : `Port :${portCheck.port} bentrok (dipakai oleh "${portCheck.process}").`}
                    </span>
                    {!portCheck.free && portCheck.suggestedPort !== portCheck.port && (
                      <button
                        type="button"
                        onClick={() => {
                          setPort(portCheck.suggestedPort);
                          setPortCheck(null);
                        }}
                        className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-emerald-500"
                      >
                        Pakai :{portCheck.suggestedPort}
                      </button>
                    )}
                  </div>
                )}
                <div className="flex justify-end">
                  <button
                    onClick={() => void handleSaveRouting()}
                    disabled={busy || !status?.installed}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                  >
                    <Save className="h-3.5 w-3.5" />
                    Terapkan Port &amp; Aktifkan
                  </button>
                </div>
              </div>

              <div className="space-y-2.5 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                <h4 className="font-bold text-slate-100">Arahkan ke Cloudflare Tunnel / Tailscale</h4>
                <div className="space-y-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <span className="w-28 shrink-0 text-slate-400">Target Tunnel:</span>
                    <code className="flex-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-cyan-300">
                      {localUrl}
                    </code>
                    <button
                      onClick={() => copyText(localUrl, 'URL lokal')}
                      className="rounded border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="w-28 shrink-0 text-slate-400">Akses LAN:</span>
                    <code className="flex-1 rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-emerald-300">
                      {lanUrl}
                    </code>
                    <button
                      onClick={() => copyText(lanUrl, 'URL LAN')}
                      className="rounded border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800"
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                  </div>
                </div>
                {onOpenCloudflare && (
                  <button
                    onClick={onOpenCloudflare}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-orange-500/40 bg-orange-500/10 px-3 py-1.5 text-xs font-semibold text-orange-200 hover:bg-orange-500/20"
                  >
                    <Cloud className="h-3.5 w-3.5" />
                    Buka Cloudflare Tunnel Controller untuk Arahkan Domain
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="font-bold text-slate-100">Konfigurasi <code>config.json</code> FluffyChat</h4>
                <div className="flex gap-1 rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-[10px]">
                  <button
                    onClick={() => setRawMode(false)}
                    className={`rounded px-2 py-0.5 font-semibold ${
                      !rawMode ? 'bg-violet-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    Form
                  </button>
                  <button
                    onClick={() => setRawMode(true)}
                    className={`rounded px-2 py-0.5 font-semibold ${
                      rawMode ? 'bg-violet-600 text-white' : 'text-slate-400'
                    }`}
                  >
                    JSON Raw
                  </button>
                </div>
              </div>

              {!rawMode ? (
                <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">Nama Aplikasi (applicationName)</label>
                      <input
                        value={appName}
                        onChange={(e) => setAppName(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">Default Homeserver (saran login)</label>
                      <input
                        value={defaultHomeserver}
                        onChange={(e) => setDefaultHomeserver(e.target.value)}
                        placeholder="matrix.org"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">
                        Preset Homeserver (opsional — kunci pengguna hanya ke server ini)
                      </label>
                      <input
                        value={presetHomeserver}
                        onChange={(e) => setPresetHomeserver(e.target.value)}
                        placeholder="Kosongkan agar user bebas memilih homeserver, atau isi mis. matrix.domainanda.com"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">Teks Sambutan (welcomeText)</label>
                      <input
                        value={welcomeText}
                        onChange={(e) => setWelcomeText(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-[10px] font-semibold text-slate-400">Privacy URL (opsional)</label>
                      <input
                        value={privacyUrl}
                        onChange={(e) => setPrivacyUrl(e.target.value)}
                        placeholder="https://..."
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      onClick={() => void handleTestHomeserver()}
                      disabled={testingHs}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-3 py-1.5 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${testingHs ? 'animate-spin' : ''}`} />
                      Tes Koneksi Homeserver Matrix
                    </button>
                  </div>

                  {hsResult && (
                    <div
                      className={`rounded-xl border p-2.5 text-[11px] ${
                        hsResult.ok
                          ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                          : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
                      }`}
                    >
                      {hsResult.ok ? (
                        <div className="flex items-start gap-2">
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          <div>
                            Terhubung ke <code>{hsResult.resolvedUrl}</code> ({hsResult.latencyMs} ms
                            {hsResult.wellKnownUsed ? ', via .well-known' : ''})
                            {hsResult.versions?.length ? ` — Matrix ${hsResult.versions.join(', ')}` : ''}
                          </div>
                        </div>
                      ) : (
                        <div>Gagal: {hsResult.error}</div>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <textarea
                  value={rawConfigJson}
                  onChange={(e) => setRawConfigJson(e.target.value)}
                  rows={12}
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 p-3 font-mono text-[11px] text-emerald-200 outline-none focus:border-violet-500"
                />
              )}

              <div className="flex justify-end">
                <button
                  onClick={() => void handleSaveConfig()}
                  disabled={busy || !status?.installed}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-violet-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-violet-500 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  Simpan config.json
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
