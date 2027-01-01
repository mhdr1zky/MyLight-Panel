import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Code2,
  FileText,
  Plus,
  Power,
  RefreshCw,
  RotateCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import { ConfirmModal } from './ConfirmModal';
import type { AaPanelSiteSummary, AaPanelStatusResponse, AaPanelWwwrootDir } from '../types';

interface AaPanelPluginModalProps {
  deviceId: string;
  onClose: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
  onChanged?: () => void;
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

  // Create / Restore Stopped form
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState('');
  const [mode, setMode] = useState<'static' | 'php' | 'proxy'>('php');
  const [serverName, setServerName] = useState('_');
  const [listenPort, setListenPort] = useState('80');
  const [rootPath, setRootPath] = useState('/www/wwwroot/');
  const [proxyPass, setProxyPass] = useState('http://127.0.0.1:8080');
  const [phpHandler, setPhpHandler] = useState('');
  const [replaceStopped, setReplaceStopped] = useState(false);
  const [createRootDir, setCreateRootDir] = useState(true);

  // Editor modal
  const [editingName, setEditingName] = useState<string | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  // Logs modal
  const [logOpen, setLogOpen] = useState(false);
  const [logSite, setLogSite] = useState<string | undefined>(undefined);
  const [logType, setLogType] = useState<'error' | 'access'>('error');
  const [logFile, setLogFile] = useState('');
  const [logContent, setLogContent] = useState('');
  const [logLoading, setLogLoading] = useState(false);

