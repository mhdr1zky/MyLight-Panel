import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  FileText,
  Globe,
  Plus,
  Power,
  RefreshCw,
  RotateCw,
  Save,
  Settings2,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import { ConfirmModal } from './ConfirmModal';
import type { AaPanelSiteSummary, AaPanelStatusResponse } from '../types';

interface AaPanelPluginModalProps {
  deviceId: string;
  onClose: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
  onChanged?: () => void;
}

type StatusFilter = 'all' | 'active' | 'stopped';

function formatPhpLabel(handler: string): string {
  const cgiMatch = handler.match(/php-cgi-(\d)(\d+)\.sock$/i);
  if (cgiMatch) return `PHP ${cgiMatch[1]}.${cgiMatch[2]}`;
  const fpmMatch = handler.match(/php(\d+\.\d+)-fpm\.sock$/i);
  if (fpmMatch) return `PHP ${fpmMatch[1]}`;
  const incMatch = handler.match(/enable-php-(\d)(\d+)\.conf$/i);
  if (incMatch) return `PHP ${incMatch[1]}.${incMatch[2]}`;
  return handler;
}

function getDisplayName(site: AaPanelSiteSummary): string {
  const alias = site.serverNames.find((s) => s && s !== '_');
  if (alias) return alias;
  return site.name.replace(/\.conf$/i, '').replace(/^node_/i, '');
}

function getModeLabel(mode: AaPanelSiteSummary['mode']): string {
  if (mode === 'php') return 'PHP';
  if (mode === 'proxy') return 'Proxy';
  if (mode === 'static') return 'HTML';
  return 'Lainnya';
}

