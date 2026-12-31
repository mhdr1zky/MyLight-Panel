import { useCallback, useEffect, useState } from 'react';
import {
  ArrowUp,
  CheckCircle2,
  Code2,
  ExternalLink,
  FileText,
  FolderOpen,
  FolderPlus,
  Globe,
  Plus,
  Power,
  RefreshCw,
  RotateCw,
  Save,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import { ConfirmModal } from '../components/ConfirmModal';
import type {
  FileEntry,
  NginxEnvironment,
  NginxSiteSource,
  NginxSiteSummary,
  NginxWwwrootDir,
  WebRootCandidate,
} from '../types';

interface WebsitesPageProps {
  deviceId: string;
  deviceHost?: string;
  onNotify: (type: 'success' | 'error', msg: string) => void;
  onOpenFolder?: (path: string) => void;
}

function getVisitUrl(site: NginxSiteSummary, deviceHost?: string): string | null {
  if (site.publicUrl) return site.publicUrl;
  if (!deviceHost) return null;
  const firstPort = site.listenPorts[0] || '';
  const m = firstPort.match(/:(\d{1,5})\b/) || firstPort.match(/^\s*(\d{1,5})\b/);
  const port = m ? m[1] : '80';
  const isSsl = /\bssl\b/i.test(firstPort) || port === '443';
  const scheme = isSsl ? 'https' : 'http';
  const suffix = port === '80' || port === '443' ? '' : `:${port}`;
  return `${scheme}://${deviceHost}${suffix}`;
}

export function WebsitesPage({ deviceId, deviceHost, onNotify, onOpenFolder }: WebsitesPageProps) {
  const [sites, setSites] = useState<NginxSiteSummary[]>([]);
  const [wwwrootDirs, setWwwrootDirs] = useState<NginxWwwrootDir[]>([]);
  const [nginxEnv, setNginxEnv] = useState<NginxEnvironment | null>(null);
  const [nginxStatus, setNginxStatus] = useState('unknown');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // Create modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newMode, setNewMode] = useState<'proxy' | 'php' | 'static'>('static');
  const [newServerName, setNewServerName] = useState('_');
  const [newPort, setNewPort] = useState('80');
  const [newProxyPass, setNewProxyPass] = useState('http://127.0.0.1:8080');
  const [newRootPath, setNewRootPath] = useState('/var/www/html');
  const [newSource, setNewSource] = useState<'auto' | NginxSiteSource>('auto');
  const [newPhpHandler, setNewPhpHandler] = useState('');
  const [replaceStopped, setReplaceStopped] = useState(false);
  const [rootPathTouched, setRootPathTouched] = useState(false);
  const [createRootDir, setCreateRootDir] = useState(true);
  const [rootCandidates, setRootCandidates] = useState<WebRootCandidate[]>([]);

  // Folder browser inside Create modal
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerPath, setPickerPath] = useState('/var/www');
  const [pickerParent, setPickerParent] = useState<string | null>('/');
  const [pickerDirs, setPickerDirs] = useState<FileEntry[]>([]);
  const [pickerLoading, setPickerLoading] = useState(false);
  const [pickerError, setPickerError] = useState<string | null>(null);
  const [newSubfolderName, setNewSubfolderName] = useState('');

  // Editor modal
  const [editingSite, setEditingSite] = useState<{
    name: string;
    source?: NginxSiteSource;
    configPath?: string;
  } | null>(null);
  const [editorContent, setEditorContent] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  // Logs modal
  const [logModalOpen, setLogModalOpen] = useState(false);
  const [logSite, setLogSite] = useState<string | undefined>(undefined);
  const [logSource, setLogSource] = useState<NginxSiteSource | undefined>(undefined);
  const [logType, setLogType] = useState<'error' | 'access'>('error');
  const [logFile, setLogFile] = useState('');
  const [logContent, setLogContent] = useState('');
  const [logLoading, setLogLoading] = useState(false);

  // Confirm delete
  const [deleteTarget, setDeleteTarget] = useState<NginxSiteSummary | null>(null);

  const loadSites = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.listNginxSites(deviceId);
      setSites(res.sites);
      setWwwrootDirs(res.wwwrootDirs || []);
      setNginxEnv(res.env || null);
      setNginxStatus(res.nginxStatus);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat site Nginx');
    } finally {
      setLoading(false);
    }
  }, [deviceId, onNotify]);

  useEffect(() => {
    void loadSites();
  }, [loadSites]);

  const openEditor = async (site: NginxSiteSummary) => {
    try {
      const res = await api.getNginxSite(deviceId, site.name, site.source);
      setEditingSite({
        name: site.name,
        source: res.source || site.source,
        configPath: res.configPath || site.configPath,
      });
      setEditorContent(res.content);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membuka config');
    }
  };

  const handleSaveConfig = async () => {
    if (!editingSite) return;
    setSavingConfig(true);
    try {
      await api.updateNginxSite(deviceId, editingSite.name, editorContent, editingSite.source);
      onNotify('success', `Config ${editingSite.name} disimpan, lolos nginx -t & Nginx di-reload`);
      setEditingSite(null);
      await loadSites();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan config');
    } finally {
      setSavingConfig(false);
    }
  };

  const loadPickerDir = useCallback(
    async (targetPath: string) => {
      setPickerLoading(true);
      setPickerError(null);
      try {
        const res = await api.listFiles(deviceId, targetPath);
        setPickerPath(res.path);
        setPickerParent(res.parent);
        setPickerDirs(
          res.entries
            .filter((entry) => entry.isDir)
            .sort((a, b) => a.name.localeCompare(b.name))
        );
      } catch (err) {
        setPickerError(err instanceof Error ? err.message : 'Gagal membuka folder');
      } finally {
        setPickerLoading(false);
      }
    },
    [deviceId]
  );

  const defaultWebRoot = nginxEnv?.defaultWebRoot || '/var/www';
  const defaultPhpHandler =
    nginxEnv?.flavor === 'aapanel'
      ? nginxEnv.phpInclude || nginxEnv.phpSocket || ''
      : nginxEnv?.phpSocket || '';

  const openCreateModal = () => {
    setRootPathTouched(false);
    setCreateRootDir(true);
    setNewSource('auto');
    setNewPhpHandler(defaultPhpHandler);
    setReplaceStopped(false);
    setNewRootPath(`${defaultWebRoot}/html`);
    setPickerOpen(false);
    setNewSubfolderName('');
    setCreateOpen(true);
    api
      .listWebRootCandidates(deviceId)
      .then((res) => setRootCandidates(res.candidates || []))
      .catch(() => setRootCandidates([]));
  };

  const openRestoreStopped = (site: NginxSiteSummary) => {
    const baseName = site.name.replace(/\.conf$/i, '');
    const primaryDomain = site.serverNames.find((s) => s && s !== '_') || baseName;
    const guessedRoot = `${nginxEnv?.defaultWebRoot || '/www/wwwroot'}/${primaryDomain}`;
    setNewName(site.name);
    setNewServerName(site.serverNames.join(' ') || primaryDomain);
    setNewMode(defaultPhpHandler ? 'php' : 'static');
    setNewRootPath(guessedRoot);
    setNewSource(site.source || 'aapanel');
    setNewPhpHandler(defaultPhpHandler);
    setReplaceStopped(true);
    setRootPathTouched(true);
    setCreateRootDir(false);
    setPickerOpen(false);
    setNewSubfolderName('');
    setCreateOpen(true);
    api
      .listWebRootCandidates(deviceId)
      .then((res) => setRootCandidates(res.candidates || []))
      .catch(() => setRootCandidates([]));
  };

  const openFolderPicker = () => {
    const startPath = newRootPath.trim().startsWith('/')
      ? newRootPath.trim()
      : defaultWebRoot;
    setPickerOpen(true);
    void loadPickerDir(startPath);
  };

  const handleCreateSubfolder = async () => {
    const clean = newSubfolderName.trim().replace(/^\/+|\/+$/g, '');
    if (!clean) return;
    const base = pickerPath.replace(/\/+$/, '') || '';
    const target = `${base}/${clean}`;
    try {
      await api.mkdir(deviceId, target);
      setNewSubfolderName('');
      await loadPickerDir(target);
      setNewRootPath(target);
      setRootPathTouched(true);
    } catch (err) {
      setPickerError(err instanceof Error ? err.message : 'Gagal membuat folder');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const trimmedRoot = newRootPath.trim();
      const effectiveRoot =
        newMode === 'proxy' && !rootPathTouched ? '' : trimmedRoot;
      const res = await api.createNginxSite(deviceId, {
        name: newName.trim(),
        mode: newMode,
        serverName: newServerName.trim() || '_',
        listenPort: Number(newPort) || 80,
        proxyPass: newMode === 'proxy' ? newProxyPass.trim() : undefined,
        rootPath: effectiveRoot || undefined,
        createRootDir: effectiveRoot ? createRootDir : false,
        enabled: true,
        source: newSource,
        phpHandler: newMode === 'php' && newPhpHandler ? newPhpHandler : undefined,
        replaceStopped,
      });
      onNotify(
        'success',
        `Site "${res.name}" disimpan ke ${res.configPath || 'Nginx'} & aktif`
      );
      setCreateOpen(false);
      setPickerOpen(false);
      setNewName('');
      setReplaceStopped(false);
      setRootPathTouched(false);
      await loadSites();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membuat site');
    } finally {
      setBusy(false);
    }
  };

  const handleToggle = async (site: NginxSiteSummary) => {
    if (site.stopped && !site.enabled) {
      openRestoreStopped(site);
      return;
    }
    setBusy(true);
    try {
      await api.toggleNginxSite(deviceId, site.name, !site.enabled, site.source);
      onNotify('success', `${site.name} ${!site.enabled ? 'diaktifkan' : 'dinonaktifkan'}`);
      await loadSites();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal toggle site');
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async () => {
    setBusy(true);
    try {
      const res = await api.testNginx(deviceId);
      onNotify(res.ok ? 'success' : 'error', res.output || (res.ok ? 'nginx -t OK' : 'nginx -t gagal'));
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal tes Nginx');
    } finally {
      setBusy(false);
    }
  };

  const handleReload = async () => {
    setBusy(true);
    try {
      await api.reloadNginx(deviceId);
      onNotify('success', 'Nginx lolos validasi & berhasil di-reload');
      await loadSites();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal reload Nginx');
    } finally {
      setBusy(false);
    }
  };

  const fetchLogs = useCallback(
    async (type: 'error' | 'access', site?: string, source?: NginxSiteSource) => {
      setLogLoading(true);
      try {
        const res = await api.getNginxLogs(deviceId, type, site, 120, source);
        setLogFile(res.file);
        setLogContent(res.logs || '(Log kosong)');
      } catch (err) {
        onNotify('error', err instanceof Error ? err.message : 'Gagal membaca log Nginx');
      } finally {
        setLogLoading(false);
      }
    },
    [deviceId, onNotify]
  );

  const openLogs = (site?: string, source?: NginxSiteSource) => {
    setLogSite(site);
    setLogSource(source);
    setLogType('error');
    setLogModalOpen(true);
    void fetchLogs('error', site, source);
  };

  const openCreateFromWwwroot = (dir: NginxWwwrootDir) => {
    const slug = dir.name.replace(/[^a-zA-Z0-9._-]/g, '');
    setNewName(slug || dir.name);
    setNewMode(defaultPhpHandler ? 'php' : 'static');
    setNewServerName(dir.name.includes('.') ? dir.name : '_');
    setNewRootPath(dir.path);
    setNewSource('auto');
    setNewPhpHandler(defaultPhpHandler);
    setReplaceStopped(false);
    setRootPathTouched(true);
    setCreateRootDir(false);
    setPickerOpen(false);
    setNewSubfolderName('');
    setCreateOpen(true);
    api
      .listWebRootCandidates(deviceId)
      .then((res) => setRootCandidates(res.candidates || []))
      .catch(() => setRootCandidates([]));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-4">
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-cyan-500/15 p-2.5 text-cyan-400">
            <Globe className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-slate-100">Websites (Nginx)</h2>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
                  nginxStatus === 'active'
                    ? 'bg-emerald-500/15 text-emerald-300'
                    : 'bg-rose-500/15 text-rose-300'
                }`}
              >
                {nginxStatus}
              </span>
              {nginxEnv?.flavor === 'aapanel' && (
                <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
                  aaPanel Nginx
                </span>
              )}
            </div>
            <p className="text-xs text-slate-400">
              Edit config otomatis membuat backup <code>.bak</code> &amp; validasi{' '}
              <code>nginx -t</code> sebelum reload.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => openLogs(undefined)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
          >
            <FileText className="h-3.5 w-3.5 text-cyan-400" />
            Global Logs
          </button>
          <button
            onClick={handleTest}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            Test Config
          </button>
          <button
            onClick={handleReload}
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
          >
            <RotateCw className="h-3.5 w-3.5 text-amber-400" />
            Reload
          </button>
          <button
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500"
          >
            <Plus className="h-3.5 w-3.5" />
            Tambah Site
          </button>
          <button
            onClick={loadSites}
            disabled={loading}
            className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-800/90 bg-[#0f172a]/90">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-slate-800 bg-slate-900/70 text-[11px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-4 py-3">Site</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Mode</th>
                <th className="px-4 py-3">Port</th>
                <th className="hidden px-4 py-3 md:table-cell">Target / Root</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {loading && sites.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                    Memuat daftar virtual host Nginx...
                  </td>
                </tr>
              ) : sites.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    Tidak ada site di /etc/nginx/sites-available, /etc/nginx/conf.d, maupun /www/server/panel/vhost/nginx.
                  </td>
                </tr>
              ) : (
                sites.map((site) => (
                  <tr key={`${site.source || 'nginx'}:${site.name}`} className="hover:bg-slate-800/40">
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5 font-mono font-semibold text-slate-100">
                        <span>{site.name}</span>
                        {site.source === 'aapanel' && (
                          <span
                            title={site.configPath || '/www/server/panel/vhost/nginx'}
                            className="rounded bg-amber-500/15 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-amber-300"
                          >
                            aaPanel
                          </span>
                        )}
                        {site.source === 'conf.d' && (
                          <span
                            title={site.configPath || '/etc/nginx/conf.d'}
                            className="rounded bg-sky-500/15 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-sky-300"
                          >
                            conf.d
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {site.serverNames.join(', ') || '_'}
                        {site.hasBackup && (
                          <span className="ml-2 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                            .bak
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase ${
                          site.stopped
                            ? 'bg-amber-500/15 text-amber-300'
                            : site.enabled
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-slate-700/70 text-slate-400'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            site.stopped
                              ? 'bg-amber-400'
                              : site.enabled
                                ? 'bg-emerald-400'
                                : 'bg-slate-500'
                          }`}
                        />
                        {site.stopped ? 'Stopped' : site.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] uppercase text-cyan-300">
                        {site.mode}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-300">
                      {site.listenPorts.join(', ') || '-'}
                    </td>
                    <td className="hidden max-w-xs truncate px-4 py-3 font-mono text-slate-400 md:table-cell">
                      {site.target.startsWith('/') && onOpenFolder ? (
                        <button
                          onClick={() => onOpenFolder(site.target)}
                          className="truncate text-left text-slate-400 transition hover:text-cyan-300 hover:underline"
                          title={`Buka folder ${site.target}`}
                        >
                          {site.target}
                        </button>
                      ) : (
                        site.target
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-end gap-1">
                        {site.enabled && !site.stopped && (() => {
                          const url = getVisitUrl(site, deviceHost);
                          if (!url) return null;
                          return (
                            <a
                              href={url}
                              target="_blank"
                              rel="noopener noreferrer"
                              title={`Kunjungi ${url}`}
                              className="rounded-md p-1.5 text-emerald-400 transition hover:bg-emerald-500/15 hover:text-emerald-300"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                            </a>
                          );
                        })()}
                        {site.target.startsWith('/') && !site.stopped && onOpenFolder && (
                          <button
                            onClick={() => onOpenFolder(site.target)}
                            title={`Buka Folder Root (${site.target})`}
                            className="rounded-md p-1.5 text-slate-400 hover:bg-cyan-500/15 hover:text-cyan-300"
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          onClick={() => handleToggle(site)}
                          disabled={busy}
                          title={
                            site.stopped
                              ? 'Aktifkan / Atur Ulang Site'
                              : site.enabled
                                ? 'Nonaktifkan'
                                : 'Aktifkan'
                          }
                          className={`rounded-md p-1.5 transition ${
                            site.stopped
                              ? 'text-amber-400 hover:bg-emerald-500/15 hover:text-emerald-300'
                              : site.enabled
                                ? 'text-emerald-400 hover:bg-rose-500/15 hover:text-rose-300'
                                : 'text-slate-500 hover:bg-emerald-500/15 hover:text-emerald-300'
                          }`}
                        >
                          <Power className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => openEditor(site)}
                          title="Edit Config"
                          className="rounded-md p-1.5 text-slate-400 hover:bg-cyan-500/15 hover:text-cyan-300"
                        >
                          <Code2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => openLogs(site.name, site.source)}
                          title="Lihat Logs"
                          className="rounded-md p-1.5 text-slate-400 hover:bg-amber-500/15 hover:text-amber-300"
                        >
                          <FileText className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => setDeleteTarget(site)}
                          title="Hapus Site"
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

      {wwwrootDirs.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-amber-500/25 bg-[#0f172a]/90">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-amber-500/5 px-4 py-3">
            <div>
              <h3 className="text-xs font-semibold text-amber-200">
                Folder Terdeteksi di <code>/www/wwwroot</code> (Belum Punya Config Vhost Aktif)
              </h3>
              <p className="text-[11px] text-slate-400">
                Bekas website aaPanel/manual yang belum terhubung ke virtual host Nginx.
              </p>
            </div>
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
              {wwwrootDirs.length} folder
            </span>
          </div>
          <div className="divide-y divide-slate-800/70">
            {wwwrootDirs.map((dir) => (
              <div
                key={dir.path}
                className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 hover:bg-slate-800/30"
              >
                <div className="min-w-0">
                  <div className="truncate font-mono text-xs font-semibold text-slate-100">
                    {dir.name}
                  </div>
                  <div className="truncate font-mono text-[11px] text-slate-500">{dir.path}</div>
                </div>
                <div className="flex items-center gap-1.5">
                  {onOpenFolder && (
                    <button
                      onClick={() => onOpenFolder(dir.path)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-700"
                    >
                      <FolderOpen className="h-3 w-3 text-cyan-400" />
                      Buka Folder
                    </button>
                  )}
                  <button
                    onClick={() => openCreateFromWwwroot(dir)}
                    className="inline-flex items-center gap-1 rounded-lg bg-cyan-600/90 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-cyan-500"
                  >
                    <Plus className="h-3 w-3" />
                    Buat Config
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Create Site Modal */}
      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-700 bg-[#0f172a] shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  {replaceStopped ? 'Aktifkan / Atur Ulang Site aaPanel' : 'Tambah Site Nginx Baru'}
                </h3>
                <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                  Target otomatis:{' '}
                  {newSource === 'aapanel' || (newSource === 'auto' && nginxEnv?.flavor === 'aapanel')
                    ? '/www/server/panel/vhost/nginx/*.conf'
                    : newSource === 'conf.d'
                      ? '/etc/nginx/conf.d/*.conf'
                      : '/etc/nginx/sites-available/*'}
                </p>
              </div>
              <button
                onClick={() => setCreateOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <form onSubmit={handleCreate} className="space-y-4 p-5">
              {replaceStopped && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  Config aaPanel sebelumnya sedang <strong>Stopped</strong> (<code>/www/server/stop</code>).
                  File lama otomatis di-backup ke <code>.bak</code> dan rollback jika <code>nginx -t</code> gagal.
                </div>
              )}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">Nama Config</label>
                  <input
                    required
                    value={newName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewName(val);
                      if (!rootPathTouched) {
                        const slug = val.trim().replace(/\.conf$/i, '').replace(/[^a-zA-Z0-9._-]/g, '');
                        setNewRootPath(
                          newMode === 'proxy'
                            ? ''
                            : slug
                              ? `${defaultWebRoot}/${slug}`
                              : `${defaultWebRoot}/html`
                        );
                      }
                    }}
                    placeholder="misal: myapp"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">Listen Port</label>
                  <input
                    type="number"
                    required
                    min={1}
                    max={65535}
                    value={newPort}
                    onChange={(e) => setNewPort(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">Tipe Site</label>
                <div className="grid grid-cols-3 gap-2">
                  {(['static', 'php', 'proxy'] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => {
                        setNewMode(m);
                        if (!rootPathTouched) {
                          const slug = newName.trim().replace(/\.conf$/i, '').replace(/[^a-zA-Z0-9._-]/g, '');
                          setNewRootPath(
                            m === 'proxy'
                              ? ''
                              : slug
                                ? `${defaultWebRoot}/${slug}`
                                : `${defaultWebRoot}/html`
                          );
                        }
                      }}
                      className={`rounded-lg border py-2 text-xs font-semibold uppercase transition ${
                        newMode === m
                          ? 'border-cyan-500 bg-cyan-500/15 text-cyan-300'
                          : 'border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {m === 'proxy' ? 'Reverse Proxy' : m === 'php' ? 'PHP' : 'Static'}
                    </button>
                  ))}
                </div>
              </div>

              {newMode === 'php' &&
                ((nginxEnv?.phpIncludes.length || 0) > 0 || (nginxEnv?.phpSockets.length || 0) > 0) && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-slate-300">
                      Handler PHP (Terdeteksi Otomatis)
                    </label>
                    <select
                      value={newPhpHandler}
                      onChange={(e) => setNewPhpHandler(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                    >
                      {(nginxEnv?.phpIncludes || []).map((inc) => (
                        <option key={inc} value={inc}>
                          aaPanel: {inc}
                        </option>
                      ))}
                      {(nginxEnv?.phpSockets || []).map((sock) => (
                        <option key={sock} value={sock}>
                          Socket: {sock}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">Server Name</label>
                <input
                  value={newServerName}
                  onChange={(e) => setNewServerName(e.target.value)}
                  placeholder="_ atau domain.local"
                  className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                />
              </div>

              {newMode === 'proxy' && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-300">
                    Target Proxy URL (proxy_pass)
                  </label>
                  <input
                    required
                    value={newProxyPass}
                    onChange={(e) => setNewProxyPass(e.target.value)}
                    placeholder="http://127.0.0.1:8080"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">
                  {newMode === 'proxy'
                    ? 'Root Folder Proyek (Opsional)'
                    : 'Root Folder Site (Document Root)'}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    required={newMode !== 'proxy'}
                    value={newRootPath}
                    onChange={(e) => {
                      setRootPathTouched(true);
                      setNewRootPath(e.target.value);
                    }}
                    placeholder="/var/www/myapp"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                  <button
                    type="button"
                    onClick={openFolderPicker}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-700"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-cyan-400" />
                    Pilih Folder
                  </button>
                </div>

                {/* Quick path presets & detected existing folders */}
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {(['/var/www', '/www/wwwroot'] as const).map((basePath) => {
                    const slug = newName.trim().replace(/[^a-zA-Z0-9._-]/g, '');
                    const fullPath = slug ? `${basePath}/${slug}` : basePath;
                    return (
                      <button
                        key={basePath}
                        type="button"
                        onClick={() => {
                          setRootPathTouched(true);
                          setNewRootPath(fullPath);
                        }}
                        className="rounded border border-slate-700/80 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300 transition hover:border-cyan-500/50 hover:text-cyan-300"
                      >
                        {basePath}
                      </button>
                    );
                  })}
                  {rootCandidates
                    .map((c) => c.sourcePath)
                    .filter((p) => p && p !== '/var/www' && p !== '/www/wwwroot')
                    .slice(0, 4)
                    .map((existingPath) => (
                      <button
                        key={existingPath}
                        type="button"
                        onClick={() => {
                          setRootPathTouched(true);
                          setNewRootPath(existingPath);
                        }}
                        title="Gunakan folder yang sudah ada"
                        className="rounded border border-cyan-500/25 bg-cyan-500/5 px-2 py-0.5 font-mono text-[10px] text-cyan-300 transition hover:border-cyan-500/60"
                      >
                        {existingPath}
                      </button>
                    ))}
                </div>

                <label className="mt-2 inline-flex cursor-pointer items-center gap-2 text-[11px] text-slate-300">
                  <input
                    type="checkbox"
                    checked={createRootDir}
                    onChange={(e) => setCreateRootDir(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 accent-cyan-500"
                  />
                  <span>Buat folder root otomatis di server jika belum ada</span>
                </label>

                {pickerOpen && (
                  <div className="mt-2.5 rounded-xl border border-slate-700 bg-slate-950/90 p-3">
                    <div className="flex items-center justify-between gap-2 pb-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!pickerParent || pickerLoading}
                          onClick={() => pickerParent && void loadPickerDir(pickerParent)}
                          title="Naik satu folder"
                          className="rounded border border-slate-700 bg-slate-800 p-1 text-slate-300 hover:bg-slate-700 disabled:opacity-40"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <span className="truncate font-mono text-[11px] text-cyan-300">
                          {pickerPath}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setPickerOpen(false)}
                        className="rounded p-1 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {pickerError && (
                      <p className="mb-2 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-200">
                        {pickerError}
                      </p>
                    )}

                    <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-slate-800 bg-slate-900/60 p-1.5">
                      {pickerLoading ? (
                        <div className="py-3 text-center text-[11px] text-slate-400">
                          Memuat folder...
                        </div>
                      ) : pickerDirs.length === 0 ? (
                        <div className="py-3 text-center text-[11px] text-slate-500">
                          Tidak ada subfolder.
                        </div>
                      ) : (
                        pickerDirs.map((dir) => (
                          <button
                            key={dir.path}
                            type="button"
                            onClick={() => void loadPickerDir(dir.path)}
                            className="flex w-full items-center gap-2 rounded px-2 py-1 text-left font-mono text-[11px] text-slate-200 hover:bg-slate-800"
                          >
                            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                            <span className="truncate">{dir.name}</span>
                          </button>
                        ))
                      )}
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <input
                        value={newSubfolderName}
                        onChange={(e) => setNewSubfolderName(e.target.value)}
                        placeholder="Folder baru..."
                        className="min-w-[120px] flex-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus:border-cyan-500"
                      />
                      <button
                        type="button"
                        onClick={() => void handleCreateSubfolder()}
                        disabled={!newSubfolderName.trim() || pickerLoading}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-[11px] text-slate-200 hover:bg-slate-700 disabled:opacity-40"
                      >
                        <FolderPlus className="h-3.5 w-3.5 text-emerald-400" />
                        Buat
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setRootPathTouched(true);
                          setNewRootPath(pickerPath);
                          setPickerOpen(false);
                        }}
                        className="rounded-lg bg-cyan-600 px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-cyan-500"
                      >
                        Pilih Folder Ini
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                >
                  {busy ? 'Menyimpan...' : 'Buat & Aktifkan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Config Editor Modal */}
      {editingSite && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="flex max-h-[88vh] w-full max-w-4xl flex-col rounded-2xl border border-slate-700 bg-[#0f172a] shadow-2xl">
            <div className="flex items-center justify-between border-b border-slate-800 px-5 py-3.5">
              <div>
                <h3 className="font-mono text-sm font-semibold text-slate-100">
                  {editingSite.configPath || `/etc/nginx/sites-available/${editingSite.name}`}
                </h3>
                <p className="text-[11px] text-slate-400">
                  Otomatis backup ke <code>.bak</code> &amp; rollback jika <code>nginx -t</code> gagal.
                </p>
              </div>
              <button
                onClick={() => setEditingSite(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <textarea
              value={editorContent}
              onChange={(e) => setEditorContent(e.target.value)}
              spellCheck={false}
              className="min-h-[380px] flex-1 bg-[#070b14] p-4 font-mono text-xs leading-relaxed text-emerald-200 outline-none"
            />
            <div className="flex items-center justify-end gap-2 border-t border-slate-800 px-5 py-3">
              <button
                onClick={() => setEditingSite(null)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
              >
                Batal
              </button>
              <button
                onClick={handleSaveConfig}
                disabled={savingConfig}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-2 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {savingConfig ? 'Memvalidasi...' : 'Simpan & Reload'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Logs Modal */}
      {logModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
          <div className="flex max-h-[85vh] w-full max-w-4xl flex-col rounded-2xl border border-slate-700 bg-[#0f172a] shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  Nginx Logs {logSite ? `(${logSite})` : '(Global)'}
                </h3>
                <p className="font-mono text-[11px] text-slate-500">{logFile}</p>
              </div>
              <div className="flex items-center gap-2">
                {(['error', 'access'] as const).map((t) => (
                  <button
                    key={t}
                    onClick={() => {
                      setLogType(t);
                      void fetchLogs(t, logSite, logSource);
                    }}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold uppercase ${
                      logType === t
                        ? 'bg-cyan-600 text-white'
                        : 'border border-slate-700 bg-slate-800 text-slate-300'
                    }`}
                  >
                    {t}
                  </button>
                ))}
                <button
                  onClick={() => fetchLogs(logType, logSite, logSource)}
                  className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${logLoading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  onClick={() => setLogModalOpen(false)}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto bg-[#070b14] p-4">
              <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-slate-300">
                {logLoading ? 'Memuat log...' : logContent}
              </pre>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        open={Boolean(deleteTarget)}
        title={`Hapus site Nginx "${deleteTarget?.name || ''}"?`}
        message={`File config ${deleteTarget?.configPath || ''} akan dihapus dari Nginx, lalu Nginx di-reload.`}
        confirmLabel="Hapus Site"
        danger
        onCancel={() => setDeleteTarget(null)}
        onConfirm={async () => {
          if (!deleteTarget) return;
          try {
            await api.deleteNginxSite(deviceId, deleteTarget.name, deleteTarget.source);
            onNotify('success', `Site "${deleteTarget.name}" dihapus`);
            await loadSites();
          } catch (err) {
            onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus site');
          } finally {
            setDeleteTarget(null);
          }
        }}
      />
    </div>
  );
}
