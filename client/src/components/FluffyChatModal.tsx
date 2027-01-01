import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  MessageCircle,
  Power,
  PowerOff,
  RefreshCw,
  Route,
  Save,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { FluffyChatReleaseInfo, FluffyChatStatusResponse } from '../types';

interface FluffyChatModalProps {
  deviceId: string;
  deviceHost: string;
  onClose: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
  onChanged?: () => void;
  onOpenCloudflare?: () => void;
}

type ModalTab = 'setup' | 'routing' | 'config';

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

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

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
          </div>
        )}

        {/* Tabs */}
        <div className="flex gap-1 overflow-x-auto border-b border-slate-800 px-4 pt-2 sm:px-5">
          {(
            [
              { id: 'setup', label: 'Install & Aktivasi', icon: Download },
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