export function AaPanelPluginModal({
  deviceId,
  onClose,
  onNotify,
  onChanged,
}: AaPanelPluginModalProps) {
  const [data, setData] = useState<AaPanelStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [showServerControls, setShowServerControls] = useState(false);

  // Create / Activate Stopped form
  const [formOpen, setFormOpen] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'static' | 'php' | 'proxy'>('php');
  const [serverName, setServerName] = useState('');
  const [listenPort, setListenPort] = useState('80');
  const [rootPath, setRootPath] = useState('/www/wwwroot/');
  const [proxyPass, setProxyPass] = useState('http://127.0.0.1:8080');
  const [phpHandler, setPhpHandler] = useState('');
  const [replaceStopped, setReplaceStopped] = useState(false);
  const [createRootDir, setCreateRootDir] = useState(true);

  // Editor panel
  const [editingName, setEditingName] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  // Logs panel
  const [logOpen, setLogOpen] = useState(false);
  const [logSite, setLogSite] = useState<string | undefined>(undefined);
  const [logType, setLogType] = useState<'error' | 'access'>('error');
  const [logFile, setLogFile] = useState('');
  const [logContent, setLogContent] = useState('');
  const [logLoading, setLogLoading] = useState(false);

  // Confirms
  const [deleteTarget, setDeleteTarget] = useState<AaPanelSiteSummary | null>(null);
  const [confirmStopEngine, setConfirmStopEngine] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getAaPanelStatus(deviceId);
      setData(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat daftar website aaPanel');
    } finally {
      setLoading(false);
    }
  }, [deviceId, onNotify]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const engine: 'apache' | 'nginx' = data?.webServer === 'apache' ? 'apache' : 'nginx';
  const engineLabel = engine === 'apache' ? 'Apache' : 'Nginx';
  const engineStatus =
    data?.webServerStatus || (engine === 'apache' ? data?.apacheStatus : data?.nginxStatus) || 'inactive';
  const isEngineRunning = engineStatus === 'active';

  const phpOptions = useMemo(() => {
    if (!data) return [];
    const list =
      engine === 'apache'
        ? data.phpSockets
        : [...data.phpIncludes, ...data.phpSockets];
    return Array.from(new Set(list));
  }, [data, engine]);

  const defaultPhpHandler = phpOptions[phpOptions.length - 1] || '';

  const counts = useMemo(() => {
    const sites = data?.sites || [];
    const active = sites.filter((s) => s.enabled && !s.stopped).length;
    const stopped = sites.filter((s) => s.stopped || !s.enabled).length;
    return { all: sites.length, active, stopped };
  }, [data]);

  const filteredSites = useMemo(() => {
    const sites = data?.sites || [];
    if (filter === 'active') return sites.filter((s) => s.enabled && !s.stopped);
    if (filter === 'stopped') return sites.filter((s) => s.stopped || !s.enabled);
    return sites;
  }, [data, filter]);

  const openCreate = () => {
    setName('');
    setServerName('');
    setListenPort('80');
    setMode(defaultPhpHandler ? 'php' : 'static');
    setRootPath('/www/wwwroot/');
    setProxyPass('http://127.0.0.1:8080');
    setPhpHandler(defaultPhpHandler);
    setReplaceStopped(false);
    setCreateRootDir(true);
    setShowAdvanced(false);
    setEditingName(null);
    setLogOpen(false);
    setFormOpen(true);
  };

  const openRestoreStopped = (site: AaPanelSiteSummary) => {
    const baseName = site.name.replace(/\.conf$/i, '');
    const primaryDomain = site.serverNames.find((s) => s && s !== '_') || baseName;
    setName(site.name);
    setServerName(site.serverNames.join(' ') || primaryDomain);
    setListenPort('80');
    setMode(site.mode === 'proxy' ? 'proxy' : defaultPhpHandler ? 'php' : 'static');
    setRootPath(`/www/wwwroot/${primaryDomain}`);
    setPhpHandler(defaultPhpHandler);
    setReplaceStopped(true);
    setCreateRootDir(false);
    setShowAdvanced(false);
    setEditingName(null);
    setLogOpen(false);
    setFormOpen(true);
  };

  const handleEngineAction = async (action: 'start' | 'stop' | 'restart' | 'reload' | 'test') => {
    setBusy(true);
    try {
      const res = await api.aaPanelNginxAction(deviceId, action);
      if (action === 'test') {
        onNotify(
          res.ok ? 'success' : 'error',
          res.output || (res.ok ? `Konfigurasi ${engineLabel} aman.` : `Konfigurasi ${engineLabel} bermasalah.`)
        );
      } else {
        const verb =
          action === 'start'
            ? 'dinyalakan'
            : action === 'stop'
              ? 'dimatikan'
              : action === 'restart'
                ? 'di-restart'
                : 'dimuat ulang';
        onNotify('success', `${engineLabel} berhasil ${verb}.`);
        await loadStatus();
        onChanged?.();
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : `Gagal menjalankan aksi ${engineLabel}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSite = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedDomain = serverName.trim();
    const firstDomain = cleanedDomain.split(/\s+/)[0] || '';
    const finalName = (name.trim() || firstDomain).trim();
    if (!finalName) {
      onNotify('error', 'Masukkan nama domain website terlebih dahulu.');
      return;
    }

    setBusy(true);
    try {
      await api.createAaPanelSite(deviceId, {
        name: finalName,
        mode,
        serverName: cleanedDomain || '_',
        listenPort: Number(listenPort) || 80,
        rootPath: mode === 'proxy' ? undefined : rootPath.trim(),
        proxyPass: mode === 'proxy' ? proxyPass.trim() : undefined,
        phpHandler: mode === 'php' ? phpHandler || undefined : undefined,
        replaceStopped,
        createRootDir,
      });
      onNotify(
        'success',
        replaceStopped
          ? `Website "${getDisplayName({ name: finalName, serverNames: cleanedDomain.split(/\s+/) } as AaPanelSiteSummary)}" berhasil diaktifkan!`
          : `Website "${finalName}" berhasil ditambahkan!`
      );
      setFormOpen(false);
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan pengaturan website');
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (site: AaPanelSiteSummary) => {
    if (site.stopped && !site.enabled) {
      openRestoreStopped(site);
      return;
    }
    setBusy(true);
    try {
      await api.toggleAaPanelSite(deviceId, site.name, !site.enabled);
      onNotify(
        'success',
        `${getDisplayName(site)} berhasil ${!site.enabled ? 'diaktifkan' : 'dinonaktifkan'}.`
      );
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengubah status website');
    } finally {
      setBusy(false);
    }
  };

  const openEditor = async (site: AaPanelSiteSummary) => {
    try {
      const res = await api.getAaPanelSite(deviceId, site.name);
      setFormOpen(false);
      setLogOpen(false);
      setEditingName(site.name);
      setEditorContent(res.content);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membuka file config');
    }
  };

  const handleSaveEditor = async () => {
    if (!editingName) return;
    setSavingConfig(true);
    try {
      await api.updateAaPanelSite(deviceId, editingName, editorContent);
      onNotify('success', `Pengaturan ${editingName} disimpan & ${engineLabel} dimuat ulang.`);
      setEditingName(null);
      await loadStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan file config');
    } finally {
      setSavingConfig(false);
    }
  };

  const fetchLogs = useCallback(
    async (type: 'error' | 'access', site?: string) => {
      setLogLoading(true);
      try {
        const res = await api.getAaPanelLogs(deviceId, type, site);
        setLogFile(res.file);
        setLogContent(res.logs || '(Belum ada catatan log)');
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'Gagal membaca log website');
      } finally {
        setLogLoading(false);
      }
    },
    [deviceId, onNotify]
  );

  const openLogs = (site?: string) => {
    setFormOpen(false);
    setEditingName(null);
    setLogSite(site);
    setLogType('error');
    setLogOpen(true);
    void fetchLogs('error', site);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-2xl border border-slate-700/80 bg-[#0f172a] p-5 shadow-2xl">
        {/* Clean Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-amber-500/15 text-amber-300">
              <Globe className="h-4 w-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-bold text-slate-100">Website aaPanel</h3>
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    isEngineRunning
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-rose-500/15 text-rose-300'
                  }`}
                >
                  {engineLabel}: {data ? (isEngineRunning ? 'Aktif' : 'Mati') : '...'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Aktifkan atau kelola website dari bekas instalasi aaPanel.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={openCreate}
              className="inline-flex items-center gap-1 rounded-lg bg-cyan-600 px-3 py-1.5 text-[11px] font-semibold text-white transition hover:bg-cyan-500"
            >
              <Plus className="h-3.5 w-3.5" />
              Tambah Web
            </button>
            <button
              onClick={() => setShowServerControls((v) => !v)}
              title={`Kontrol ${engineLabel}`}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] transition ${
                showServerControls
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-200'
                  : 'border-slate-700 bg-slate-800/80 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <Settings2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{engineLabel}</span>
            </button>
            <button
              onClick={() => void loadStatus()}
              disabled={loading}
              title="Muat ulang daftar"
              className="rounded-lg border border-slate-700 bg-slate-800/80 p-1.5 text-slate-300 transition hover:bg-slate-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={onClose}
              title="Tutup"
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Collapsible Server Controls */}
        {showServerControls && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3.5 py-2.5 text-xs">
            <span className="text-[11px] text-slate-400">
              Kontrol server web <strong className="text-slate-200">{engineLabel}</strong>
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {!isEngineRunning ? (
                <button
                  onClick={() => void handleEngineAction('start')}
                  disabled={busy}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Power className="h-3 w-3" />
                  Nyalakan
                </button>
              ) : (
                <button
                  onClick={() => setConfirmStopEngine(true)}
                  disabled={busy}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                >
                  <Power className="h-3 w-3" />
                  Matikan
                </button>
              )}
              <button
                onClick={() => void handleEngineAction('reload')}
                disabled={busy || !isEngineRunning}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
              >
                <RotateCw className="h-3 w-3 text-amber-400" />
                Reload
              </button>
              <button
                onClick={() => void handleEngineAction('test')}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
              >
                <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                Cek Config
              </button>
              <button
                onClick={() => openLogs(undefined)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
              >
                <FileText className="h-3 w-3 text-cyan-400" />
                Log Server
              </button>
            </div>
          </div>
        )}

        {/* Body */}
        <div className="mt-4 flex-1 space-y-4 overflow-y-auto pr-1 text-xs">
          {loading && !data ? (
            <div className="flex items-center justify-center gap-2 py-12 text-slate-400">
              <RefreshCw className="h-4 w-4 animate-spin text-amber-400" />
              Memuat daftar website...
            </div>
          ) : data ? (
            <>
              {/* Create / Activate Stopped Form */}
              {formOpen && (
                <form
                  onSubmit={(e) => void handleSaveSite(e)}
                  className="space-y-3 rounded-xl border border-cyan-500/35 bg-slate-950/80 p-4"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-slate-100">
                      {replaceStopped ? 'Aktifkan Website' : 'Tambah Website Baru'}
                    </h4>
                    <button
                      type="button"
                      onClick={() => setFormOpen(false)}
                      className="rounded p-1 text-slate-400 hover:bg-slate-800"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {replaceStopped && (
                    <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                      Website ini sebelumnya berhenti di aaPanel. Pilih folder dan versi PHP-nya, lalu
                      klik <strong>Aktifkan Website</strong>. Pengaturan lama otomatis di-backup.
                    </div>
                  )}

                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-slate-300">
                      Nama Domain
                    </label>
                    <input
                      required
                      value={serverName}
                      onChange={(e) => {
                        setServerName(e.target.value);
                        if (!replaceStopped) {
                          setName(e.target.value.trim().split(/\s+/)[0] || '');
                        }
                      }}
                      placeholder="contoh: domainanda.com"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] font-medium text-slate-300">
                      Jenis Website
                    </label>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'php', label: 'PHP / WordPress' },
                          { id: 'static', label: 'HTML Statis' },
                          { id: 'proxy', label: 'Proxy / Node.js' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setMode(opt.id)}
                          className={`rounded-lg border py-1.5 text-[11px] font-medium transition ${
                            mode === opt.id
                              ? 'border-cyan-500 bg-cyan-500/15 text-cyan-200'
                              : 'border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {mode === 'proxy' ? (
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-slate-300">
                        Alamat Aplikasi Tujuan
                      </label>
                      <input
                        required
                        value={proxyPass}
                        onChange={(e) => setProxyPass(e.target.value)}
                        placeholder="http://127.0.0.1:3000"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                      />
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-slate-300">
                        Folder Website
                      </label>
                      <input
                        required
                        value={rootPath}
                        onChange={(e) => setRootPath(e.target.value)}
                        placeholder="/www/wwwroot/domainanda.com"
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                      />
                    </div>
                  )}

                  {mode === 'php' && phpOptions.length > 0 && (
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-slate-300">
                        Versi PHP
                      </label>
                      <select
                        value={phpHandler}
                        onChange={(e) => setPhpHandler(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-slate-100 outline-none focus:border-cyan-500"
                      >
                        {phpOptions.map((opt) => (
                          <option key={opt} value={opt}>
                            {formatPhpLabel(opt)}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {/* Collapsible Advanced Options */}
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] text-slate-400 hover:text-slate-200"
                  >
                    {showAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                    Opsi lanjutan
                  </button>

                  {showAdvanced && (
                    <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-800 bg-slate-900/50 p-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="block text-[10px] text-slate-400">Nama file config</label>
                        <input
                          required
                          value={name}
                          onChange={(e) => setName(e.target.value)}
                          placeholder="domain.conf"
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[10px] text-slate-400">Port</label>
                        <input
                          type="number"
                          required
                          min={1}
                          max={65535}
                          value={listenPort}
                          onChange={(e) => setListenPort(e.target.value)}
                          className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus:border-cyan-500"
                        />
                      </div>
                      {mode !== 'proxy' && (
                        <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-slate-300 sm:col-span-2">
                          <input
                            type="checkbox"
                            checked={createRootDir}
                            onChange={(e) => setCreateRootDir(e.target.checked)}
                          />
                          Buat folder website otomatis jika belum ada
                        </label>
                      )}
                    </div>
                  )}

                  <div className="flex justify-end gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setFormOpen(false)}
                      className="rounded-lg border border-slate-700 px-3 py-1.5 text-[11px] text-slate-300 hover:bg-slate-800"
                    >
                      Batal
                    </button>
                    <button
                      type="submit"
                      disabled={busy}
                      className="rounded-lg bg-emerald-600 px-4 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                    >
                      {replaceStopped ? 'Aktifkan Website' : 'Simpan Website'}
                    </button>
                  </div>
                </form>
              )}

              {/* Status Filter Pills */}
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { id: 'all', label: `Semua (${counts.all})` },
                    { id: 'active', label: `Aktif (${counts.active})` },
                    { id: 'stopped', label: `Berhenti / Nonaktif (${counts.stopped})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => setFilter(tab.id)}
                    className={`rounded-full border px-3 py-1 text-[11px] font-medium transition ${
                      filter === tab.id
                        ? 'border-cyan-500/50 bg-cyan-500/15 text-cyan-200'
                        : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-700 hover:text-slate-200'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Clean Website List */}
              <div className="overflow-hidden rounded-xl border border-slate-800">
                {filteredSites.length === 0 ? (
                  <div className="px-4 py-8 text-center text-slate-500">
                    Tidak ada website di kategori ini.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-800/70">
                    {filteredSites.map((site) => {
                      const displayName = getDisplayName(site);
                      const hasSsl = site.listenPorts.some((p) => p.includes('443'));
                      const isActive = site.enabled && !site.stopped;

                      return (
                        <div
                          key={site.name}
                          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 transition hover:bg-slate-800/30"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="truncate text-[13px] font-semibold text-slate-100">
                                {displayName}
                              </span>
                              <span
                                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  site.stopped
                                    ? 'bg-amber-500/15 text-amber-300'
                                    : isActive
                                      ? 'bg-emerald-500/15 text-emerald-300'
                                      : 'bg-slate-700/70 text-slate-400'
                                }`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${
                                    site.stopped
                                      ? 'bg-amber-400'
                                      : isActive
                                        ? 'bg-emerald-400'
                                        : 'bg-slate-500'
                                  }`}
                                />
                                {site.stopped ? 'Berhenti' : isActive ? 'Aktif' : 'Nonaktif'}
                              </span>
                              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                                {getModeLabel(site.mode)}
                              </span>
                              {hasSsl && (
                                <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                                  HTTPS
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 truncate font-mono text-[10px] text-slate-500">
                              {site.stopped ? 'Belum diarahkan ke folder website' : site.target}
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              onClick={() => void handleToggle(site)}
                              disabled={busy}
                              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition disabled:opacity-50 ${
                                isActive
                                  ? 'border border-slate-700 bg-slate-800/80 text-slate-300 hover:border-rose-500/40 hover:bg-rose-500/10 hover:text-rose-300'
                                  : 'bg-emerald-600 text-white hover:bg-emerald-500'
                              }`}
                            >
                              <Power className="h-3 w-3" />
                              {isActive ? 'Nonaktifkan' : 'Aktifkan'}
                            </button>
                            <button
                              onClick={() => void openEditor(site)}
                              title="Edit file config (lanjutan)"
                              className="rounded-lg border border-slate-800 bg-slate-900/70 p-1.5 text-slate-400 transition hover:border-cyan-500/40 hover:text-cyan-300"
                            >
                              <Code2 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => openLogs(site.name)}
                              title="Lihat log website"
                              className="rounded-lg border border-slate-800 bg-slate-900/70 p-1.5 text-slate-400 transition hover:border-amber-500/40 hover:text-amber-300"
                            >
                              <FileText className="h-3.5 w-3.5" />
                            </button>
                            <button
                              onClick={() => setDeleteTarget(site)}
                              title="Hapus website"
                              className="rounded-lg border border-slate-800 bg-slate-900/70 p-1.5 text-slate-400 transition hover:border-rose-500/40 hover:text-rose-300"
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

              {/* Inline Config Editor (Advanced) */}
              {editingName && (
                <div className="space-y-2 rounded-xl border border-slate-700 bg-slate-950/90 p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] font-semibold text-slate-200">
                      Edit Config: {editingName}
                    </span>
                    <button
                      onClick={() => setEditingName(null)}
                      className="rounded p-1 text-slate-400 hover:bg-slate-800"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <textarea
                    rows={12}
                    value={editorContent}
                    onChange={(e) => setEditorContent(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-[#070b14] p-3 font-mono text-[11px] leading-relaxed text-slate-200 outline-none focus:border-cyan-500"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      onClick={() => setEditingName(null)}
                      className="rounded-lg border border-slate-700 px-3 py-1.5 text-[11px] text-slate-300 hover:bg-slate-800"
                    >
                      Batal
                    </button>
                    <button
                      onClick={() => void handleSaveEditor()}
                      disabled={savingConfig}
                      className="inline-flex items-center gap-1 rounded-lg bg-cyan-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      Simpan
                    </button>
                  </div>
                </div>
              )}

              {/* Inline Log Viewer */}
              {logOpen && (
                <div className="space-y-2 rounded-xl border border-slate-700 bg-slate-950/90 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="truncate font-mono text-[11px] text-slate-300">
                      Log {logSite ? logSite.replace(/\.conf$/i, '') : engineLabel}{' '}
                      <span className="text-slate-500">({logFile})</span>
                    </span>
                    <div className="flex items-center gap-1.5">
                      {(['error', 'access'] as const).map((t) => (
                        <button
                          key={t}
                          onClick={() => {
                            setLogType(t);
                            void fetchLogs(t, logSite);
                          }}
                          className={`rounded px-2 py-0.5 text-[10px] font-semibold ${
                            logType === t
                              ? 'bg-cyan-500/20 text-cyan-300'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {t === 'error' ? 'Error' : 'Akses'}
                        </button>
                      ))}
                      <button
                        onClick={() => setLogOpen(false)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-[#070b14] p-3 font-mono text-[11px] text-slate-300">
                    {logLoading ? 'Memuat log...' : logContent}
                  </pre>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>

      <ConfirmModal
        open={confirmStopEngine}
        title={`Matikan ${engineLabel}?`}
        message={`Semua website yang dilayani ${engineLabel} di server ini akan berhenti sementara sampai dinyalakan kembali.`}
        confirmLabel={`Matikan ${engineLabel}`}
        danger
        onCancel={() => setConfirmStopEngine(false)}
        onConfirm={async () => {
          setConfirmStopEngine(false);
          await handleEngineAction('stop');
        }}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title={`Hapus website "${deleteTarget ? getDisplayName(deleteTarget) : ''}"?`}
        message="Pengaturan website akan dihapus dari server. Folder file website Anda tetap aman dan tidak ikut terhapus."
        confirmLabel="Hapus"
        danger
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          try {
            await api.deleteAaPanelSite(deviceId, deleteTarget.name);
            onNotify('success', `Website "${getDisplayName(deleteTarget)}" berhasil dihapus.`);
            await loadStatus();
            onChanged?.();
          } catch (err) {
            onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus website');
          } finally {
            setDeleteTarget(null);
          }
        }}
      />
    </div>
  );
}
