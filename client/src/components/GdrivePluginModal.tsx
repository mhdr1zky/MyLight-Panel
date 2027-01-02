import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  CloudUpload,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  HardDriveDownload,
  KeyRound,
  Link2,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { api, formatBytes } from '../api';
import type {
  GdriveFileItem,
  GdrivePluginStatus,
  GdriveQuota,
} from '../types';

interface GdrivePluginModalProps {
  deviceId: string;
  onClose: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
  onChanged: () => void;
}

type ModalTab = 'accounts' | 'backups' | 'files';
type LoginMethod = 'rclone_web' | 'oauth_direct';

export function GdrivePluginModal({
  deviceId,
  onClose,
  onNotify,
  onChanged,
}: GdrivePluginModalProps) {
  const [tab, setTab] = useState<ModalTab>('accounts');
  const [status, setStatus] = useState<GdrivePluginStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Quota cache per remote
  const [quotas, setQuotas] = useState<Record<string, GdriveQuota | null>>({});

  // Web login state
  const [loginMethod, setLoginMethod] = useState<LoginMethod>('rclone_web');
  const [remoteName, setRemoteName] = useState('gdrive');
  const [rcloneSession, setRcloneSession] = useState<{
    remoteName: string;
    googleAuthUrl: string | null;
    localAuthUrl: string | null;
  } | null>(null);
  const [callbackInput, setCallbackInput] = useState('');

  // Direct OAuth config form
  const [oauthClientId, setOauthClientId] = useState('');
  const [oauthClientSecret, setOauthClientSecret] = useState('');
  const [oauthFolder, setOauthFolder] = useState('MyLight-Backups');
  const [oauthState, setOauthState] = useState<string | null>(null);
  const pollRef = useRef<number | null>(null);

  // Quick backup schedule state
  const [targets, setTargets] = useState<{ databases: string[]; sourcePaths: string[] }>({
    databases: [],
    sourcePaths: [],
  });
  const [bkpName, setBkpName] = useState('Backup GDrive Harian');
  const [bkpRemote, setBkpRemote] = useState('');
  const [bkpFolder, setBkpFolder] = useState('MyLight-Backups');
  const [bkpSchedule, setBkpSchedule] = useState<'daily' | 'weekly'>('daily');
  const [bkpHour, setBkpHour] = useState(2);
  const [bkpKeep, setBkpKeep] = useState(7);
  const [bkpIncludeDbs, setBkpIncludeDbs] = useState(true);
  const [bkpDbs, setBkpDbs] = useState('');
  const [bkpSources, setBkpSources] = useState('');
  const [bkpExcludes, setBkpExcludes] = useState('node_modules, .git, *.log');
  const [bkpNginx, setBkpNginx] = useState(true);

  // Files browser state
  const [browseRemote, setBrowseRemote] = useState('');
  const [browseFolder, setBrowseFolder] = useState('MyLight-Backups');
  const [files, setFiles] = useState<GdriveFileItem[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);

  const stopPolling = () => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopPolling();
  }, []);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const [sRes, tRes] = await Promise.all([
        api.getGdriveStatus(deviceId),
        api.getBackupTargets(deviceId).catch(() => ({
          rcloneInstalled: false,
          rcloneRemotes: [],
          mounts: [],
          databases: [],
          sourcePaths: [],
        })),
      ]);
      setStatus(sRes);
      setTargets({ databases: tRes.databases || [], sourcePaths: tRes.sourcePaths || [] });
      setOauthClientId((cur) => cur || sRes.oauth.clientId || '');
      setOauthFolder((cur) => (cur ? cur : sRes.defaultFolder || 'MyLight-Backups'));
      setBkpFolder((cur) => (cur ? cur : sRes.defaultFolder || 'MyLight-Backups'));
      setBrowseFolder((cur) => (cur ? cur : sRes.defaultFolder || 'MyLight-Backups'));
      const firstRemote = sRes.remotes[0]?.name || '';
      setBkpRemote((cur) =>
        cur && sRes.remotes.some((r) => r.name === cur) ? cur : firstRemote
      );
      setBrowseRemote((cur) =>
        cur && sRes.remotes.some((r) => r.name === cur) ? cur : firstRemote
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat status Google Drive');
    } finally {
      setLoading(false);
    }
  }, [deviceId, onNotify]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  // Listen for OAuth popup postMessage
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        ok?: boolean;
        remoteName?: string;
        email?: string;
        error?: string;
      };
      if (!data || data.type !== 'mylight-gdrive-oauth') return;
      stopPolling();
      setOauthState(null);
      if (data.ok) {
        onNotify(
          'success',
          `Google Drive "${data.remoteName}"${data.email ? ` (${data.email})` : ''} terhubung!`
        );
        onChanged();
        void loadStatus();
      } else {
        onNotify('error', data.error || 'Login Google OAuth gagal');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [loadStatus, onChanged, onNotify]);

  const handleInstallRclone = async () => {
    setBusy(true);
    try {
      const res = await api.installGdriveRclone(deviceId);
      onNotify('success', `rclone terpasang: ${res.output}`);
      onChanged();
      await loadStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menginstall rclone');
    } finally {
      setBusy(false);
    }
  };

  const handleStartRcloneLogin = async () => {
    setBusy(true);
    setCallbackInput('');
    try {
      const res = await api.startGdriveRcloneLogin(deviceId, remoteName.trim() || 'gdrive');
      setRcloneSession({
        remoteName: res.remoteName,
        googleAuthUrl: res.googleAuthUrl,
        localAuthUrl: res.localAuthUrl,
      });
      const openUrl = res.googleAuthUrl || res.localAuthUrl;
      if (openUrl) {
        window.open(openUrl, '_blank', 'noopener,noreferrer');
      }
      onNotify(
        'success',
        'Sesi login Google dibuka. Setelah menyetujui akses, tempel URL redirect (127.0.0.1:53682) jika browser tidak otomatis kembali ke STB.'
      );
      stopPolling();
      pollRef.current = window.setInterval(() => {
        void api
          .pollGdriveRcloneLogin(deviceId)
          .then((p) => {
            if (p.status === 'done') {
              stopPolling();
              setRcloneSession(null);
              if (p.quota && p.remoteName) {
                setQuotas((prev) => ({ ...prev, [p.remoteName!]: p.quota || null }));
              }
              onNotify('success', `Google Drive "${p.remoteName}" berhasil terhubung!`);
              onChanged();
              void loadStatus();
            } else if (p.status === 'error') {
              stopPolling();
              onNotify('error', p.error || 'Gagal membaca token rclone');
            }
          })
          .catch(() => undefined);
      }, 3000);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memulai Login Web Cepat');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteRcloneLogin = async () => {
    if (!rcloneSession || !callbackInput.trim()) return;
    setBusy(true);
    try {
      const res = await api.completeGdriveRcloneLogin(deviceId, {
        remoteName: rcloneSession.remoteName,
        callbackUrl: callbackInput.trim(),
      });
      stopPolling();
      setRcloneSession(null);
      setCallbackInput('');
      setQuotas((prev) => ({ ...prev, [res.remoteName]: res.quota }));
      onNotify('success', `Google Drive "${res.remoteName}" berhasil terhubung!`);
      onChanged();
      await loadStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyelesaikan login Google');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelRcloneLogin = async () => {
    stopPolling();
    setBusy(true);
    try {
      await api.cancelGdriveRcloneLogin(deviceId);
      setRcloneSession(null);
      setCallbackInput('');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveOauthConfig = async () => {
    setBusy(true);
    try {
      await api.saveGdriveOauthConfig(deviceId, {
        clientId: oauthClientId.trim(),
        clientSecret: oauthClientSecret.trim() || undefined,
        defaultFolder: oauthFolder.trim() || 'MyLight-Backups',
      });
      setOauthClientSecret('');
      onNotify('success', 'Konfigurasi Google OAuth disimpan (Secret terenkripsi)');
      await loadStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan konfigurasi OAuth');
    } finally {
      setBusy(false);
    }
  };

  const handleStartDirectOauth = async () => {
    setBusy(true);
    try {
      const res = await api.startGdriveOauth(deviceId, remoteName.trim() || 'gdrive');
      setOauthState(res.state);
      const popup = window.open(
        res.authUrl,
        'mylight_gdrive_oauth',
        'width=540,height=680,menubar=no,toolbar=no,status=no'
      );
      if (!popup) {
        onNotify('error', 'Popup diblokir browser. Izinkan popup atau buka link secara manual.');
      }
      stopPolling();
      pollRef.current = window.setInterval(() => {
        void api
          .pollGdriveOauthSession(deviceId, res.state)
          .then((p) => {
            if (p.status === 'done') {
              stopPolling();
              setOauthState(null);
              onNotify(
                'success',
                `Google Drive "${p.remoteName}"${p.email ? ` (${p.email})` : ''} terhubung!`
              );
              onChanged();
              void loadStatus();
            } else if (p.status === 'error') {
              stopPolling();
              setOauthState(null);
              onNotify('error', p.error || 'Login OAuth Google gagal');
            } else if (p.status === 'expired') {
              stopPolling();
              setOauthState(null);
            }
          })
          .catch(() => undefined);
      }, 2500);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memulai OAuth Google');
    } finally {
      setBusy(false);
    }
  };

  const handleTestRemote = async (name: string) => {
    setBusy(true);
    try {
      const res = await api.testGdriveRemote(deviceId, name);
      setQuotas((prev) => ({ ...prev, [name]: res.quota }));
      onNotify(
        'success',
        res.quota
          ? `${name}: OK (${formatBytes(res.quota.used)} / ${formatBytes(res.quota.total)})`
          : `${name}: koneksi OK`
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : `Gagal menguji ${name}`);
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteRemote = async (name: string) => {
    if (!window.confirm(`Hapus remote Google Drive "${name}" dari rclone STB?`)) return;
    setBusy(true);
    try {
      await api.deleteGdriveRemote(deviceId, name);
      onNotify('success', `Remote "${name}" dihapus`);
      onChanged();
      await loadStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : `Gagal menghapus ${name}`);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateQuickBackup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bkpRemote) {
      onNotify('error', 'Hubungkan akun Google Drive terlebih dahulu');
      return;
    }
    setBusy(true);
    try {
      const cleanFolder = bkpFolder.trim().replace(/^\/+|\/+$/g, '') || 'MyLight-Backups';
      await api.createBackup(deviceId, {
        name: bkpName.trim() || 'Backup GDrive',
        enabled: true,
        schedule: bkpSchedule,
        hour: bkpHour,
        minute: 0,
        includeDatabases: bkpIncludeDbs,
        databases: bkpDbs
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        includeSourcePaths: bkpSources
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean),
        excludePatterns: bkpExcludes
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        includeNginx: bkpNginx,
        rcloneRemote: `${bkpRemote}:${cleanFolder}`,
        keepLast: bkpKeep,
      });
      onNotify('success', `Jadwal backup ke ${bkpRemote}:${cleanFolder} disimpan`);
      onChanged();
      await loadStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membuat jadwal backup');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadFiles = useCallback(async () => {
    if (!browseRemote) return;
    setFilesLoading(true);
    try {
      const res = await api.listGdriveFiles(
        deviceId,
        browseRemote,
        browseFolder.trim() || 'MyLight-Backups'
      );
      setFiles(res.files);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membaca file Google Drive');
    } finally {
      setFilesLoading(false);
    }
  }, [browseFolder, browseRemote, deviceId, onNotify]);

  useEffect(() => {
    if (tab === 'files' && browseRemote) {
      void handleLoadFiles();
    }
  }, [tab, browseRemote, handleLoadFiles]);

  const copyText = (text: string, label: string) => {
    navigator.clipboard.writeText(text).then(
      () => onNotify('success', `${label} disalin`),
      () => onNotify('error', 'Gagal menyalin')
    );
  };

  const driveBackups = (status?.backups || []).filter((b) =>
    Boolean(b.rcloneRemote && status?.remotes.some((r) => b.rcloneRemote!.startsWith(`${r.name}:`)))
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4">
      <div className="flex max-h-[92dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#0f172a] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="rounded-xl bg-sky-500/15 p-2 text-sky-400">
              <CloudUpload className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-100">Google Drive Cloud Backup</h2>
              <p className="text-[11px] text-slate-400">
                Login Web ke Google Drive &amp; backup berkala database + source code via rclone.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void loadStatus()}
              disabled={loading || busy}
              className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
              title="Refresh"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="flex flex-wrap gap-2 border-b border-slate-800 px-5 py-2.5">
          {[
            { id: 'accounts' as ModalTab, label: 'Akun & Login Web', icon: Link2 },
            {
              id: 'backups' as ModalTab,
              label: `Backup Berkala (${driveBackups.length})`,
              icon: HardDriveDownload,
            },
            { id: 'files' as ModalTab, label: 'File di Drive', icon: FolderOpen },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                  tab === t.id
                    ? 'bg-sky-500/15 text-sky-300 ring-1 ring-inset ring-sky-500/30'
                    : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {loading && !status ? (
            <div className="py-10 text-center text-xs text-slate-400">
              Membaca status rclone &amp; Google Drive...
            </div>
          ) : tab === 'accounts' ? (
            <>
              {/* rclone status */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/60 p-3.5 text-xs">
                <div>
                  <div className="font-semibold text-slate-200">
                    rclone Engine:{' '}
                    {status?.rcloneInstalled ? (
                      <span className="text-emerald-400">
                        Terpasang ({status.rcloneVersion || 'ready'})
                      </span>
                    ) : (
                      <span className="text-amber-400">Belum terpasang</span>
                    )}
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {status?.remotes.length || 0} akun Google Drive terhubung di STB.
                  </div>
                </div>
                {!status?.rcloneInstalled && (
                  <button
                    onClick={() => void handleInstallRclone()}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Install rclone (1-Klik)
                  </button>
                )}
              </div>

              {/* Connected remotes */}
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-200">
                  Akun Google Drive Terhubung
                </div>
                {(status?.remotes.length || 0) === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-700 bg-slate-900/40 p-4 text-center text-xs text-slate-400">
                    Belum ada akun Google Drive terhubung. Gunakan form Login Web di bawah ini.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {status!.remotes.map((rem) => {
                      const q = quotas[rem.name];
                      return (
                        <div
                          key={rem.name}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/70 px-3.5 py-2.5"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-xs font-bold text-sky-300">
                                {rem.name}:
                              </span>
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                                {rem.authMode === 'oauth_direct'
                                  ? 'OAuth Langsung'
                                  : rem.authMode === 'rclone_web'
                                    ? 'rclone Web'
                                    : 'Terdeteksi'}
                              </span>
                              {rem.email && (
                                <span className="truncate text-[11px] text-slate-300">
                                  {rem.email}
                                </span>
                              )}
                            </div>
                            {q && (
                              <div className="mt-1 text-[11px] text-slate-400">
                                Terpakai {formatBytes(q.used)} / {formatBytes(q.total)} (sisa{' '}
                                <span className="text-emerald-300">{formatBytes(q.free)}</span>)
                              </div>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              onClick={() => void handleTestRemote(rem.name)}
                              disabled={busy}
                              className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700"
                            >
                              Tes &amp; Kuota
                            </button>
                            <button
                              onClick={() => void handleDeleteRemote(rem.name)}
                              disabled={busy}
                              className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                              title="Hapus remote"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Connect new account via Web Login */}
              {status?.rcloneInstalled && (
                <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-xs font-bold text-slate-100">
                      Hubungkan Akun Google Drive (Login Web)
                    </div>
                    <div className="flex gap-1 rounded-lg bg-slate-950 p-0.5 text-[11px]">
                      <button
                        onClick={() => setLoginMethod('rclone_web')}
                        className={`rounded-md px-2.5 py-1 font-semibold ${
                          loginMethod === 'rclone_web'
                            ? 'bg-sky-600 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        Login Cepat (Tanpa Setup)
                      </button>
                      <button
                        onClick={() => setLoginMethod('oauth_direct')}
                        className={`rounded-md px-2.5 py-1 font-semibold ${
                          loginMethod === 'oauth_direct'
                            ? 'bg-sky-600 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        OAuth Langsung (App Sendiri)
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] text-slate-400">
                      Nama Remote Baru
                    </label>
                    <input
                      value={remoteName}
                      onChange={(e) => setRemoteName(e.target.value)}
                      placeholder="gdrive"
                      className="w-full max-w-xs rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100"
                    />
                  </div>

                  {loginMethod === 'rclone_web' ? (
                    <div className="space-y-3 text-xs text-slate-300">
                      <p className="text-[11px] text-slate-400">
                        Tidak perlu membuat project Google Cloud. Klik tombol di bawah untuk membuka
                        halaman login Google. Setelah klik <em>Izinkan</em>, browser akan mengarah
                        ke <code>http://127.0.0.1:53682/?...</code> — jika muncul halaman tidak bisa
                        dibuka (karena STB headless/remote), cukup <strong>salin URL lengkap</strong>{' '}
                        dari address bar browser lalu tempel di kolom di bawah.
                      </p>

                      {!rcloneSession ? (
                        <button
                          onClick={() => void handleStartRcloneLogin()}
                          disabled={busy || !remoteName.trim()}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Login Google Drive via Web
                        </button>
                      ) : (
                        <div className="space-y-2.5 rounded-lg border border-sky-500/30 bg-sky-500/10 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-sky-200">
                              Menunggu otorisasi Google untuk remote{' '}
                              <code>{rcloneSession.remoteName}</code>...
                            </span>
                            <button
                              onClick={() => void handleCancelRcloneLogin()}
                              className="text-[11px] text-rose-300 hover:underline"
                            >
                              Batalkan
                            </button>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {(rcloneSession.googleAuthUrl || rcloneSession.localAuthUrl) && (
                              <a
                                href={rcloneSession.googleAuthUrl || rcloneSession.localAuthUrl || '#'}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-sky-500"
                              >
                                <ExternalLink className="h-3 w-3" />
                                Buka Ulang Link Login Google
                              </a>
                            )}
                          </div>
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <input
                              value={callbackInput}
                              onChange={(e) => setCallbackInput(e.target.value)}
                              placeholder="Tempel URL hasil redirect: http://127.0.0.1:53682/?state=...&code=..."
                              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-[11px] text-slate-100"
                            />
                            <button
                              onClick={() => void handleCompleteRcloneLogin()}
                              disabled={busy || !callbackInput.trim()}
                              className="inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Simpan &amp; Hubungkan
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3 text-xs">
                      <p className="text-[11px] text-slate-400">
                        Gunakan Client ID &amp; Secret OAuth 2.0 milik sendiri (Google Cloud Console
                        → APIs &amp; Services → Credentials → Web Application) agar popup login
                        langsung tersimpan otomatis tanpa copy-paste URL.
                      </p>
                      <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5">
                        <div className="text-[10px] text-slate-500">
                          Authorized Redirect URI (daftarkan di Google Cloud):
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2">
                          <code className="truncate font-mono text-[11px] text-sky-300">
                            {status.oauth.redirectUri}
                          </code>
                          <button
                            onClick={() => copyText(status.oauth.redirectUri, 'Redirect URI')}
                            className="shrink-0 rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[10px] text-slate-200 hover:bg-slate-700"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-[11px] text-slate-400">
                            Google Client ID
                          </label>
                          <input
                            value={oauthClientId}
                            onChange={(e) => setOauthClientId(e.target.value)}
                            placeholder="123456.apps.googleusercontent.com"
                            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-[11px] text-slate-100"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] text-slate-400">
                            Google Client Secret{' '}
                            {status.oauth.hasClientSecret && (
                              <span className="text-emerald-400">(tersimpan)</span>
                            )}
                          </label>
                          <input
                            type="password"
                            value={oauthClientSecret}
                            onChange={(e) => setOauthClientSecret(e.target.value)}
                            placeholder="GOCSPX-..."
                            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-[11px] text-slate-100"
                          />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => void handleSaveOauthConfig()}
                          disabled={busy}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                        >
                          <KeyRound className="h-3.5 w-3.5" />
                          Simpan Client ID/Secret
                        </button>
                        <button
                          onClick={() => void handleStartDirectOauth()}
                          disabled={
                            busy || !status.oauth.hasClientId || !status.oauth.hasClientSecret
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          {oauthState ? 'Menunggu Popup...' : 'Login Google OAuth'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : tab === 'backups' ? (
            <div className="space-y-4">
              {/* Quick create schedule */}
              <form
                onSubmit={handleCreateQuickBackup}
                className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4"
              >
                <div className="flex items-center gap-2 text-xs font-bold text-slate-100">
                  <Plus className="h-3.5 w-3.5 text-sky-400" />
                  Buat Jadwal Backup ke Google Drive
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <input
                    required
                    value={bkpName}
                    onChange={(e) => setBkpName(e.target.value)}
                    placeholder="Nama jadwal"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
                  />
                  <select
                    value={bkpRemote}
                    onChange={(e) => setBkpRemote(e.target.value)}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    <option value="">-- Pilih Remote --</option>
                    {(status?.remotes || []).map((r) => (
                      <option key={r.name} value={r.name}>
                        {r.name}:
                      </option>
                    ))}
                  </select>
                  <input
                    value={bkpFolder}
                    onChange={(e) => setBkpFolder(e.target.value)}
                    placeholder="Folder Drive"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <select
                    value={bkpSchedule}
                    onChange={(e) => setBkpSchedule(e.target.value as 'daily' | 'weekly')}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                  >
                    <option value="daily">Harian</option>
                    <option value="weekly">Mingguan</option>
                  </select>
                  <input
                    type="number"
                    min={0}
                    max={23}
                    value={bkpHour}
                    onChange={(e) => setBkpHour(Number(e.target.value))}
                    placeholder="Jam"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                  />
                  <input
                    type="number"
                    min={1}
                    max={60}
                    value={bkpKeep}
                    onChange={(e) => setBkpKeep(Number(e.target.value))}
                    placeholder="Keep N"
                    className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-100"
                  />
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-200">
                  <input
                    type="checkbox"
                    checked={bkpIncludeDbs}
                    onChange={(e) => setBkpIncludeDbs(e.target.checked)}
                    className="accent-sky-500"
                  />
                  Sertakan Database (MariaDB/MySQL)
                </label>
                {bkpIncludeDbs && (
                  <div className="space-y-1.5">
                    <input
                      value={bkpDbs}
                      onChange={(e) => setBkpDbs(e.target.value)}
                      placeholder="Kosong = semua DB non-sistem (atau pisah koma)"
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-[11px] text-slate-100"
                    />
                    {targets.databases.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {targets.databases.map((db) => (
                          <button
                            key={db}
                            type="button"
                            onClick={() => {
                              const cur = bkpDbs
                                .split(',')
                                .map((s) => s.trim())
                                .filter(Boolean);
                              if (!cur.includes(db)) setBkpDbs([...cur, db].join(', '));
                            }}
                            className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-sky-300"
                          >
                            + {db}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="text-[11px] text-slate-400">
                    Folder Source Code / Web (1 per baris)
                  </div>
                  <textarea
                    rows={2}
                    value={bkpSources}
                    onChange={(e) => setBkpSources(e.target.value)}
                    placeholder="/mnt/stb-data/www/umpeg"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2 font-mono text-[11px] text-slate-100"
                  />
                  {targets.sourcePaths.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {targets.sourcePaths.map((sp) => (
                        <button
                          key={sp}
                          type="button"
                          onClick={() => {
                            const cur = bkpSources
                              .split(/\r?\n/)
                              .map((s) => s.trim())
                              .filter(Boolean);
                            if (!cur.includes(sp)) setBkpSources([...cur, sp].join('\n'));
                          }}
                          className="rounded border border-slate-700 bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-emerald-300"
                        >
                          + {sp}
                        </button>
                      ))}
                    </div>
                  )}
                  <input
                    value={bkpExcludes}
                    onChange={(e) => setBkpExcludes(e.target.value)}
                    placeholder="Exclude: node_modules, .git, *.log"
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1 font-mono text-[11px] text-slate-300"
                  />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs text-slate-300">
                    <input
                      type="checkbox"
                      checked={bkpNginx}
                      onChange={(e) => setBkpNginx(e.target.checked)}
                      className="accent-sky-500"
                    />
                    Sertakan <code>/etc/nginx</code>
                  </label>
                  <button
                    type="submit"
                    disabled={busy || !bkpRemote}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Simpan Jadwal
                  </button>
                </div>
              </form>

              {/* Existing Drive schedules */}
              <div className="space-y-2">
                {driveBackups.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-slate-700 p-4 text-center text-xs text-slate-400">
                    Belum ada jadwal backup yang mengarah ke Google Drive.
                  </div>
                ) : (
                  driveBackups.map((b) => (
                    <div
                      key={b.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/70 p-3.5"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-100">{b.name}</span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              b.enabled
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-slate-800 text-slate-400'
                            }`}
                          >
                            {b.enabled
                              ? `${b.schedule} @ ${String(b.hour).padStart(2, '0')}:00`
                              : 'Paused'}
                          </span>
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                          {b.rcloneRemote} • keep {b.keepLast}
                          {b.includeSourcePaths?.length
                            ? ` • ${b.includeSourcePaths.length} folder source`
                            : ''}
                        </div>
                        {b.history[0] && (
                          <div className="mt-0.5 text-[10px] text-slate-500">
                            Terakhir: {b.history[0].ok ? '✅' : '❌'} {b.history[0].fileName} (
                            {formatBytes(b.history[0].sizeBytes)})
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          onClick={async () => {
                            setBusy(true);
                            try {
                              const r = await api.runBackupNow(deviceId, b.id);
                              onNotify(
                                r.ok ? 'success' : 'error',
                                r.ok
                                  ? `Backup selesai: ${r.entry.fileName} (${formatBytes(r.entry.sizeBytes)})`
                                  : `Backup gagal: ${r.entry.output.slice(0, 120)}`
                              );
                              await loadStatus();
                            } catch (err) {
                              onNotify(
                                'error',
                                err instanceof Error ? err.message : 'Gagal menjalankan backup'
                              );
                            } finally {
                              setBusy(false);
                            }
                          }}
                          disabled={busy}
                          className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                        >
                          <Play className="h-3 w-3" />
                          Run Now
                        </button>
                        <button
                          onClick={async () => {
                            setBusy(true);
                            try {
                              await api.updateBackup(deviceId, b.id, { enabled: !b.enabled });
                              await loadStatus();
                            } finally {
                              setBusy(false);
                            }
                          }}
                          disabled={busy}
                          className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                        >
                          {b.enabled ? 'Pause' : 'Aktifkan'}
                        </button>
                        <button
                          onClick={async () => {
                            await api.deleteBackup(deviceId, b.id);
                            onChanged();
                            await loadStatus();
                          }}
                          className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 hover:bg-rose-500/20"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <select
                  value={browseRemote}
                  onChange={(e) => setBrowseRemote(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
                >
                  <option value="">-- Pilih Remote --</option>
                  {(status?.remotes || []).map((r) => (
                    <option key={r.name} value={r.name}>
                      {r.name}:
                    </option>
                  ))}
                </select>
                <input
                  value={browseFolder}
                  onChange={(e) => setBrowseFolder(e.target.value)}
                  placeholder="MyLight-Backups"
                  className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-100"
                />
                <button
                  onClick={() => void handleLoadFiles()}
                  disabled={filesLoading || !browseRemote}
                  className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${filesLoading ? 'animate-spin' : ''}`} />
                  Muat
                </button>
              </div>
              {files.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-700 p-6 text-center text-xs text-slate-400">
                  {filesLoading
                    ? 'Memuat daftar file...'
                    : 'Belum ada file backup di folder Google Drive ini.'}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-800">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-900 text-[10px] uppercase text-slate-400">
                      <tr>
                        <th className="px-3 py-2">Nama File</th>
                        <th className="px-3 py-2">Ukuran</th>
                        <th className="px-3 py-2">Diubah</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/80">
                      {files.map((f) => (
                        <tr key={f.name} className="hover:bg-slate-900/50">
                          <td className="px-3 py-2 font-mono text-[11px] text-slate-200">
                            {f.isDir ? '📁 ' : ''}
                            {f.name}
                          </td>
                          <td className="px-3 py-2 text-slate-400">
                            {f.isDir ? '-' : formatBytes(f.sizeBytes)}
                          </td>
                          <td className="px-3 py-2 text-[11px] text-slate-500">
                            {f.modTime ? new Date(f.modTime).toLocaleString('id-ID') : '-'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
