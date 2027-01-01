import { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  FileText,
  KeyRound,
  LogOut,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  Save,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api';
import type {
  CloudflareApiTunnelItem,
  CloudflareIngressRule,
  CloudflareLocalTunnelItem,
  CloudflareOauthState,
  CloudflareStatusResponse,
  CloudflareTunnelDnsRecord,
} from '../types';

interface CloudflareTunnelModalProps {
  deviceId: string;
  onClose: () => void;
  onNotify: (type: 'success' | 'error', msg: string) => void;
  onChanged?: () => void;
}

type ModalTab = 'auth' | 'api' | 'local' | 'logs';

function tunnelStatusColor(status: string) {
  const s = (status || '').toLowerCase();
  if (s === 'healthy') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
  if (s === 'degraded') return 'border-amber-500/30 bg-amber-500/10 text-amber-300';
  if (s === 'down') return 'border-rose-500/30 bg-rose-500/10 text-rose-300';
  return 'border-slate-700 bg-slate-900 text-slate-400';
}

export function CloudflareTunnelModal({
  deviceId,
  onClose,
  onNotify,
  onChanged,
}: CloudflareTunnelModalProps) {
  const [tab, setTab] = useState<ModalTab>('auth');
  const [status, setStatus] = useState<CloudflareStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  // OAuth Login state
  const [oauthState, setOauthState] = useState<CloudflareOauthState | null>(null);

  // API Token Login state
  const [apiTokenInput, setApiTokenInput] = useState('');
  const [accountIdInput, setAccountIdInput] = useState('');
  const [apiAccounts, setApiAccounts] = useState<Array<{ id: string; name: string }>>([]);

  // API Tunnels state
  const [apiTunnels, setApiTunnels] = useState<CloudflareApiTunnelItem[]>([]);
  const [apiTunnelsLoading, setApiTunnelsLoading] = useState(false);
  const [apiSearch, setApiSearch] = useState('');
  const [apiFilter, setApiFilter] = useState<'all' | 'healthy' | 'inactive' | 'remote' | 'local'>('all');
  const [newApiTunnelName, setNewApiTunnelName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renamingValue, setRenamingValue] = useState('');
  const [selectedApiTunnel, setSelectedApiTunnel] = useState<CloudflareApiTunnelItem | null>(null);
  const [apiRules, setApiRules] = useState<CloudflareIngressRule[]>([]);
  const [apiRulesLoading, setApiRulesLoading] = useState(false);
  const [syncDns, setSyncDns] = useState(true);
  const [zones, setZones] = useState<Array<{ id: string; name: string; status: string }>>([]);
  const [dnsReport, setDnsReport] = useState<Array<{ hostname: string; status: string; message: string }>>([]);
  const [tunnelDnsRecords, setTunnelDnsRecords] = useState<CloudflareTunnelDnsRecord[]>([]);
  const [tunnelDnsLoading, setTunnelDnsLoading] = useState(false);
  const [newDnsHostname, setNewDnsHostname] = useState('');

  // Local Tunnels state
  const [localTunnels, setLocalTunnels] = useState<CloudflareLocalTunnelItem[]>([]);
  const [localLoading, setLocalLoading] = useState(false);
  const [newLocalTunnelName, setNewLocalTunnelName] = useState('');
  const [routeDnsHost, setRouteDnsHost] = useState('');
  const [localConfigRaw, setLocalConfigRaw] = useState('');
  const [localConfigMode, setLocalConfigMode] = useState<'visual' | 'yaml'>('visual');
  const [localTunnelId, setLocalTunnelId] = useState('');
  const [localCredFile, setLocalCredFile] = useState('');
  const [localRules, setLocalRules] = useState<CloudflareIngressRule[]>([]);

  // Logs
  const [logs, setLogs] = useState('');
  const [logsLoading, setLogsLoading] = useState(false);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.getCloudflareStatus(deviceId);
      setStatus(res);
      if (res.oauthSession) setOauthState(res.oauthSession);
      return res;
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat status Cloudflare Tunnel');
      return null;
    } finally {
      setLoading(false);
    }
  }, [deviceId, onNotify]);

  const loadApiTunnels = useCallback(async () => {
    setApiTunnelsLoading(true);
    try {
      const [tRes, zRes, aRes] = await Promise.all([
        api.listCloudflareApiTunnels(deviceId),
        api.listCloudflareApiZones(deviceId).catch(() => ({ zones: [] })),
        api.listCloudflareApiAccounts(deviceId).catch(() => ({ accounts: [] })),
      ]);
      setApiTunnels(tRes.tunnels);
      setZones(zRes.zones);
      if (aRes.accounts.length > 0) setApiAccounts(aRes.accounts);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membaca daftar tunnel dari Cloudflare API');
    } finally {
      setApiTunnelsLoading(false);
    }
  }, [deviceId, onNotify]);

  const loadLocalData = useCallback(async () => {
    setLocalLoading(true);
    try {
      const [tRes, cRes] = await Promise.all([
        api.listCloudflareLocalTunnels(deviceId).catch(() => ({ tunnels: [] })),
        api.getCloudflareLocalConfig(deviceId),
      ]);
      setLocalTunnels(tRes.tunnels);
      setLocalConfigRaw(cRes.content || '');
      setLocalTunnelId(cRes.parsed.tunnelId || tRes.tunnels[0]?.id || '');
      setLocalCredFile(
        cRes.parsed.credentialsFile ||
          (tRes.tunnels[0]?.id ? `/root/.cloudflared/${tRes.tunnels[0].id}.json` : '')
      );
      setLocalRules(
        cRes.parsed.ingress.length > 0
          ? cRes.parsed.ingress.filter((r) => Boolean(r.hostname))
          : []
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat tunnel lokal');
    } finally {
      setLocalLoading(false);
    }
  }, [deviceId, onNotify]);

  const loadLogs = useCallback(async () => {
    setLogsLoading(true);
    try {
      const res = await api.getCloudflareLogs(deviceId, 160);
      setLogs(res.logs);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memuat log cloudflared');
    } finally {
      setLogsLoading(false);
    }
  }, [deviceId, onNotify]);

  useEffect(() => {
    void loadStatus().then((st) => {
      if (!st) return;
      if (st.apiAuth.connected) {
        setTab('api');
        void loadApiTunnels();
      } else if (st.oauthCertExists) {
        setTab('local');
        void loadLocalData();
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-poll OAuth browser login while waiting
  useEffect(() => {
    if (!oauthState || (oauthState.status !== 'starting' && oauthState.status !== 'waiting')) {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const next = await api.pollCloudflareOauth(deviceId);
        setOauthState(next);
        if (next.status === 'success') {
          window.clearInterval(timer);
          onNotify('success', 'Login OAuth Cloudflare berhasil! cert.pem tersimpan di server.');
          await loadStatus();
          onChanged?.();
          setTab('local');
          void loadLocalData();
        } else if (next.status === 'error') {
          window.clearInterval(timer);
        }
      } catch {
        // ignore transient poll errors
      }
    }, 2500);
    return () => window.clearInterval(timer);
  }, [oauthState, deviceId, loadStatus, loadLocalData, onNotify, onChanged]);

  const copyText = (text: string, label: string) => {
    void navigator.clipboard.writeText(text).then(
      () => onNotify('success', `${label} disalin ke clipboard`),
      () => onNotify('error', `Gagal menyalin ${label}`)
    );
  };

  const handleInstallBinary = async () => {
    setBusy(true);
    try {
      await api.installCloudflaredBinary(deviceId);
      onNotify('success', 'Binary cloudflared berhasil dipasang!');
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memasang cloudflared');
    } finally {
      setBusy(false);
    }
  };

  const handleServiceAction = async (
    action: 'start' | 'stop' | 'restart' | 'enable' | 'disable' | 'uninstall'
  ) => {
    setBusy(true);
    try {
      const res = await api.cloudflareServiceAction(deviceId, action);
      onNotify('success', res.output || `Service cloudflared: ${action}`);
      await loadStatus();
      onChanged?.();
      if (tab === 'logs') await loadLogs();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : `Gagal menjalankan ${action}`);
    } finally {
      setBusy(false);
    }
  };

  const handleStartOauth = async () => {
    setBusy(true);
    try {
      const res = await api.startCloudflareOauth(deviceId);
      setOauthState(res);
      if (res.url) {
        onNotify('success', 'Link login Cloudflare siap! Klik buka link di bawah untuk mengotorisasi.');
      }
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memulai login OAuth Cloudflare');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelOauth = async () => {
    setBusy(true);
    try {
      await api.cancelCloudflareOauth(deviceId);
      setOauthState(null);
      onNotify('success', 'Sesi login OAuth dibatalkan');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membatalkan login');
    } finally {
      setBusy(false);
    }
  };

  const handleLogoutOauth = async () => {
    setBusy(true);
    try {
      const res = await api.logoutCloudflareOauth(deviceId);
      onNotify('success', res.output);
      setOauthState(null);
      setLocalTunnels([]);
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal logout OAuth');
    } finally {
      setBusy(false);
    }
  };

  const handleApiLogin = async () => {
    if (!apiTokenInput.trim()) {
      onNotify('error', 'Masukkan API Token Cloudflare terlebih dahulu');
      return;
    }
    setBusy(true);
    try {
      const res = await api.loginCloudflareApi(deviceId, {
        apiToken: apiTokenInput.trim(),
        accountId: accountIdInput.trim() || undefined,
      });
      setApiTokenInput('');
      setApiAccounts(res.accounts);
      onNotify('success', `Login Cloudflare berhasil (${res.auth.accountName || res.auth.accountId})`);
      await loadStatus();
      onChanged?.();
      setTab('api');
      void loadApiTunnels();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal login API Token Cloudflare');
    } finally {
      setBusy(false);
    }
  };

  const handleSwitchAccount = async (accId: string) => {
    const found = apiAccounts.find((a) => a.id === accId);
    setBusy(true);
    try {
      await api.switchCloudflareAccount(deviceId, {
        accountId: accId,
        accountName: found?.name || accId,
      });
      setSelectedApiTunnel(null);
      await loadStatus();
      await loadApiTunnels();
      onNotify('success', `Berpindah ke akun ${found?.name || accId}`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengganti akun');
    } finally {
      setBusy(false);
    }
  };

  const handleLogoutApi = async () => {
    setBusy(true);
    try {
      await api.logoutCloudflareApi(deviceId);
      setApiTunnels([]);
      setSelectedApiTunnel(null);
      setZones([]);
      onNotify('success', 'Logout API Token Cloudflare berhasil');
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal logout API Token');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateApiTunnel = async () => {
    if (!newApiTunnelName.trim()) {
      onNotify('error', 'Masukkan nama tunnel baru');
      return;
    }
    setBusy(true);
    try {
      await api.createCloudflareApiTunnel(deviceId, newApiTunnelName.trim());
      setNewApiTunnelName('');
      onNotify('success', 'Tunnel baru berhasil dibuat di Cloudflare!');
      await loadApiTunnels();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membuat tunnel');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteApiTunnel = async (t: CloudflareApiTunnelItem) => {
    if (!window.confirm(`Hapus tunnel "${t.name}" dari Cloudflare?`)) return;
    setBusy(true);
    try {
      await api.deleteCloudflareApiTunnel(deviceId, t.id);
      if (selectedApiTunnel?.id === t.id) setSelectedApiTunnel(null);
      onNotify('success', `Tunnel "${t.name}" dihapus`);
      await loadApiTunnels();
      await loadStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus tunnel');
    } finally {
      setBusy(false);
    }
  };

  const handleRenameApiTunnel = async (t: CloudflareApiTunnelItem) => {
    if (!renamingValue.trim() || renamingValue.trim() === t.name) {
      setRenamingId(null);
      return;
    }
    setBusy(true);
    try {
      const res = await api.renameCloudflareApiTunnel(deviceId, t.id, renamingValue.trim());
      setRenamingId(null);
      onNotify('success', `Nama tunnel diubah menjadi "${res.tunnel.name}"`);
      if (selectedApiTunnel?.id === t.id) {
        setSelectedApiTunnel({ ...selectedApiTunnel, name: res.tunnel.name });
      }
      await loadApiTunnels();
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal mengubah nama tunnel');
    } finally {
      setBusy(false);
    }
  };

  const loadTunnelDns = useCallback(
    async (tunnelId: string) => {
      setTunnelDnsLoading(true);
      try {
        const res = await api.listCloudflareTunnelDns(deviceId, tunnelId);
        setTunnelDnsRecords(res.records);
      } catch {
        setTunnelDnsRecords([]);
      } finally {
        setTunnelDnsLoading(false);
      }
    },
    [deviceId]
  );

  const openApiTunnelConfig = async (t: CloudflareApiTunnelItem) => {
    setSelectedApiTunnel(t);
    setDnsReport([]);
    setApiRulesLoading(true);
    void loadTunnelDns(t.id);
    try {
      const cfg = await api.getCloudflareApiTunnelConfig(deviceId, t.id);
      setApiRules(cfg.ingress.filter((r) => Boolean(r.hostname)));
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membaca Public Hostnames');
      setApiRules([]);
    } finally {
      setApiRulesLoading(false);
    }
  };

  const handleAddSingleDns = async () => {
    if (!selectedApiTunnel || !newDnsHostname.trim()) {
      onNotify('error', 'Isi hostname terlebih dahulu (mis: app.domainanda.com)');
      return;
    }
    setBusy(true);
    try {
      const res = await api.addCloudflareTunnelDns(deviceId, selectedApiTunnel.id, newDnsHostname.trim());
      setNewDnsHostname('');
      onNotify('success', res.result.message);
      await loadTunnelDns(selectedApiTunnel.id);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menambahkan DNS CNAME');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteSingleDns = async (rec: CloudflareTunnelDnsRecord) => {
    if (!selectedApiTunnel) return;
    if (!window.confirm(`Hapus DNS CNAME ${rec.name}?`)) return;
    setBusy(true);
    try {
      await api.deleteCloudflareTunnelDns(deviceId, selectedApiTunnel.id, rec.zoneId, rec.id);
      onNotify('success', `DNS CNAME ${rec.name} dihapus`);
      await loadTunnelDns(selectedApiTunnel.id);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus DNS CNAME');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveApiConfig = async () => {
    if (!selectedApiTunnel) return;
    setBusy(true);
    setDnsReport([]);
    try {
      const res = await api.saveCloudflareApiTunnelConfig(deviceId, selectedApiTunnel.id, {
        ingress: apiRules,
        syncDns,
      });
      setDnsReport(res.dnsResults || []);
      onNotify('success', 'Public Hostnames berhasil disimpan ke Cloudflare!');
      await Promise.all([loadApiTunnels(), loadTunnelDns(selectedApiTunnel.id)]);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan Public Hostnames');
    } finally {
      setBusy(false);
    }
  };

  const handleDeployApiTunnel = async (t: CloudflareApiTunnelItem) => {
    setBusy(true);
    try {
      const res = await api.deployCloudflareApiTunnel(deviceId, t.id, t.name);
      onNotify('success', res.output);
      await loadStatus();
      await loadApiTunnels();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menjalankan tunnel di server');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateLocalTunnel = async () => {
    if (!newLocalTunnelName.trim()) {
      onNotify('error', 'Masukkan nama tunnel lokal');
      return;
    }
    setBusy(true);
    try {
      const res = await api.createCloudflareLocalTunnel(deviceId, newLocalTunnelName.trim());
      setNewLocalTunnelName('');
      onNotify('success', res.output || 'Tunnel lokal berhasil dibuat');
      await loadLocalData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membuat tunnel lokal');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteLocalTunnel = async (t: CloudflareLocalTunnelItem) => {
    if (!window.confirm(`Hapus tunnel lokal "${t.name}"?`)) return;
    setBusy(true);
    try {
      const res = await api.deleteCloudflareLocalTunnel(deviceId, t.id);
      onNotify('success', res.output);
      await loadLocalData();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menghapus tunnel lokal');
    } finally {
      setBusy(false);
    }
  };

  const handleRouteLocalDns = async (t: CloudflareLocalTunnelItem) => {
    if (!routeDnsHost.trim()) {
      onNotify('error', 'Isi hostname terlebih dahulu (mis: app.domainanda.com)');
      return;
    }
    setBusy(true);
    try {
      const res = await api.routeCloudflareLocalDns(deviceId, t.id, routeDnsHost.trim());
      onNotify('success', res.output || 'DNS Route berhasil dibuat');
      setRouteDnsHost('');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal membuat DNS route');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveLocalConfig = async () => {
    setBusy(true);
    try {
      const res =
        localConfigMode === 'yaml'
          ? await api.saveCloudflareLocalConfig(deviceId, { content: localConfigRaw, restartService: true })
          : await api.saveCloudflareLocalConfig(deviceId, {
              tunnelId: localTunnelId,
              credentialsFile: localCredFile || undefined,
              ingress: localRules,
              restartService: true,
            });
      setLocalConfigRaw(res.content);
      onNotify('success', res.output);
      await loadStatus();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal menyimpan config.yml');
    } finally {
      setBusy(false);
    }
  };

  const handleDeployLocalTunnel = async (t: CloudflareLocalTunnelItem) => {
    setBusy(true);
    try {
      const res = await api.deployCloudflareLocalTunnel(deviceId, t.id, {
        name: t.name,
        ingress: localRules.length > 0 ? localRules : undefined,
      });
      onNotify('success', res.output);
      await loadStatus();
      onChanged?.();
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Gagal memasang service cloudflared');
    } finally {
      setBusy(false);
    }
  };

  const updateRule = (
    list: CloudflareIngressRule[],
    setter: (next: CloudflareIngressRule[]) => void,
    idx: number,
    patch: Partial<CloudflareIngressRule> & { noTLSVerify?: boolean; httpHostHeader?: string }
  ) => {
    const next = list.map((item, i) => {
      if (i !== idx) return item;
      const { noTLSVerify, httpHostHeader, ...rest } = patch;
      const updated: CloudflareIngressRule = { ...item, ...rest };
      if (noTLSVerify !== undefined || httpHostHeader !== undefined) {
        const nextOrigin = { ...(item.originRequest || {}) };
        if (noTLSVerify !== undefined) nextOrigin.noTLSVerify = noTLSVerify;
        if (httpHostHeader !== undefined) {
          if (httpHostHeader) nextOrigin.httpHostHeader = httpHostHeader;
          else delete nextOrigin.httpHostHeader;
        }
        updated.originRequest = nextOrigin;
      }
      return updated;
    });
    setter(next);
  };

  const renderRuleEditor = (
    rules: CloudflareIngressRule[],
    setter: (next: CloudflareIngressRule[]) => void
  ) => (
    <div className="space-y-2">
      {rules.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-700 p-3 text-center text-[11px] text-slate-500">
          Belum ada Public Hostname. Klik "+ Tambah Rule" untuk mengarahkan domain ke service lokal.
        </div>
      ) : (
        rules.map((r, idx) => (
          <div
            key={idx}
            className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-2.5"
          >
            <div className="grid gap-2 sm:grid-cols-12">
              <input
                value={r.hostname || ''}
                onChange={(e) => updateRule(rules, setter, idx, { hostname: e.target.value })}
                placeholder="app.domainanda.com"
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-100 outline-none focus:border-cyan-500 sm:col-span-4"
              />
              <input
                value={r.path || ''}
                onChange={(e) => updateRule(rules, setter, idx, { path: e.target.value || undefined })}
                placeholder="/path (opsional)"
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] text-slate-100 outline-none focus:border-cyan-500 sm:col-span-2"
              />
              <input
                value={r.service}
                onChange={(e) => updateRule(rules, setter, idx, { service: e.target.value })}
                placeholder="http://127.0.0.1:80"
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus:border-cyan-500 sm:col-span-4"
              />
              <div className="flex items-center justify-between gap-2 sm:col-span-2">
                <label className="flex items-center gap-1 text-[10px] text-slate-400">
                  <input
                    type="checkbox"
                    checked={Boolean(r.originRequest?.noTLSVerify)}
                    onChange={(e) => updateRule(rules, setter, idx, { noTLSVerify: e.target.checked })}
                  />
                  NoTLS
                </label>
                <button
                  onClick={() => setter(rules.filter((_, i) => i !== idx))}
                  className="rounded p-1 text-rose-400 hover:bg-rose-500/15"
                  title="Hapus rule"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <input
                value={r.originRequest?.httpHostHeader || ''}
                onChange={(e) =>
                  updateRule(rules, setter, idx, { httpHostHeader: e.target.value })
                }
                placeholder="HTTP Host Header (opsional, mis. untuk vhost Nginx/aaPanel)"
                className="flex-1 rounded-lg border border-slate-800 bg-slate-900/70 px-2.5 py-1 text-[10px] text-slate-200 outline-none focus:border-cyan-500"
              />
            </div>
          </div>
        ))
      )}
      <div className="flex flex-wrap items-center gap-1.5 pt-1">
        <button
          onClick={() => setter([...rules, { hostname: '', service: 'http://127.0.0.1:80' }])}
          className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/20"
        >
          <Plus className="h-3 w-3" />
          Tambah Rule
        </button>
        <button
          onClick={() => setter([...rules, { hostname: '', service: 'http://127.0.0.1:81' }])}
          className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
        >
          + CasaOS (:81)
        </button>
        <button
          onClick={() => setter([...rules, { hostname: '', service: 'http://127.0.0.1:8088' }])}
          className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
        >
          + FluffyChat (:8088)
        </button>
        <button
          onClick={() => setter([...rules, { hostname: '', service: 'ssh://localhost:22' }])}
          className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800"
        >
          + SSH (:22)
        </button>
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2.5 sm:p-4">
      <div className="flex max-h-[92dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700 bg-[#0f172a] shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3 sm:px-5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-orange-500/30 bg-orange-500/10 text-orange-300">
              <Cloud className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-100">Cloudflare Tunnel Controller</h3>
              <p className="text-[11px] text-slate-400">
                Login OAuth browser &amp; API Token terenkripsi — kelola Zero Trust Tunnel, DNS &amp; service
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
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

        {/* Status strip */}
        {status && (
          <div className="space-y-2 border-b border-slate-800/80 bg-slate-950/60 px-4 py-2.5 sm:px-5">
            <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
              <span
                className={`rounded-full border px-2 py-0.5 font-semibold ${
                  status.cloudflaredInstalled
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                }`}
              >
                {status.cloudflaredInstalled
                  ? `cloudflared (${status.arch})`
                  : `cloudflared belum terpasang (${status.arch})`}
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 font-semibold ${
                  status.serviceActive === 'active'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-slate-700 bg-slate-900 text-slate-400'
                }`}
              >
                Service: {status.serviceActive === 'active' ? 'ON' : status.serviceActive}
                {status.serviceMode !== 'unknown' ? ` (${status.serviceMode})` : ''}
              </span>
              {status.oauthCertExists && (
                <span className="rounded-full border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 font-semibold text-cyan-300">
                  OAuth cert.pem: Aktif
                </span>
              )}
              {status.apiAuth.connected && (
                <span className="rounded-full border border-orange-500/30 bg-orange-500/10 px-2 py-0.5 font-semibold text-orange-300">
                  API: {status.apiAuth.accountName || status.apiAuth.tokenLabel}
                </span>
              )}
              {status.apiAuth.selectedTunnelName && (
                <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-300">
                  Tunnel aktif: {status.apiAuth.selectedTunnelName}
                </span>
              )}
            </div>

            {!status.cloudflaredInstalled ? (
              status.dockerContainer || status.processRunning ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
                  <span>
                    {status.dockerContainer ? (
                      <>
                        Tunnel Cloudflare terdeteksi berjalan lewat <strong>Docker container</strong> <code>{status.dockerContainer}</code> ({status.dockerState || 'unknown'}).
                      </>
                    ) : (
                      <>
                        Proses <code>cloudflared</code> terdeteksi aktif (non-systemd): <code className="text-[10px]">{status.processSummary}</code>
                      </>
                    )}
                  </span>
                  <button
                    onClick={() => void handleInstallBinary()}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/20 px-2.5 py-1 text-[10px] font-semibold text-sky-100 hover:bg-sky-500/30 disabled:opacity-60"
                  >
                    <Download className="h-3 w-3" />
                    Install CLI di Host
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                  <span>Binary <code>cloudflared</code> belum terpasang di server ini.</span>
                  <button
                    onClick={() => void handleInstallBinary()}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-orange-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-orange-500 disabled:opacity-60"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Install cloudflared (1-Klik)
                  </button>
                </div>
              )
            ) : (
              status.serviceInstalled && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    onClick={() => void handleServiceAction('start')}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[10px] font-semibold text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-50"
                  >
                    <Play className="h-3 w-3" /> Start
                  </button>
                  <button
                    onClick={() => void handleServiceAction('stop')}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[10px] font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    <Square className="h-3 w-3" /> Stop
                  </button>
                  <button
                    onClick={() => void handleServiceAction('restart')}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                  >
                    <RotateCw className="h-3 w-3" /> Restart
                  </button>
                  <button
                    onClick={() =>
                      void handleServiceAction(status.serviceEnabled === 'enabled' ? 'disable' : 'enable')
                    }
                    disabled={busy}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-300 hover:bg-slate-800 disabled:opacity-50"
                  >
                    Boot: {status.serviceEnabled === 'enabled' ? 'ON' : 'OFF'}
                  </button>
                  <button
                    onClick={() => {
                      if (window.confirm('Uninstall systemd service cloudflared dari server?')) {
                        void handleServiceAction('uninstall');
                      }
                    }}
                    disabled={busy}
                    className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    Uninstall Service
                  </button>
                </div>
              )
            )}
          </div>
        )}

        {/* Tabs */}
        <div className="flex gap-1 overflow-x-auto border-b border-slate-800 px-4 pt-2 sm:px-5">
          {(
            [
              { id: 'auth', label: 'Login & Akun', icon: KeyRound },
              { id: 'api', label: 'Tunnel API (Zero Trust)', icon: Cloud },
              { id: 'local', label: 'Tunnel Lokal (cert.pem)', icon: ShieldCheck },
              { id: 'logs', label: 'Log Service', icon: FileText },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => {
                setTab(id);
                if (id === 'api' && status?.apiAuth.connected) void loadApiTunnels();
                if (id === 'local' && status?.oauthCertExists) void loadLocalData();
                if (id === 'logs') void loadLogs();
              }}
              className={`inline-flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-2 text-xs font-semibold transition ${
                tab === id
                  ? 'border-orange-400 text-orange-200'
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
            <div className="flex items-center justify-center gap-2 py-14 text-slate-400">
              <RefreshCw className="h-4 w-4 animate-spin text-orange-400" />
              Memeriksa status Cloudflare Tunnel...
            </div>
          ) : tab === 'auth' ? (
            <div className="grid gap-4 md:grid-cols-2">
              {/* OAuth Login Card */}
              <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-100">1. Login Browser (OAuth CLI)</h4>
                  {status?.oauthCertExists ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      <CheckCircle2 className="h-3 w-3" /> Terhubung
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-500">Belum login</span>
                  )}
                </div>
                <p className="text-[11px] leading-relaxed text-slate-400">
                  Menjalankan <code className="text-slate-300">cloudflared tunnel login</code> di server dan menampilkan link otorisasi Cloudflare langsung di panel ini.
                </p>

                {status?.oauthCertExists && (
                  <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/5 p-2.5 text-[11px] text-emerald-200">
                    <div>Sertifikat tersimpan: <code>{status.oauthCertPath}</code></div>
                    {status.oauthCertModifiedAt && (
                      <div className="mt-0.5 text-[10px] text-emerald-300/70">
                        Diperbarui: {new Date(status.oauthCertModifiedAt).toLocaleString()}
                      </div>
                    )}
                  </div>
                )}

                {oauthState && (oauthState.status === 'starting' || oauthState.status === 'waiting') && (
                  <div className="space-y-2 rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-3 text-[11px]">
                    <div className="flex items-center gap-2 font-semibold text-cyan-200">
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      Menunggu otorisasi di browser...
                    </div>
                    {oauthState.url && (
                      <div className="space-y-1.5">
                        <a
                          href={oauthState.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-orange-600 px-3 py-2 text-xs font-semibold text-white hover:bg-orange-500"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Buka Halaman Login Cloudflare
                        </a>
                        <div className="flex items-center gap-1.5">
                          <input
                            readOnly
                            value={oauthState.url}
                            className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[10px] text-slate-300"
                          />
                          <button
                            onClick={() => copyText(oauthState.url!, 'Link OAuth')}
                            className="rounded border border-slate-700 bg-slate-900 p-1.5 text-slate-300 hover:bg-slate-800"
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    )}
                    <button
                      onClick={() => void handleCancelOauth()}
                      className="text-[10px] font-semibold text-rose-300 hover:underline"
                    >
                      Batalkan proses login
                    </button>
                  </div>
                )}

                {oauthState?.status === 'error' && oauthState.output && (
                  <pre className="max-h-24 overflow-auto rounded-lg bg-rose-950/50 p-2 text-[10px] text-rose-200 whitespace-pre-wrap">
                    {oauthState.output}
                  </pre>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => void handleStartOauth()}
                    disabled={busy || !status?.cloudflaredInstalled}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {status?.oauthCertExists ? 'Login Ulang OAuth' : 'Mulai Login Cloudflare'}
                  </button>
                  {status?.oauthCertExists && (
                    <button
                      onClick={() => void handleLogoutOauth()}
                      disabled={busy}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Hapus cert.pem
                    </button>
                  )}
                </div>
              </div>

              {/* API Token Login Card */}
              <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/60 p-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-slate-100">2. Login API Token (Zero Trust)</h4>
                  {status?.apiAuth.connected ? (
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      <CheckCircle2 className="h-3 w-3" /> Terhubung
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-500">Belum login</span>
                  )}
                </div>
                <p className="text-[11px] leading-relaxed text-slate-400">
                  Disimpan <strong>terenkripsi AES-256-GCM</strong> di server MyLight Panel. Memungkinkan buat/hapus tunnel, atur Public Hostname, sync DNS CNAME, &amp; deploy service 1-klik.
                </p>

                {status?.apiAuth.connected && (
                  <div className="space-y-2 rounded-xl border border-orange-500/20 bg-orange-500/5 p-2.5 text-[11px] text-orange-100">
                    <div>Token: <code className="text-orange-300">{status.apiAuth.tokenLabel}</code></div>
                    <div>Akun: <strong>{status.apiAuth.accountName || status.apiAuth.accountId}</strong></div>
                    {apiAccounts.length > 1 && (
                      <select
                        value={status.apiAuth.accountId || ''}
                        onChange={(e) => void handleSwitchAccount(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-slate-100"
                      >
                        {apiAccounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}

                <div className="space-y-2">
                  <input
                    type="password"
                    value={apiTokenInput}
                    onChange={(e) => setApiTokenInput(e.target.value)}
                    placeholder="Cloudflare API Token"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-orange-500"
                  />
                  <input
                    value={accountIdInput}
                    onChange={(e) => setAccountIdInput(e.target.value)}
                    placeholder="Account ID (opsional — otomatis dideteksi)"
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-slate-100 outline-none focus:border-orange-500"
                  />
                  <p className="text-[10px] text-slate-500">
                    Izin token yang disarankan: <code>Account &gt; Cloudflare Tunnel &gt; Edit</code> dan <code>Zone &gt; DNS &gt; Edit</code> (plus <code>Zone: Read</code>).{' '}
                    <a
                      href="https://dash.cloudflare.com/profile/api-tokens"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-orange-300 hover:underline"
                    >
                      Buat Token ↗
                    </a>
                  </p>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => void handleApiLogin()}
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-500 disabled:opacity-50"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    {status?.apiAuth.connected ? 'Perbarui Token' : 'Login API Token'}
                  </button>
                  {status?.apiAuth.connected && (
                    <button
                      onClick={() => void handleLogoutApi()}
                      disabled={busy}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/20 disabled:opacity-50"
                    >
                      <LogOut className="h-3.5 w-3.5" />
                      Logout
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : tab === 'api' ? (
            !status?.apiAuth.connected ? (
              <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-8 text-center">
                <KeyRound className="mx-auto mb-2 h-8 w-8 text-slate-600" />
                <p className="text-slate-300">Belum login dengan Cloudflare API Token.</p>
                <button
                  onClick={() => setTab('auth')}
                  className="mt-3 rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-500"
                >
                  Login Sekarang
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={newApiTunnelName}
                    onChange={(e) => setNewApiTunnelName(e.target.value)}
                    placeholder="Nama tunnel baru (mis: stb-rumah)"
                    className="flex-1 min-w-[200px] rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-orange-500"
                  />
                  <button
                    onClick={() => void handleCreateApiTunnel()}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-orange-500 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Buat Tunnel
                  </button>
                  <button
                    onClick={() => void loadApiTunnels()}
                    disabled={apiTunnelsLoading}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${apiTunnelsLoading ? 'animate-spin' : ''}`} />
                    Load Ulang
                  </button>
                </div>

                {/* Search & Filter */}
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[180px]">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                    <input
                      value={apiSearch}
                      onChange={(e) => setApiSearch(e.target.value)}
                      placeholder="Cari nama tunnel, ID, atau hostname..."
                      className="w-full rounded-lg border border-slate-800 bg-slate-950/80 py-1.5 pl-8 pr-3 text-[11px] text-slate-100 outline-none focus:border-orange-500"
                    />
                  </div>
                  <div className="flex flex-wrap gap-1 text-[10px]">
                    {(
                      [
                        { id: 'all', label: `Semua (${apiTunnels.length})` },
                        { id: 'healthy', label: 'Healthy' },
                        { id: 'inactive', label: 'Inactive' },
                        { id: 'remote', label: 'Remote API' },
                        { id: 'local', label: 'Lokal' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        onClick={() => setApiFilter(f.id)}
                        className={`rounded-lg border px-2 py-1 font-medium transition ${
                          apiFilter === f.id
                            ? 'border-orange-500/50 bg-orange-500/15 text-orange-200'
                            : 'border-slate-800 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                {zones.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                    <span>Domain (Zones):</span>
                    {zones.map((z) => (
                      <span key={z.id} className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-slate-300">
                        {z.name}
                      </span>
                    ))}
                  </div>
                )}

                <div className="space-y-2">
                  {apiTunnels
                    .filter((t) => {
                      const q = apiSearch.trim().toLowerCase();
                      const matchQ =
                        !q ||
                        t.name.toLowerCase().includes(q) ||
                        t.id.toLowerCase().includes(q) ||
                        (t.hostnames || []).some((h) => h.toLowerCase().includes(q));
                      if (!matchQ) return false;
                      if (apiFilter === 'healthy') return t.status.toLowerCase() === 'healthy';
                      if (apiFilter === 'inactive') return t.status.toLowerCase() !== 'healthy';
                      if (apiFilter === 'remote') return t.configSrc === 'cloudflare';
                      if (apiFilter === 'local') return t.configSrc !== 'cloudflare';
                      return true;
                    })
                    .map((t) => (
                      <div
                        key={t.id}
                        className={`rounded-xl border p-3 transition ${
                          selectedApiTunnel?.id === t.id
                            ? 'border-orange-500/50 bg-orange-500/5'
                            : 'border-slate-800 bg-slate-950/60'
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {renamingId === t.id ? (
                                <div className="flex items-center gap-1">
                                  <input
                                    value={renamingValue}
                                    onChange={(e) => setRenamingValue(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') void handleRenameApiTunnel(t);
                                      if (e.key === 'Escape') setRenamingId(null);
                                    }}
                                    autoFocus
                                    className="rounded border border-orange-500/60 bg-slate-900 px-2 py-0.5 text-xs text-slate-100 outline-none"
                                  />
                                  <button
                                    onClick={() => void handleRenameApiTunnel(t)}
                                    disabled={busy}
                                    className="rounded bg-orange-600 px-2 py-0.5 text-[10px] font-semibold text-white"
                                  >
                                    Simpan
                                  </button>
                                  <button
                                    onClick={() => setRenamingId(null)}
                                    className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-300"
                                  >
                                    Batal
                                  </button>
                                </div>
                              ) : (
                                <>
                                  <strong className="text-slate-100">{t.name}</strong>
                                  <button
                                    onClick={() => {
                                      setRenamingId(t.id);
                                      setRenamingValue(t.name);
                                    }}
                                    className="rounded p-0.5 text-slate-500 hover:bg-slate-800 hover:text-slate-200"
                                    title="Edit nama tunnel"
                                  >
                                    <Pencil className="h-3 w-3" />
                                  </button>
                                </>
                              )}
                              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${tunnelStatusColor(t.status)}`}>
                                {t.status}
                              </span>
                              <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[9px] font-medium text-slate-400">
                                {t.configSrc === 'cloudflare' ? 'Remote API' : 'Lokal config.yml'}
                              </span>
                              {t.connectionsCount > 0 && (
                                <span className="text-[10px] text-emerald-300">
                                  {t.connectionsCount} koneksi{t.colos.length > 0 ? ` (${t.colos.join(', ')})` : ''}
                                </span>
                              )}
                            </div>
                            <div className="font-mono text-[10px] text-slate-500">{t.id}</div>
                            {t.hostnames && t.hostnames.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {t.hostnames.slice(0, 8).map((h) => (
                                  <a
                                    key={h}
                                    href={`https://${h.replace(/^\*\./, '')}`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="rounded border border-cyan-500/25 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300 hover:bg-cyan-500/20"
                                  >
                                    {h}
                                  </a>
                                ))}
                                {t.hostnames.length > 8 && (
                                  <span className="text-[10px] text-slate-400">
                                    +{t.hostnames.length - 8} lainnya
                                  </span>
                                )}
                              </div>
                            )}
                            {t.connections && t.connections.length > 0 && (
                              <div className="text-[9px] text-slate-500">
                                IP Asal: {Array.from(new Set(t.connections.map((c) => c.originIp).filter(Boolean))).join(', ') || '-'}
                                {t.connections[0]?.clientVersion ? ` · v${t.connections[0].clientVersion}` : ''}
                              </div>
                            )}
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            <button
                              onClick={() => void openApiTunnelConfig(t)}
                              className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-200 hover:bg-cyan-500/20"
                            >
                              Hostname &amp; DNS
                            </button>
                            <button
                              onClick={() => void handleDeployApiTunnel(t)}
                              disabled={busy || !status.cloudflaredInstalled}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                            >
                              <Play className="h-3 w-3" />
                              Jalankan
                            </button>
                            <button
                              onClick={() => void handleDeleteApiTunnel(t)}
                              disabled={busy}
                              className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1 text-rose-300 hover:bg-rose-500/20"
                              title="Hapus tunnel"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    ))}
                  {!apiTunnelsLoading && apiTunnels.length === 0 && (
                    <div className="rounded-xl border border-dashed border-slate-700 p-6 text-center text-slate-500">
                      Belum ada Cloudflare Tunnel di akun ini. Buat tunnel baru di atas.
                    </div>
                  )}
                </div>

                {selectedApiTunnel && (
                  <div className="space-y-4 rounded-2xl border border-cyan-500/30 bg-slate-950/80 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="font-bold text-slate-100">
                          Kelola Public Hostnames &amp; DNS: {selectedApiTunnel.name}
                        </h4>
                        <p className="text-[10px] text-slate-400">
                          Edit/tambah/hapus domain Cloudflare yang mengarah ke server ini (otomatis diakhiri rule 404).
                        </p>
                      </div>
                      <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
                        <input
                          type="checkbox"
                          checked={syncDns}
                          onChange={(e) => setSyncDns(e.target.checked)}
                        />
                        Auto-sync DNS CNAME (proxied)
                      </label>
                    </div>

                    {selectedApiTunnel.configSrc !== 'cloudflare' && (
                      <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-200">
                        Tunnel ini bertipe <strong>Lokal (config.yml)</strong>. Perubahan Public Hostname jarak jauh hanya berlaku untuk tunnel Remote API — gunakan tab <strong>Tunnel Lokal (cert.pem)</strong> untuk mengedit <code>config.yml</code>.
                      </div>
                    )}

                    {apiRulesLoading ? (
                      <div className="py-4 text-center text-slate-400">Memuat aturan ingress dari Cloudflare...</div>
                    ) : (
                      renderRuleEditor(apiRules, setApiRules)
                    )}

                    {dnsReport.length > 0 && (
                      <div className="space-y-1 rounded-xl border border-slate-800 bg-slate-900/70 p-2.5 text-[10px]">
                        <div className="font-semibold text-slate-300">Hasil Sync DNS:</div>
                        {dnsReport.map((d, i) => (
                          <div
                            key={i}
                            className={
                              d.status === 'error'
                                ? 'text-rose-300'
                                : d.status === 'skipped'
                                ? 'text-slate-400'
                                : 'text-emerald-300'
                            }
                          >
                            <code>{d.hostname}</code>: {d.message}
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex justify-end">
                      <button
                        onClick={() => void handleSaveApiConfig()}
                        disabled={busy}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                      >
                        <Save className="h-3.5 w-3.5" />
                        Simpan Public Hostnames ke Cloudflare
                      </button>
                    </div>

                    {/* Linked DNS CNAME Records */}
                    <div className="space-y-2 border-t border-slate-800 pt-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h5 className="text-[11px] font-bold text-slate-200">
                          DNS CNAME Terhubung ({tunnelDnsRecords.length})
                        </h5>
                        <div className="flex items-center gap-1.5">
                          <input
                            value={newDnsHostname}
                            onChange={(e) => setNewDnsHostname(e.target.value)}
                            placeholder="sub.domainanda.com"
                            className="w-44 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[10px] text-slate-100 outline-none focus:border-cyan-500"
                          />
                          <button
                            onClick={() => void handleAddSingleDns()}
                            disabled={busy}
                            className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/20 disabled:opacity-50"
                          >
                            + CNAME
                          </button>
                        </div>
                      </div>
                      {tunnelDnsLoading ? (
                        <div className="text-[10px] text-slate-500">Membaca DNS Zones...</div>
                      ) : tunnelDnsRecords.length === 0 ? (
                        <div className="text-[10px] text-slate-500">
                          Belum ada record CNAME yang mengarah ke <code>{selectedApiTunnel.id}.cfargotunnel.com</code>.
                        </div>
                      ) : (
                        <div className="space-y-1">
                          {tunnelDnsRecords.map((rec) => (
                            <div
                              key={rec.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-2.5 py-1.5 text-[10px]"
                            >
                              <div className="min-w-0">
                                <code className="text-cyan-300">{rec.name}</code>
                                <span className="ml-2 text-slate-500">
                                  ({rec.zoneName}{rec.proxied ? ' · Proxied' : ' · DNS only'})
                                </span>
                              </div>
                              <button
                                onClick={() => void handleDeleteSingleDns(rec)}
                                disabled={busy}
                                className="rounded p-1 text-rose-400 hover:bg-rose-500/15"
                                title="Hapus DNS CNAME"
                              >
                                <Trash2 className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          ) : tab === 'local' ? (
            !status?.oauthCertExists ? (
              <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-8 text-center">
                <ShieldCheck className="mx-auto mb-2 h-8 w-8 text-slate-600" />
                <p className="text-slate-300">Sertifikat OAuth (<code>cert.pem</code>) belum ada di server.</p>
                <button
                  onClick={() => setTab('auth')}
                  className="mt-3 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500"
                >
                  Login Browser (OAuth)
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-orange-500/30 bg-orange-500/10 p-3 text-[11px] text-orange-100">
                  <span className="leading-relaxed">
                    <strong>Info:</strong> Login <code>cert.pem</code> (CLI) hanya bisa menampilkan daftar nama/ID tunnel &amp; memasang service. Untuk <strong>melihat &amp; mengedit isi Public Hostnames</strong> di dalam tunnel (mis. <code>novnc</code>), Cloudflare mewajibkan <strong>API Token</strong>.
                  </span>
                  <button
                    onClick={() => setTab(status?.apiAuth.connected ? 'api' : 'auth')}
                    className="shrink-0 rounded-lg bg-orange-600 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-orange-500"
                  >
                    {status?.apiAuth.connected ? 'Buka Tab Tunnel API' : 'Login API Token'}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={newLocalTunnelName}
                    onChange={(e) => setNewLocalTunnelName(e.target.value)}
                    placeholder="Nama tunnel lokal baru"
                    className="flex-1 min-w-[200px] rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                  />
                  <button
                    onClick={() => void handleCreateLocalTunnel()}
                    disabled={busy}
                    className="inline-flex items-center gap-1 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" /> Buat Tunnel
                  </button>
                  <button
                    onClick={() => void loadLocalData()}
                    disabled={localLoading}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-slate-300 hover:bg-slate-800"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${localLoading ? 'animate-spin' : ''}`} />
                  </button>
                </div>

                <div className="space-y-2">
                  {localTunnels.map((t) => (
                    <div key={t.id} className="rounded-xl border border-slate-800 bg-slate-950/60 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <strong className="text-slate-100">{t.name}</strong>
                          <div className="font-mono text-[10px] text-slate-500">{t.id}</div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <input
                            value={routeDnsHost}
                            onChange={(e) => setRouteDnsHost(e.target.value)}
                            placeholder="host.domain.com"
                            className="w-36 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[10px] text-slate-100"
                          />
                          <button
                            onClick={() => void handleRouteLocalDns(t)}
                            disabled={busy}
                            className="rounded-lg border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-[10px] font-semibold text-cyan-200 hover:bg-cyan-500/20"
                          >
                            Route DNS
                          </button>
                          <button
                            onClick={() => void handleDeployLocalTunnel(t)}
                            disabled={busy}
                            className="rounded-lg bg-emerald-600 px-2.5 py-1 text-[10px] font-semibold text-white hover:bg-emerald-500"
                          >
                            Pasang Service
                          </button>
                          <button
                            onClick={() => void handleDeleteLocalTunnel(t)}
                            disabled={busy}
                            className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1 text-rose-300 hover:bg-rose-500/20"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                  {!localLoading && localTunnels.length === 0 && (
                    <div className="rounded-xl border border-dashed border-slate-700 p-4 text-center text-slate-500">
                      Belum ada tunnel lokal.
                    </div>
                  )}
                </div>

                {/* config.yml editor */}
                <div className="space-y-3 rounded-2xl border border-slate-800 bg-slate-950/70 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="font-bold text-slate-100">Konfigurasi <code>/etc/cloudflared/config.yml</code></h4>
                    <div className="flex gap-1 rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-[10px]">
                      <button
                        onClick={() => setLocalConfigMode('visual')}
                        className={`rounded px-2 py-0.5 font-semibold ${
                          localConfigMode === 'visual' ? 'bg-cyan-600 text-white' : 'text-slate-400'
                        }`}
                      >
                        Visual
                      </button>
                      <button
                        onClick={() => setLocalConfigMode('yaml')}
                        className={`rounded px-2 py-0.5 font-semibold ${
                          localConfigMode === 'yaml' ? 'bg-cyan-600 text-white' : 'text-slate-400'
                        }`}
                      >
                        YAML Raw
                      </button>
                    </div>
                  </div>

                  {localConfigMode === 'visual' ? (
                    <div className="space-y-2">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <input
                          value={localTunnelId}
                          onChange={(e) => setLocalTunnelId(e.target.value)}
                          placeholder="Tunnel ID (UUID)"
                          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-100"
                        />
                        <input
                          value={localCredFile}
                          onChange={(e) => setLocalCredFile(e.target.value)}
                          placeholder="/root/.cloudflared/<id>.json"
                          className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-100"
                        />
                      </div>
                      {renderRuleEditor(localRules, setLocalRules)}
                    </div>
                  ) : (
                    <textarea
                      value={localConfigRaw}
                      onChange={(e) => setLocalConfigRaw(e.target.value)}
                      rows={10}
                      className="w-full rounded-xl border border-slate-700 bg-slate-900 p-3 font-mono text-[11px] text-emerald-200 outline-none focus:border-cyan-500"
                    />
                  )}

                  <div className="flex justify-end">
                    <button
                      onClick={() => void handleSaveLocalConfig()}
                      disabled={busy}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      Validasi &amp; Simpan config.yml
                    </button>
                  </div>
                </div>
              </div>
            )
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-slate-300">Log Service cloudflared (token otomatis disembunyikan)</span>
                <button
                  onClick={() => void loadLogs()}
                  disabled={logsLoading}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                >
                  <RefreshCw className={`h-3 w-3 ${logsLoading ? 'animate-spin' : ''}`} />
                  Refresh Log
                </button>
              </div>
              <pre className="max-h-[55dvh] overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[10px] leading-relaxed text-emerald-200 whitespace-pre-wrap">
                {logsLoading && !logs ? 'Memuat log...' : logs || '(belum ada log)'}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