  // Confirms
  const [deleteTarget, setDeleteTarget] = useState<AaPanelSiteSummary | null>(null);
  const [confirmStopNginx, setConfirmStopNginx] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getAaPanelStatus(deviceId);
      setData(res);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat status aaPanel Legacy');
    } finally {
      setLoading(false);
    }
  }, [deviceId, onNotify]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const engine: 'apache' | 'nginx' = data?.webServer === 'apache' ? 'apache' : 'nginx';
  const engineLabel = engine === 'apache' ? 'Apache' : 'Nginx';
  const engineStatus = data?.webServerStatus || (engine === 'apache' ? data?.apacheStatus : data?.nginxStatus) || 'inactive';
  const activeVhostDir =
    data?.vhostDir ||
    (engine === 'apache' ? '/www/server/panel/vhost/apache' : '/www/server/panel/vhost/nginx');

  const defaultPhpHandler =
    engine === 'apache'
      ? data?.phpSockets?.[data.phpSockets.length - 1] || ''
      : data?.phpIncludes?.[data.phpIncludes.length - 1] ||
        data?.phpSockets?.[data.phpSockets.length - 1] ||
        '';

  const openCreate = () => {
    setName('');
    setServerName('_');
    setListenPort('80');
    setMode(defaultPhpHandler ? 'php' : 'static');
    setRootPath('/www/wwwroot/');
    setProxyPass('http://127.0.0.1:8080');
    setPhpHandler(defaultPhpHandler);
    setReplaceStopped(false);
    setCreateRootDir(true);
    setFormOpen(true);
  };

  const openRestoreStopped = (site: AaPanelSiteSummary) => {
    const baseName = site.name.replace(/\.conf$/i, '');
    const primaryDomain = site.serverNames.find((s) => s && s !== '_') || baseName;
    setName(site.name);
    setServerName(site.serverNames.join(' ') || primaryDomain);
    setListenPort('80');
    setMode(defaultPhpHandler ? 'php' : 'static');
    setRootPath(`/www/wwwroot/${primaryDomain}`);
    setPhpHandler(defaultPhpHandler);
    setReplaceStopped(true);
    setCreateRootDir(false);
    setFormOpen(true);
  };

  const openFromWwwroot = (dir: AaPanelWwwrootDir) => {
    const slug = dir.name.replace(/[^a-zA-Z0-9._-]/g, '');
    setName(slug || dir.name);
    setServerName(dir.name.includes('.') ? dir.name : '_');
    setListenPort('80');
    setMode(defaultPhpHandler ? 'php' : 'static');
    setRootPath(dir.path);
    setPhpHandler(defaultPhpHandler);
    setReplaceStopped(false);
    setCreateRootDir(false);
    setFormOpen(true);
  };

  const handleNginxAction = async (action: 'start' | 'stop' | 'restart' | 'reload' | 'test') => {
    setBusy(true);
    try {
      const res = await api.aaPanelNginxAction(deviceId, action);
      if (action === 'test') {
        onNotify(res.ok ? 'success' : 'error', res.output || (res.ok ? `${engineLabel} -t OK` : `${engineLabel} -t gagal`));
      } else {
        onNotify('success', `${engineLabel} aaPanel: ${action} berhasil.`);
        await loadStatus();
        onChanged?.();
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : `Gagal menjalankan ${action}`);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSite = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createAaPanelSite(deviceId, {
        name: name.trim(),
        mode,
        serverName: serverName.trim() || '_',
        listenPort: Number(listenPort) || 80,
        rootPath: mode === 'proxy' ? undefined : rootPath.trim(),
        proxyPass: mode === 'proxy' ? proxyPass.trim() : undefined,
        phpHandler: mode === 'php' ? phpHandler || undefined : undefined,
        replaceStopped,
        createRootDir,
      });
      onNotify('success', `Vhost aaPanel "${name.trim()}" tersimpan & ${engineLabel} di-reload`);
      setFormOpen(false);
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan vhost aaPanel');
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
      onNotify('success', `${site.name} ${!site.enabled ? 'diaktifkan' : 'dinonaktifkan'}`);
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengubah status vhost');
    } finally {
      setBusy(false);
    }
  };

  const openEditor = async (site: AaPanelSiteSummary) => {
    try {
      const res = await api.getAaPanelSite(deviceId, site.name);
      setEditingName(site.name);
      setEditorContent(res.content);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membuka config');
    }
  };

  const handleSaveEditor = async () => {
    if (!editingName) return;
    setSavingConfig(true);
    try {
      await api.updateAaPanelSite(deviceId, editingName, editorContent);
      onNotify('success', `Config ${editingName} disimpan & ${engineLabel} di-reload`);
      setEditingName(null);
      await loadStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan config');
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
        setLogContent(res.logs || '(Log kosong)');
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'Gagal membaca log aaPanel');
      } finally {
        setLogLoading(false);
      }
    },
    [deviceId, onNotify]
  );

  const openLogs = (site?: string) => {
    setLogSite(site);
    setLogType('error');
    setLogOpen(true);
    void fetchLogs('error', site);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl border border-amber-500/30 bg-[#0f172a] p-5 shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-bold text-slate-100">aaPanel Legacy / Bekas aaPanel</h3>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                  engineStatus === 'active'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                {engineLabel}: {data ? engineStatus : '...'}
              </span>
            </div>
            <p className="mt-0.5 font-mono text-[10px] text-slate-400">
              Vhost: {activeVhostDir} &bull; Webroot: /www/wwwroot
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {engineStatus !== 'active' ? (
              <button
                onClick={() => void handleNginxAction('start')}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                <Power className="h-3.5 w-3.5" />
                Aktifkan {engineLabel}
              </button>
            ) : (
              <button
                onClick={() => setConfirmStopNginx(true)}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Power className="h-3.5 w-3.5" />
                Stop {engineLabel}
              </button>
            )}
            <button
              onClick={() => void handleNginxAction('test')}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              Test
            </button>
            <button
              onClick={() => void handleNginxAction('reload')}
              disabled={busy || engineStatus !== 'active'}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              <RotateCw className="h-3.5 w-3.5 text-amber-400" />
              Reload
            </button>
            <button
              onClick={() => openLogs(undefined)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-slate-700"
            >
              <FileText className="h-3.5 w-3.5 text-cyan-400" />
              Logs
            </button>
            <button
              onClick={openCreate}
              className="inline-flex items-center gap-1 rounded-lg bg-cyan-600 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-cyan-500"
            >
              <Plus className="h-3.5 w-3.5" />
              Tambah Vhost
            </button>
            <button
              onClick={() => void loadStatus()}
              disabled={loading}
              className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="mt-4 flex-1 space-y-4 overflow-y-auto pr-1 text-xs">
          {loading && !data ? (
            <div className="flex items-center justify-center gap-2 py-12 text-slate-400">
              <RefreshCw className="h-4 w-4 animate-spin text-amber-400" />
              Memindai vhost &amp; folder bekas aaPanel...
            </div>
          ) : data ? (
            <>
              {/* Vhosts Table */}
              <div className="overflow-hidden rounded-xl border border-slate-800">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-800 bg-slate-900/70 text-[10px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-3 py-2.5">Vhost</th>
                        <th className="px-3 py-2.5">Status</th>
                        <th className="px-3 py-2.5">Mode</th>
                        <th className="px-3 py-2.5">Port</th>
                        <th className="hidden px-3 py-2.5 md:table-cell">Target / Root</th>
                        <th className="px-3 py-2.5 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {data.sites.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-3 py-6 text-center text-slate-500">
                            Tidak ada vhost di <code>{activeVhostDir}</code>.
                          </td>
                        </tr>
                      ) : (
                        data.sites.map((site) => (
                          <tr key={site.name} className="hover:bg-slate-800/30">
                            <td className="px-3 py-2.5">
                              <div className="font-mono font-semibold text-slate-100">{site.name}</div>
                              <div className="text-[10px] text-slate-500">
                                {site.serverNames.join(', ') || '_'}
                                {site.hasBackup && (
                                  <span className="ml-1.5 rounded bg-slate-800 px-1 text-[9px] text-slate-400">
                                    .bak
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              <span
                                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                  site.stopped
                                    ? 'bg-amber-500/15 text-amber-300'
                                    : site.enabled
                                      ? 'bg-emerald-500/15 text-emerald-300'
                                      : 'bg-slate-700/70 text-slate-400'
                                }`}
                              >
                                {site.stopped ? 'Stopped' : site.enabled ? 'Enabled' : 'Disabled'}
                              </span>
                            </td>
                            <td className="px-3 py-2.5 font-mono text-[10px] uppercase text-cyan-300">
                              {site.mode}
                            </td>
                            <td className="px-3 py-2.5 font-mono text-slate-300">
                              {site.listenPorts.join(', ') || '-'}
                            </td>
                            <td className="hidden max-w-[200px] truncate px-3 py-2.5 font-mono text-[11px] text-slate-400 md:table-cell">
                              {site.target}
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="flex items-center justify-end gap-1">
                                <button
                                  onClick={() => void handleToggle(site)}
                                  disabled={busy}
                                  className={`inline-flex items-center gap-1 rounded-md transition ${
                                    site.stopped
                                      ? 'bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-300 hover:bg-emerald-500/20 hover:text-emerald-300'
                                      : site.enabled
                                        ? 'p-1.5 text-emerald-400 hover:bg-rose-500/15 hover:text-rose-300'
                                        : 'bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-300 hover:bg-emerald-500/25'
                                  }`}
                                  title={
                                    site.stopped
                                      ? 'Aktifkan / Atur Ulang Site'
                                      : site.enabled
                                        ? 'Nonaktifkan'
                                        : 'Aktifkan'
                                  }
                                >
                                  <Power className="h-3.5 w-3.5" />
                                  {(site.stopped || !site.enabled) && <span>Aktifkan</span>}
                                </button>
                                <button
                                  onClick={() => void openEditor(site)}
                                  title="Edit Config"
                                  className="rounded-md p-1.5 text-slate-400 hover:bg-cyan-500/15 hover:text-cyan-300"
                                >
                                  <Code2 className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  onClick={() => openLogs(site.name)}
                                  title="Logs"
                                  className="rounded-md p-1.5 text-slate-400 hover:bg-amber-500/15 hover:text-amber-300"
                                >
                                  <FileText className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  onClick={() => setDeleteTarget(site)}
                                  title="Hapus"
                                  className="rounded-md p-1.5 text-slate-400 hover:bg-rose-500/15 hover:text-rose-300"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Unregistered /www/wwwroot folders */}
              {data.wwwrootDirs.length > 0 && (
                <div className="overflow-hidden rounded-xl border border-amber-500/25">
                  <div className="flex items-center justify-between border-b border-slate-800 bg-amber-500/5 px-3 py-2">
                    <span className="font-semibold text-amber-200">
                      Folder di <code>/www/wwwroot</code> belum punya vhost aktif
                    </span>
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] text-amber-300">
                      {data.wwwrootDirs.length} folder
                    </span>
                  </div>
                  <div className="divide-y divide-slate-800/70">
                    {data.wwwrootDirs.map((dir) => (
                      <div key={dir.path} className="flex items-center justify-between gap-2 px-3 py-2">
                        <div className="min-w-0">
                          <div className="truncate font-mono font-semibold text-slate-200">{dir.name}</div>
                          <div className="truncate font-mono text-[10px] text-slate-500">{dir.path}</div>
                        </div>
                        <button
                          onClick={() => openFromWwwroot(dir)}
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-cyan-600/90 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-cyan-500"
                        >
                          <Plus className="h-3 w-3" />
                          Buat Config
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Create / Restore Form */}
              {formOpen && (
                <form
                  onSubmit={(e) => void handleSaveSite(e)}
                  className="space-y-3 rounded-xl border border-cyan-500/30 bg-slate-950/70 p-4"
                >
                  <div className="flex items-center justify-between">
                    <h4 className="font-semibold text-slate-100">
                      {replaceStopped ? 'Aktifkan / Atur Ulang Vhost aaPanel' : 'Tambah Vhost aaPanel'}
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
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
                      Config sebelumnya berstatus <strong>Stopped</strong> (<code>/www/server/stop</code>).
                      Backup otomatis disimpan ke <code>.bak</code> sebelum diganti.
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <input
                      required
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="nama-site.conf"
                      className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                    />
                    <input
                      type="number"
                      required
                      min={1}
                      max={65535}
                      value={listenPort}
                      onChange={(e) => setListenPort(e.target.value)}
                      placeholder="Port"
                      className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {(['static', 'php', 'proxy'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setMode(m)}
                        className={`rounded-lg border py-1.5 text-[11px] font-semibold uppercase ${
                          mode === m
                            ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                            : 'border-slate-700 bg-slate-900 text-slate-400'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  <input
                    value={serverName}
                    onChange={(e) => setServerName(e.target.value)}
                    placeholder="domain.com atau _"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                  {mode === 'proxy' ? (
                    <input
                      required
                      value={proxyPass}
                      onChange={(e) => setProxyPass(e.target.value)}
                      placeholder="http://127.0.0.1:8080"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                    />
                  ) : (
                    <input
                      required
                      value={rootPath}
                      onChange={(e) => setRootPath(e.target.value)}
                      placeholder="/www/wwwroot/domain.com"
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                    />
                  )}
                  {mode === 'php' && ((engine === 'nginx' && data.phpIncludes.length > 0) || data.phpSockets.length > 0) && (
                    <select
                      value={phpHandler}
                      onChange={(e) => setPhpHandler(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                    >
                      {engine === 'nginx' &&
                        data.phpIncludes.map((inc) => (
                          <option key={inc} value={inc}>
                            include {inc}
                          </option>
                        ))}
                      {data.phpSockets.map((sock) => (
                        <option key={sock} value={sock}>
                          socket {sock}
                        </option>
                      ))}
                    </select>
                  )}
                  {mode !== 'proxy' && (
                    <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-slate-300">
                      <input
                        type="checkbox"
                        checked={createRootDir}
                        onChange={(e) => setCreateRootDir(e.target.checked)}
                      />
                      Buat folder root otomatis jika belum ada
                    </label>
                  )}
                  <div className="flex justify-end gap-2">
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
                      className="rounded-lg bg-cyan-600 px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                    >
                      Simpan &amp; Reload
                    </button>
                  </div>
                </form>
              )}

              {/* Inline Config Editor */}
              {editingName && (
                <div className="space-y-2 rounded-xl border border-slate-700 bg-slate-950/90 p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold text-slate-200">
                      Edit: {editingName}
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
                      Simpan &amp; Reload
                    </button>
                  </div>
                </div>
              )}

              {/* Inline Log Viewer */}
              {logOpen && (
                <div className="space-y-2 rounded-xl border border-slate-700 bg-slate-950/90 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[11px] text-slate-300">
                      Log: {logFile} {logSite ? `(${logSite})` : '(global)'}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {(['error', 'access'] as const).map((t) => (
                        <button
                          key={t}
                          onClick={() => {
                            setLogType(t);
                            void fetchLogs(t, logSite);
                          }}
                          className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase ${
                            logType === t
                              ? 'bg-cyan-500/20 text-cyan-300'
                              : 'bg-slate-800 text-slate-400'
                          }`}
                        >
                          {t}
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
                  <pre className="max-h-56 overflow-auto rounded-lg bg-[#070b14] p-3 font-mono text-[11px] text-slate-300 whitespace-pre-wrap">
                    {logLoading ? 'Memuat log...' : logContent}
                  </pre>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>

      <ConfirmModal
        open={confirmStopNginx}
        title={`Hentikan service ${engineLabel}?`}
        message={`Semua website yang dilayani ${engineLabel} aaPanel di server ini tidak akan dapat diakses sampai diaktifkan kembali.`}
        confirmLabel={`Stop ${engineLabel}`}
        danger
        onCancel={() => setConfirmStopNginx(false)}
        onConfirm={async () => {
          setConfirmStopNginx(false);
          await handleNginxAction('stop');
        }}
      />

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title={`Hapus vhost "${deleteTarget?.name || ''}"?`}
        message={`File ${deleteTarget?.configPath || ''} akan dihapus lalu ${engineLabel} di-reload.`}
        confirmLabel="Hapus Vhost"
        danger
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          try {
            await api.deleteAaPanelSite(deviceId, deleteTarget.name);
            onNotify('success', `Vhost "${deleteTarget.name}" dihapus`);
            await loadStatus();
            onChanged?.();
          } catch (err) {
            onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus vhost');
          } finally {
            setDeleteTarget(null);
          }
        }}
      />
    </div>
  );
}
