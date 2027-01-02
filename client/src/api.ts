import type {
  AaPanelStatusResponse,
  AlertConfig,
  AntiCrashInstallPayload,
  AntiCrashShieldStatus,
  BackupConfig,
  BackupRunEntry,
  BatchCommandResult,
  CleanupAction,
  CronJobItem,
  DatabaseItem,
  DatabaseUserItem,
  DeployHistoryEntry,
  DeploymentItem,
  DeploymentPayload,
  DeviceFormPayload,
  DeviceProfile,
  DockerAction,
  DockerContainerItem,
  DockerImageItem,
  FileEntry,
  FleetSummaryItem,
  GitCommitInfo,
  MigrationMode,
  NetworkInsights,
  NginxSiteSource,
  NginxSiteSummary,
  OpenPortItem,
  PanelSettingsResponse,
  CasaOsConfig,
  CasaOsUserItem,
  CloudflareApiTunnelItem,
  CloudflareIngressRule,
  CloudflareLocalTunnelItem,
  CloudflareOauthState,
  CloudflarePublicAuth,
  CloudflareStatusResponse,
  CloudflareTunnelDnsRecord,
  DockerConfig,
  FluffyChatBackupList,
  FluffyChatMatrixStatus,
  FluffyChatMatrixUsersResponse,
  FluffyChatReleaseInfo,
  FluffyChatStatusResponse,
  PluginHostPreflight,
  PluginItem,
  PowerAction,
  ProcessItem,
  SambaShareItem,
  ServiceAction,
  ServiceItem,
  StorageAnalysis,
  StorageDisksResponse,
  SystemMetrics,
  TelegramBootPendingLogin,
  TelegramBootStatusResponse,
  TelegramControlLevel,
  TestConnectionResponse,
  TunnelHelperStatus,
  UfwStatusResponse,
  WebRootCandidate,
  WebStackConfig,
  WifiNetworkItem,
  WifiNmcliConfig,
  WifiStatusResponse,
} from './types';

declare global {
  interface Window {
    __MYLIGHT_BASE_PATH__?: string;
  }
}

export function getBasePath(): string {
  if (typeof window === 'undefined') return '';
  const raw = window.__MYLIGHT_BASE_PATH__;
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!cleaned) return '';
  return `/${cleaned}`;
}

export function withBasePath(path: string): string {
  const base = getBasePath();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(withBasePath(path), {
    credentials: 'same-origin',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  // Dashboard Auth & Security Gate
  getAuthStatus: () =>
    request<{
      enabled: boolean;
      authenticated: boolean;
      user: string | null;
      gateEnabled?: boolean;
      gatePassed?: boolean;
    }>('/api/auth/status'),
  login: (username: string, password: string) =>
    request<{ ok: true; enabled: boolean; user: string | null }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' }),
  getSecuritySettings: () =>
    request<{
      authEnabled: boolean;
      username: string;
      hasCustomPassword: boolean;
      gateEnabled: boolean;
      gateCode: string;
      updatedAt: string | null;
    }>('/api/auth/security'),
  changePassword: (payload: {
    currentPassword: string;
    newUsername?: string;
    newPassword: string;
  }) =>
    request<{ ok: true; authEnabled: boolean; username: string; message: string }>(
      '/api/auth/change-password',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  updateGateSettings: (payload: { enabled: boolean; gateCode: string }) =>
    request<{ ok: true; gateEnabled: boolean; gateCode: string; message: string }>(
      '/api/auth/gate',
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  // Panel Network (Port / Bind Host) & Local UFW Firewall
  getPanelSettings: () => request<PanelSettingsResponse>('/api/panel/settings'),
  suggestPanelPort: (host: '0.0.0.0' | '127.0.0.1' = '0.0.0.0') =>
    request<{ port: number }>(`/api/panel/suggest-port?host=${encodeURIComponent(host)}`),
  updatePanelNetwork: (payload: {
    port: number;
    host: '0.0.0.0' | '127.0.0.1';
    openUfw?: boolean;
    removeOldUfw?: boolean;
    restartNow?: boolean;
  }) =>
    request<{
      ok: true;
      port: number;
      host: string;
      restarting: boolean;
      autoRestartSupported: boolean;
      ufwResult: { changed: boolean; skippedReason?: string; error?: string };
      suggestedUrls: string[];
      message: string;
    }>('/api/panel/network', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  getPanelUfw: () => request<UfwStatusResponse>('/api/panel/ufw'),
  allowPanelUfw: (payload?: {
    port?: string;
    proto?: 'tcp' | 'udp' | 'any';
    from?: string;
    comment?: string;
  }) =>
    request<{ ok: true; message: string; ufw: UfwStatusResponse }>('/api/panel/ufw/allow', {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  denyPanelUfw: (payload: {
    port: string;
    proto?: 'tcp' | 'udp' | 'any';
    from?: string;
    comment?: string;
    force?: boolean;
  }) =>
    request<{ ok: true; message: string; ufw: UfwStatusResponse }>('/api/panel/ufw/deny', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deletePanelUfwRule: (num: number, force = false) =>
    request<{ ok: true; message: string; ufw: UfwStatusResponse }>(
      `/api/panel/ufw/rules/${num}${force ? '?force=true' : ''}`,
      { method: 'DELETE' }
    ),
  togglePanelUfw: (enable: boolean) =>
    request<{ ok: true; message: string; ufw: UfwStatusResponse }>('/api/panel/ufw/toggle', {
      method: 'POST',
      body: JSON.stringify({ enable }),
    }),
  // System Updates (GitHub Releases)
  getUpdateStatus: () =>
    request<{
      currentVersion: string;
      repo: string;
      autoRestartSupported: boolean;
      state: 'idle' | 'downloading' | 'verifying' | 'installing' | 'restarting' | 'error';
      message: string;
      progressPercent?: number;
      downloadedBytes?: number;
      totalBytes?: number;
      targetVersion: string | null;
      lastResult: {
        ok: boolean;
        fromVersion: string;
        toVersion: string;
        timestamp: string;
        message: string;
      } | null;
      config: {
        autoCheck: boolean;
        autoApply: boolean;
        lastCheckedAt: string | null;
        lastAutoUpdatedTo: string | null;
      };
      cachedCheck: {
        repo: string;
        currentVersion: string;
        latestVersion: string | null;
        hasUpdate: boolean;
        noReleasesYet: boolean;
        releaseName: string | null;
        releaseUrl: string | null;
        releaseNotes: string;
        publishedAt: string | null;
        assetName: string | null;
        assetUrl: string | null;
        assetSizeBytes: number;
        hasSha256: boolean;
        checkedAt: string;
        error: string | null;
      } | null;
    }>('/api/updates/status'),
  checkForUpdates: (force = false) =>
    request<{
      repo: string;
      currentVersion: string;
      latestVersion: string | null;
      hasUpdate: boolean;
      noReleasesYet: boolean;
      releaseName: string | null;
      releaseUrl: string | null;
      releaseNotes: string;
      publishedAt: string | null;
      assetName: string | null;
      assetUrl: string | null;
      assetSizeBytes: number;
      hasSha256: boolean;
      checkedAt: string;
      error: string | null;
    }>(`/api/updates/check${force ? '?force=1' : ''}`),
  saveUpdateConfig: (payload: { autoCheck?: boolean; autoApply?: boolean }) =>
    request<{
      ok: true;
      config: {
        autoCheck: boolean;
        autoApply: boolean;
        lastCheckedAt: string | null;
        lastAutoUpdatedTo: string | null;
      };
    }>('/api/updates/config', { method: 'PUT', body: JSON.stringify(payload) }),
  applyUpdate: () =>
    request<{
      ok: true;
      fromVersion: string;
      toVersion: string;
      restarting: boolean;
      autoRestartSupported: boolean;
      message: string;
    }>('/api/updates/apply', { method: 'POST' }),
  listDevices: () => request<DeviceProfile[]>('/api/devices'),
  getLocalInfo: () =>
    request<{
      isLinux: boolean;
      hostname: string;
      ips: string[];
      sshPort: number;
      currentUser: string;
      canAutoRegister: boolean;
      hasLocalDevice: boolean;
    }>('/api/devices/local-info'),
  registerLocalDevice: () =>
    request<DeviceProfile>('/api/devices/register-local', { method: 'POST' }),
  createDevice: (payload: DeviceFormPayload) =>
    request<DeviceProfile>('/api/devices', { method: 'POST', body: JSON.stringify(payload) }),
  updateDevice: (id: string, payload: Partial<DeviceFormPayload>) =>
    request<DeviceProfile>(`/api/devices/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  deleteDevice: (id: string) =>
    request<{ ok: true }>(`/api/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testConnection: (payload: DeviceFormPayload) =>
    request<TestConnectionResponse>('/api/devices/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  connectDevice: (id: string) =>
    request<{ ok: true; status: string }>(`/api/devices/${encodeURIComponent(id)}/connect`, {
      method: 'POST',
    }),
  disconnectDevice: (id: string) =>
    request<{ ok: true; status: string }>(`/api/devices/${encodeURIComponent(id)}/disconnect`, {
      method: 'POST',
    }),
  updatePinnedServices: (id: string, services: string[]) =>
    request<DeviceProfile>(`/api/devices/${encodeURIComponent(id)}/pinned-services`, {
      method: 'PUT',
      body: JSON.stringify({ services }),
    }),
  getOverview: (id: string) =>
    request<SystemMetrics>(`/api/devices/${encodeURIComponent(id)}/overview`),
  setGovernor: (id: string, governor: string) =>
    request<{ ok: true; governor: string }>(`/api/devices/${encodeURIComponent(id)}/governor`, {
      method: 'POST',
      body: JSON.stringify({ governor }),
    }),
  powerAction: (id: string, action: PowerAction) =>
    request<{ ok: true; action: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/power`,
      { method: 'POST', body: JSON.stringify({ action }) }
    ),
  listServices: (id: string) =>
    request<ServiceItem[]>(`/api/devices/${encodeURIComponent(id)}/services`),
  serviceAction: (id: string, unit: string, action: ServiceAction) =>
    request<{ ok: true; unit: string; action: string; active: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/services/${encodeURIComponent(unit)}/action`,
      { method: 'POST', body: JSON.stringify({ action }) }
    ),
  getServiceLogs: (id: string, unit: string, lines = 100) =>
    request<{ unit: string; lines: number; logs: string }>(
      `/api/devices/${encodeURIComponent(id)}/services/${encodeURIComponent(unit)}/logs?lines=${lines}`
    ),
  // Nginx Websites (standard /etc/nginx)
  listNginxSites: (id: string) =>
    request<{
      nginxStatus: string;
      sites: NginxSiteSummary[];
    }>(`/api/devices/${encodeURIComponent(id)}/nginx/sites`),
  getNginxSite: (id: string, name: string, source?: NginxSiteSource) => {
    const qs = source ? `?source=${encodeURIComponent(source)}` : '';
    return request<{ name: string; source?: NginxSiteSource; configPath?: string; enabled: boolean; content: string }>(
      `/api/devices/${encodeURIComponent(id)}/nginx/sites/${encodeURIComponent(name)}${qs}`
    );
  },
  createNginxSite: (
    id: string,
    payload: {
      name: string;
      mode: 'proxy' | 'php' | 'static';
      serverName: string;
      listenPort: number;
      rootPath?: string;
      createRootDir?: boolean;
      proxyPass?: string;
      enabled?: boolean;
    }
  ) =>
    request<{
      ok: true;
      name: string;
      source?: NginxSiteSource;
      configPath?: string;
      enabled: boolean;
      testOutput: string;
    }>(`/api/devices/${encodeURIComponent(id)}/nginx/sites`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateNginxSite: (id: string, name: string, content: string, source?: NginxSiteSource) => {
    const qs = source ? `?source=${encodeURIComponent(source)}` : '';
    return request<{ ok: true; name: string; testOutput: string }>(
      `/api/devices/${encodeURIComponent(id)}/nginx/sites/${encodeURIComponent(name)}${qs}`,
      { method: 'PUT', body: JSON.stringify({ content, source }) }
    );
  },
  toggleNginxSite: (id: string, name: string, enable: boolean, source?: NginxSiteSource) => {
    const qs = source ? `?source=${encodeURIComponent(source)}` : '';
    return request<{ ok: true; name: string; enabled: boolean }>(
      `/api/devices/${encodeURIComponent(id)}/nginx/sites/${encodeURIComponent(name)}/toggle${qs}`,
      { method: 'POST', body: JSON.stringify({ enable, source }) }
    );
  },
  deleteNginxSite: (id: string, name: string, source?: NginxSiteSource) => {
    const qs = source ? `?source=${encodeURIComponent(source)}` : '';
    return request<{ ok: true; name: string }>(
      `/api/devices/${encodeURIComponent(id)}/nginx/sites/${encodeURIComponent(name)}${qs}`,
      { method: 'DELETE' }
    );
  },
  testNginx: (id: string) =>
    request<{ ok: boolean; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/nginx/test`,
      { method: 'POST' }
    ),
  reloadNginx: (id: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/nginx/reload`,
      { method: 'POST' }
    ),
  nginxServiceAction: (id: string, action: 'start' | 'stop' | 'restart' | 'enable') =>
    request<{ ok: true; action: string; status: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/nginx/service`,
      { method: 'POST', body: JSON.stringify({ action }) }
    ),
  getNginxLogs: (
    id: string,
    type: 'access' | 'error',
    site?: string,
    lines = 120,
    source?: NginxSiteSource
  ) => {
    const qs = new URLSearchParams({ type, lines: String(lines) });
    if (site) qs.set('site', site);
    if (source) qs.set('source', source);
    return request<{ file: string; logs: string }>(
      `/api/devices/${encodeURIComponent(id)}/nginx/logs?${qs.toString()}`
    );
  },
  // MariaDB
  listDatabases: (id: string) =>
    request<{
      serviceStatus: string;
      version: string;
      databases: DatabaseItem[];
      users: DatabaseUserItem[];
    }>(`/api/devices/${encodeURIComponent(id)}/databases`),
  createDatabase: (
    id: string,
    payload: {
      name: string;
      createUser?: boolean;
      username?: string;
      password?: string;
      userHost?: 'localhost' | '%';
    }
  ) =>
    request<{ ok: true; name: string; user: string | null }>(
      `/api/devices/${encodeURIComponent(id)}/databases`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  deleteDatabase: (id: string, dbName: string) =>
    request<{ ok: true; name: string }>(
      `/api/devices/${encodeURIComponent(id)}/databases/${encodeURIComponent(dbName)}`,
      { method: 'DELETE' }
    ),
  importDatabaseSql: (id: string, dbName: string, sql: string) =>
    request<{ ok: true; name: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/databases/${encodeURIComponent(dbName)}/import`,
      { method: 'POST', body: JSON.stringify({ sql }) }
    ),
  getDatabaseBackupUrl: (id: string, dbName: string) =>
    withBasePath(`/api/devices/${encodeURIComponent(id)}/databases/${encodeURIComponent(dbName)}/backup`),
  getPhpMyAdminStatus: (id: string) =>
    request<{
      installed: boolean;
      pmaPath: string | null;
      remoteRunning: boolean;
      localPort: number | null;
      url: string | null;
    }>(`/api/devices/${encodeURIComponent(id)}/databases/phpmyadmin/status`),
  installPhpMyAdmin: (id: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/databases/phpmyadmin/install`,
      { method: 'POST' }
    ),
  openPhpMyAdmin: (id: string, dbName?: string) =>
    request<{ needsInstall?: boolean; url?: string; localPort?: number }>(
      `/api/devices/${encodeURIComponent(id)}/databases/phpmyadmin/open`,
      { method: 'POST', body: JSON.stringify(dbName ? { dbName } : {}) }
    ),
  stopPhpMyAdmin: (id: string) =>
    request<{ ok: true }>(`/api/devices/${encodeURIComponent(id)}/databases/phpmyadmin/stop`, {
      method: 'POST',
    }),
  // Network & Storage
  getNetworkInsights: (id: string) =>
    request<NetworkInsights>(`/api/devices/${encodeURIComponent(id)}/network/insights`),
  analyzeStorage: (id: string) =>
    request<StorageAnalysis>(`/api/devices/${encodeURIComponent(id)}/storage/analyze`),
  runCleanup: (id: string, action: CleanupAction) =>
    request<{ ok: boolean; action: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/storage/cleanup`,
      { method: 'POST', body: JSON.stringify({ action }) }
    ),
  // External Storage / Disk Manager & Web Migration
  listStorageDisks: (id: string, refresh = false) =>
    request<StorageDisksResponse>(
      `/api/devices/${encodeURIComponent(id)}/storage/disks${refresh ? '?refresh=1' : ''}`
    ),
  formatStorageDevice: (
    id: string,
    payload: { targetPath: string; scope: 'partition' | 'disk'; label?: string; confirmPath: string }
  ) =>
    request<{ ok: true; formattedPath: string; uuid: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/storage/disks/format`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  mountStorageDevice: (
    id: string,
    payload: { devicePath: string; mountPoint: string; autoMount: boolean }
  ) =>
    request<{
      ok: true;
      devicePath: string;
      mountPoint: string;
      uuid: string;
      fstype: string;
      fstabUpdated: boolean;
    }>(`/api/devices/${encodeURIComponent(id)}/storage/disks/mount`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  unmountStorageDevice: (id: string, payload: { mountPoint: string; removeFstab?: boolean }) =>
    request<{ ok: true; mountPoint: string; fstabRemoved: boolean }>(
      `/api/devices/${encodeURIComponent(id)}/storage/disks/unmount`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  toggleStorageFstab: (
    id: string,
    payload: { uuid: string; mountPoint: string; enabled: boolean }
  ) =>
    request<{ ok: true; uuid: string; mountPoint: string; enabled: boolean; entry?: string }>(
      `/api/devices/${encodeURIComponent(id)}/storage/disks/fstab`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  prepareWebStorage: (
    id: string,
    payload: { mountPoint: string; subdir?: string; createBackupsDir?: boolean }
  ) =>
    request<{ ok: true; webDir: string; backupDir: string | null }>(
      `/api/devices/${encodeURIComponent(id)}/storage/web/prepare`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  listWebRootCandidates: (id: string) =>
    request<{ candidates: WebRootCandidate[] }>(
      `/api/devices/${encodeURIComponent(id)}/storage/web/candidates`
    ),
  migrateWebStorage: (
    id: string,
    payload: {
      sourcePath: string;
      siteName?: string | null;
      targetMount: string;
      webBase?: string;
      targetSubdir?: string;
      mode: MigrationMode;
      updateOwner?: boolean;
    }
  ) =>
    request<{
      ok: true;
      mode: MigrationMode;
      sourcePath: string;
      destPath: string;
      backupPath: string | null;
      siteName: string | null;
      nginxReloaded: boolean;
      message: string;
    }>(`/api/devices/${encodeURIComponent(id)}/storage/web/migrate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  rollbackWebStorage: (
    id: string,
    payload: { sourcePath: string; backupPath?: string | null; siteName?: string | null }
  ) =>
    request<{ ok: true; sourcePath: string; restoredBackup: string | null; siteName: string | null }>(
      `/api/devices/${encodeURIComponent(id)}/storage/web/rollback`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  deleteWebMigrationBackup: (id: string, payload: { backupPath: string; confirmPath: string }) =>
    request<{ ok: true; deleted: string }>(
      `/api/devices/${encodeURIComponent(id)}/storage/web/backup`,
      { method: 'DELETE', body: JSON.stringify(payload) }
    ),
  getDatabaseStorageStatus: (id: string) =>
    request<import('./types').DatabaseStorageStatus>(
      `/api/devices/${encodeURIComponent(id)}/storage/database/status`
    ),
  migrateDatabaseStorage: (id: string, payload: { targetMount: string; subdir?: string }) =>
    request<{
      ok: true;
      serviceUnit: string;
      oldDatadir: string;
      newDatadir: string;
      oldRemoved: boolean;
      message: string;
    }>(`/api/devices/${encodeURIComponent(id)}/storage/database/migrate`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  rollbackDatabaseStorage: (id: string) =>
    request<{
      ok: true;
      serviceUnit: string;
      oldDatadir: string;
      newDatadir: string;
      oldRemoved: boolean;
      message: string;
    }>(`/api/devices/${encodeURIComponent(id)}/storage/database/rollback`, {
      method: 'POST',
    }),
  // GitHub Deploy Manager
  listDeployments: (id: string) =>
    request<{ deployments: DeploymentItem[] }>(
      `/api/devices/${encodeURIComponent(id)}/deploy`
    ),
  createDeployment: (id: string, payload: DeploymentPayload) =>
    request<DeploymentItem>(`/api/devices/${encodeURIComponent(id)}/deploy`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateDeployment: (id: string, depId: string, payload: Partial<DeploymentPayload>) =>
    request<DeploymentItem>(
      `/api/devices/${encodeURIComponent(id)}/deploy/${encodeURIComponent(depId)}`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  deleteDeployment: (id: string, depId: string) =>
    request<{ ok: true; id: string }>(
      `/api/devices/${encodeURIComponent(id)}/deploy/${encodeURIComponent(depId)}`,
      { method: 'DELETE' }
    ),
  generateDeployKey: (id: string) =>
    request<{ ok: true; keyPath: string; publicKey: string; fingerprint: string }>(
      `/api/devices/${encodeURIComponent(id)}/deploy/generate-key`,
      { method: 'POST' }
    ),
  initDeployment: (id: string, depId: string, adoptExisting = true) =>
    request<{ ok: boolean; entry: DeployHistoryEntry; deployment: DeploymentItem | null }>(
      `/api/devices/${encodeURIComponent(id)}/deploy/${encodeURIComponent(depId)}/init`,
      { method: 'POST', body: JSON.stringify({ adoptExisting }) }
    ),
  checkDeployment: (id: string, depId: string) =>
    request<{
      status: DeploymentItem['status'];
      localSha: string;
      remoteSha: string;
      commitMessage: string;
      hasUpdate: boolean;
      error?: string;
      deployment: DeploymentItem | null;
    }>(`/api/devices/${encodeURIComponent(id)}/deploy/${encodeURIComponent(depId)}/check`, {
      method: 'POST',
    }),
  runDeployment: (id: string, depId: string) =>
    request<{ ok: boolean; entry: DeployHistoryEntry; deployment: DeploymentItem | null }>(
      `/api/devices/${encodeURIComponent(id)}/deploy/${encodeURIComponent(depId)}/run`,
      { method: 'POST' }
    ),
  rollbackDeployment: (id: string, depId: string, sha?: string) =>
    request<{ ok: boolean; entry: DeployHistoryEntry; deployment: DeploymentItem | null }>(
      `/api/devices/${encodeURIComponent(id)}/deploy/${encodeURIComponent(depId)}/rollback`,
      { method: 'POST', body: JSON.stringify(sha ? { sha } : {}) }
    ),
  getDeploymentHistory: (id: string, depId: string) =>
    request<{ history: DeployHistoryEntry[]; commits: GitCommitInfo[] }>(
      `/api/devices/${encodeURIComponent(id)}/deploy/${encodeURIComponent(depId)}/history`
    ),
  // P1: Auto-Backup (USB / rclone)
  getBackupTargets: (id: string) =>
    request<{
      rcloneInstalled: boolean;
      rcloneRemotes: string[];
      mounts: Array<{ mountPoint: string; fstype: string; source: string }>;
      databases: string[];
      sourcePaths: string[];
    }>(`/api/devices/${encodeURIComponent(id)}/backups/targets`),
  listBackups: (id: string) =>
    request<{ backups: BackupConfig[] }>(`/api/devices/${encodeURIComponent(id)}/backups`),
  createBackup: (id: string, payload: Partial<BackupConfig>) =>
    request<BackupConfig>(`/api/devices/${encodeURIComponent(id)}/backups`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBackup: (id: string, bkpId: string, payload: Partial<BackupConfig>) =>
    request<BackupConfig>(
      `/api/devices/${encodeURIComponent(id)}/backups/${encodeURIComponent(bkpId)}`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  deleteBackup: (id: string, bkpId: string) =>
    request<{ ok: true }>(
      `/api/devices/${encodeURIComponent(id)}/backups/${encodeURIComponent(bkpId)}`,
      { method: 'DELETE' }
    ),
  runBackupNow: (id: string, bkpId: string) =>
    request<{ ok: boolean; entry: BackupRunEntry; backup: BackupConfig | null }>(
      `/api/devices/${encodeURIComponent(id)}/backups/${encodeURIComponent(bkpId)}/run`,
      { method: 'POST' }
    ),
  // P1: Alerts & Watchdog
  getAlertConfig: (id: string) =>
    request<AlertConfig>(`/api/devices/${encodeURIComponent(id)}/alerts`),
  saveAlertConfig: (
    id: string,
    payload: Partial<AlertConfig> & {
      telegramToken?: string;
      clearTelegramToken?: boolean;
      discordWebhook?: string;
      clearDiscordWebhook?: boolean;
    }
  ) =>
    request<AlertConfig>(`/api/devices/${encodeURIComponent(id)}/alerts`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  testAlertNotification: (id: string) =>
    request<{ ok: true; sentTo: string[] }>(
      `/api/devices/${encodeURIComponent(id)}/alerts/test`,
      { method: 'POST' }
    ),
  checkAlertsNow: (id: string) =>
    request<{
      tempC: number | null;
      rootPercent: number;
      varLogPercent: number | null;
      services: Array<{ unit: string; active: string }>;
      triggered: string[];
      config: AlertConfig;
    }>(`/api/devices/${encodeURIComponent(id)}/alerts/check`, { method: 'POST' }),
  // P2: Health, Process Manager & HTTPS/Tunnels
  listProcesses: (id: string, sort: 'cpu' | 'mem' = 'mem') =>
    request<{ processes: ProcessItem[] }>(
      `/api/devices/${encodeURIComponent(id)}/health/processes?sort=${sort}`
    ),
  killProcess: (id: string, pid: number, signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM') =>
    request<{ ok: true; pid: number; comm: string; signal: string }>(
      `/api/devices/${encodeURIComponent(id)}/health/processes/kill`,
      { method: 'POST', body: JSON.stringify({ pid, signal }) }
    ),
  getHealthTuning: (id: string) =>
    request<{
      varlogDisk: { sizeBytes: number; usedBytes: number; availBytes: number; usePercent: number } | null;
      varlogFiles: Array<{ sizeBytes: number; path: string }>;
      phpFpm: Record<string, string>;
      phpIni: Record<string, string>;
      mariadb: Record<string, string>;
    }>(`/api/devices/${encodeURIComponent(id)}/health/tuning`),
  truncateVarLog: (id: string, path: string) =>
    request<{ ok: true; path: string }>(
      `/api/devices/${encodeURIComponent(id)}/health/logs/truncate`,
      { method: 'POST', body: JSON.stringify({ path }) }
    ),
  getTunnelsStatus: (id: string) =>
    request<{
      tailscaleServeAvailable: boolean;
      tailscaleServeStatus: string;
      cloudflaredInstalled: boolean;
      cloudflaredStatus: string;
      enabledSites: string[];
    }>(`/api/devices/${encodeURIComponent(id)}/health/tunnels`),
  getAntiCrashStatus: (id: string) =>
    request<AntiCrashShieldStatus>(`/api/devices/${encodeURIComponent(id)}/health/anticrash`),
  installAntiCrashShield: (id: string, payload?: AntiCrashInstallPayload) =>
    request<{
      ok: true;
      actions: string[];
      staggerServices: string[];
      message: string;
      status: AntiCrashShieldStatus;
    }>(`/api/devices/${encodeURIComponent(id)}/health/anticrash/install`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),
  resetAntiCrashSafeMode: (id: string) =>
    request<{ ok: true; message: string; status: AntiCrashShieldStatus }>(
      `/api/devices/${encodeURIComponent(id)}/health/anticrash/reset-safe-mode`,
      { method: 'POST' }
    ),
  uninstallAntiCrashShield: (id: string, restoreServices = true) =>
    request<{ ok: true; restored: string[]; message: string; status: AntiCrashShieldStatus }>(
      `/api/devices/${encodeURIComponent(id)}/health/anticrash/uninstall`,
      { method: 'POST', body: JSON.stringify({ restoreServices }) }
    ),
  // P3: Encrypted Export / Import
  exportConfig: (passphrase: string) =>
    request<Record<string, unknown>>('/api/config/export', {
      method: 'POST',
      body: JSON.stringify({ passphrase }),
    }),
  importConfig: (passphrase: string, payload: Record<string, unknown>) =>
    request<{ ok: true; restored: string[] }>('/api/config/import', {
      method: 'POST',
      body: JSON.stringify({ passphrase, payload }),
    }),
  // SFTP Files
  listFiles: (id: string, dirPath: string) =>
    request<{ path: string; parent: string | null; entries: FileEntry[] }>(
      `/api/devices/${encodeURIComponent(id)}/files?path=${encodeURIComponent(dirPath)}`
    ),
  readFileContent: (id: string, filePath: string) =>
    request<{ path: string; sizeBytes: number; content: string }>(
      `/api/devices/${encodeURIComponent(id)}/files/content?path=${encodeURIComponent(filePath)}`
    ),
  saveFileContent: (id: string, filePath: string, content: string) =>
    request<{ ok: true; path: string }>(
      `/api/devices/${encodeURIComponent(id)}/files/content`,
      { method: 'PUT', body: JSON.stringify({ path: filePath, content }) }
    ),
  uploadFile: (id: string, dir: string, name: string, contentBase64: string) =>
    request<{ ok: true; path: string; sizeBytes: number }>(
      `/api/devices/${encodeURIComponent(id)}/files/upload`,
      { method: 'POST', body: JSON.stringify({ dir, name, contentBase64 }) }
    ),
  uploadFileStream: async (id: string, dir: string, file: File) => {
    const url = withBasePath(
      `/api/devices/${encodeURIComponent(id)}/files/upload-stream?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent(file.name)}`
    );
    const res = await fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      body: file,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || `HTTP ${res.status}`);
    }
    return data as { ok: true; path: string; sizeBytes: number };
  },
  getFileDownloadUrl: (id: string, filePath: string) =>
    withBasePath(`/api/devices/${encodeURIComponent(id)}/files/download?path=${encodeURIComponent(filePath)}`),
  mkdir: (id: string, path: string) =>
    request<{ ok: true; path: string }>(
      `/api/devices/${encodeURIComponent(id)}/files/mkdir`,
      { method: 'POST', body: JSON.stringify({ path }) }
    ),
  renameFile: (id: string, oldPath: string, newPath: string) =>
    request<{ ok: true; oldPath: string; newPath: string }>(
      `/api/devices/${encodeURIComponent(id)}/files/rename`,
      { method: 'POST', body: JSON.stringify({ oldPath, newPath }) }
    ),
  chmodFile: (id: string, path: string, mode: string) =>
    request<{ ok: true; path: string; mode: string }>(
      `/api/devices/${encodeURIComponent(id)}/files/chmod`,
      { method: 'POST', body: JSON.stringify({ path, mode }) }
    ),
  deleteFile: (id: string, path: string) =>
    request<{ ok: true; path: string }>(
      `/api/devices/${encodeURIComponent(id)}/files`,
      { method: 'DELETE', body: JSON.stringify({ path }) }
    ),
  // Docker
  getDockerOverview: (id: string) =>
    request<{
      available: boolean;
      serviceStatus: string;
      version: string;
      containers: DockerContainerItem[];
      images: DockerImageItem[];
    }>(`/api/devices/${encodeURIComponent(id)}/docker`),
  dockerAction: (id: string, ref: string, action: DockerAction) =>
    request<{ ok: true; ref: string; action: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/docker/containers/${encodeURIComponent(ref)}/action`,
      { method: 'POST', body: JSON.stringify({ action }) }
    ),
  getDockerLogs: (id: string, ref: string, lines = 150) =>
    request<{ ref: string; lines: number; logs: string }>(
      `/api/devices/${encodeURIComponent(id)}/docker/containers/${encodeURIComponent(ref)}/logs?lines=${lines}`
    ),
  removeDockerImage: (id: string, imageId: string) =>
    request<{ ok: true; imageId: string }>(
      `/api/devices/${encodeURIComponent(id)}/docker/images/${encodeURIComponent(imageId)}`,
      { method: 'DELETE' }
    ),
  // Multi-STB Bulk & Fleet Control
  bulkCreateDevices: (devices: DeviceFormPayload[]) =>
    request<{
      created: DeviceProfile[];
      errors: Array<{ index: number; host?: string; error: string }>;
    }>('/api/devices/bulk', {
      method: 'POST',
      body: JSON.stringify({ devices }),
    }),
  getFleetSummary: () => request<FleetSummaryItem[]>('/api/fleet/summary'),
  runBatchCommand: (deviceIds: string[], command: string) =>
    request<{ command: string; results: BatchCommandResult[] }>('/api/fleet/batch-command', {
      method: 'POST',
      body: JSON.stringify({ deviceIds, command }),
    }),
  runBatchPower: (deviceIds: string[], action: PowerAction) =>
    request<{
      action: string;
      results: Array<{ deviceId: string; name: string; ok: boolean; error: string | null }>;
    }>('/api/fleet/batch-power', {
      method: 'POST',
      body: JSON.stringify({ deviceIds, action }),
    }),
  // Cron, Security & SSH Key Wizard
  listCronJobs: (id: string) =>
    request<{ jobs: CronJobItem[]; raw: string }>(
      `/api/devices/${encodeURIComponent(id)}/cron`
    ),
  addCronJob: (id: string, schedule: string, command: string) =>
    request<{ ok: true }>(`/api/devices/${encodeURIComponent(id)}/cron`, {
      method: 'POST',
      body: JSON.stringify({ schedule, command }),
    }),
  toggleCronJob: (id: string, lineIndex: number, enable: boolean) =>
    request<{ ok: true }>(`/api/devices/${encodeURIComponent(id)}/cron/toggle`, {
      method: 'POST',
      body: JSON.stringify({ lineIndex, enable }),
    }),
  deleteCronJob: (id: string, lineIndex: number) =>
    request<{ ok: true }>(`/api/devices/${encodeURIComponent(id)}/cron`, {
      method: 'DELETE',
      body: JSON.stringify({ lineIndex }),
    }),
  runCronJob: (id: string, command: string) =>
    request<{ ok: boolean; code: number; durationMs: number; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/cron/run`,
      { method: 'POST', body: JSON.stringify({ command }) }
    ),
  listOpenPorts: (id: string) =>
    request<OpenPortItem[]>(`/api/devices/${encodeURIComponent(id)}/security/ports`),
  runNetDiag: (id: string, tool: 'ping' | 'traceroute', target: string) =>
    request<{ tool: string; target: string; ok: boolean; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/security/diag`,
      { method: 'POST', body: JSON.stringify({ tool, target }) }
    ),
  setupSshKey: (id: string) =>
    request<{
      ok: true;
      latencyMs: number;
      publicKeyFingerprint: string;
      publicKey: string;
      device: DeviceProfile;
    }>(`/api/devices/${encodeURIComponent(id)}/security/setup-ssh-key`, {
      method: 'POST',
    }),
  // Plugins Manager
  listPlugins: (id: string, refresh = false) =>
    request<{ plugins: PluginItem[] }>(
      `/api/devices/${encodeURIComponent(id)}/plugins${refresh ? '?refresh=1' : ''}`
    ),
  getPluginPreflight: (id: string, pluginId: string) =>
    request<PluginHostPreflight>(
      `/api/devices/${encodeURIComponent(id)}/plugins/${encodeURIComponent(pluginId)}/preflight`
    ),
  installPlugin: (
    id: string,
    pluginId: string,
    payload?: {
      startNow?: boolean;
      usbMount?: string;
      casaosPort?: number;
      installDocker?: boolean;
      installCasaos?: boolean;
      configureDockerUsb?: boolean;
    }
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/${encodeURIComponent(pluginId)}/install`,
      { method: 'POST', body: JSON.stringify(payload || {}) }
    ),
  enablePlugin: (id: string, pluginId: string) =>
    request<{ ok: true; output?: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/${encodeURIComponent(pluginId)}/enable`,
      { method: 'POST' }
    ),
  disablePlugin: (id: string, pluginId: string, dropCache = false) =>
    request<{ ok: true; output?: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/${encodeURIComponent(pluginId)}/disable`,
      { method: 'POST', body: JSON.stringify({ dropCache }) }
    ),
  deletePlugin: (
    id: string,
    pluginId: string,
    payload?: { purgeApps?: boolean; confirmText?: string }
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/${encodeURIComponent(pluginId)}`,
      { method: 'DELETE', body: JSON.stringify(payload || {}) }
    ),
  updatePluginConfig: (
    id: string,
    pluginId: string,
    payload:
      | Partial<WebStackConfig>
      | Partial<CasaOsConfig>
      | Partial<DockerConfig>
      | Partial<WifiNmcliConfig>
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/${encodeURIComponent(pluginId)}/config`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  getWifiStatus: (id: string) =>
    request<WifiStatusResponse>(
      `/api/devices/${encodeURIComponent(id)}/plugins/wifi-nmcli/status`
    ),
  optimizeWifiStb: (id: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/wifi-nmcli/optimize`,
      { method: 'POST' }
    ),
  setWifiAutoConnect: (
    id: string,
    payload: {
      uuid?: string;
      name?: string;
      autoconnect: boolean;
      priority?: number;
      routeMetric?: number;
    }
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/wifi-nmcli/autoconnect`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  setWifiRadio: (id: string, enabled: boolean) =>
    request<{ ok: true; enabled: boolean; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/wifi-nmcli/radio`,
      { method: 'POST', body: JSON.stringify({ enabled }) }
    ),
  deleteWifiProfile: (id: string, uuid: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/wifi-nmcli/profiles/${encodeURIComponent(uuid)}`,
      { method: 'DELETE' }
    ),
  scanWifiNetworks: (id: string) =>
    request<{ networks: WifiNetworkItem[] }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/wifi-nmcli/scan`
    ),
  connectWifiNetwork: (
    id: string,
    payload: {
      ssid: string;
      password?: string;
      iface?: string;
      autoconnect?: boolean;
      routeMetric?: number;
    }
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/wifi-nmcli/connect`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  disconnectWifiNetwork: (id: string, iface?: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/wifi-nmcli/disconnect`,
      { method: 'POST', body: JSON.stringify({ iface }) }
    ),
  listSambaShares: (id: string) =>
    request<{ configExists: boolean; shares: SambaShareItem[] }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/samba-nas/shares`
    ),
  saveSambaShare: (
    id: string,
    payload: {
      name: string;
      path: string;
      comment?: string;
      readOnly?: boolean;
      guestOk?: boolean;
      ownerUser?: string;
    }
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/samba-nas/shares`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  deleteSambaShare: (id: string, name: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/samba-nas/shares/${encodeURIComponent(name)}`,
      { method: 'DELETE' }
    ),
  saveSambaUser: (id: string, payload: { username: string; password: string }) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/samba-nas/users`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  getTunnelStatus: (id: string) =>
    request<TunnelHelperStatus>(
      `/api/devices/${encodeURIComponent(id)}/plugins/tunnel-helper/status`
    ),
  listCasaOsUsers: (id: string) =>
    request<{ dbExists: boolean; users: CasaOsUserItem[] }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/casaos/users`
    ),
  createCasaOsUser: (
    id: string,
    payload: {
      username: string;
      password: string;
      role?: string;
      email?: string;
      nickname?: string;
      description?: string;
    }
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/casaos/users`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  updateCasaOsUser: (
    id: string,
    userId: number,
    payload: {
      username?: string;
      password?: string;
      role?: string;
      email?: string;
      nickname?: string;
      description?: string;
    }
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/casaos/users/${userId}`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  deleteCasaOsUser: (id: string, userId: number) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/casaos/users/${userId}`,
      { method: 'DELETE' }
    ),
  resetCasaOsUsers: (id: string, confirmText: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/casaos/users/reset`,
      { method: 'POST', body: JSON.stringify({ confirmText }) }
    ),
  startTailscaleLogin: (id: string) =>
    request<{ ok: true; backendState: string | null; authUrl: string | null; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/tunnel-helper/tailscale/login`,
      { method: 'POST' }
    ),
  logoutTailscale: (id: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/tunnel-helper/tailscale/logout`,
      { method: 'POST' }
    ),
  runTailscaleTunnel: (
    id: string,
    payload: {
      action: 'serve' | 'funnel' | 'off' | 'reset';
      port?: number;
      path?: string;
      httpsPort?: number;
      mode?: 'serve' | 'funnel';
    }
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/tunnel-helper/tailscale`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  // aaPanel Legacy Plugin
  getAaPanelStatus: (id: string) =>
    request<AaPanelStatusResponse>(
      `/api/devices/${encodeURIComponent(id)}/plugins/aapanel-legacy/status`
    ),
  aaPanelNginxAction: (
    id: string,
    action: 'start' | 'stop' | 'restart' | 'reload' | 'test'
  ) =>
    request<{ ok: boolean; status: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/aapanel-legacy/nginx/service`,
      { method: 'POST', body: JSON.stringify({ action }) }
    ),
  getAaPanelSite: (id: string, name: string) =>
    request<{ name: string; configPath: string; enabled: boolean; content: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/aapanel-legacy/sites/${encodeURIComponent(name)}`
    ),
  createAaPanelSite: (
    id: string,
    payload: {
      name: string;
      mode: 'proxy' | 'php' | 'static';
      serverName: string;
      listenPort: number;
      rootPath?: string;
      proxyPass?: string;
      phpHandler?: string;
      replaceStopped?: boolean;
      createRootDir?: boolean;
    }
  ) =>
    request<{ ok: true; name: string; configPath: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/aapanel-legacy/sites`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  updateAaPanelSite: (id: string, name: string, content: string) =>
    request<{ ok: true; name: string; configPath: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/aapanel-legacy/sites/${encodeURIComponent(name)}`,
      { method: 'PUT', body: JSON.stringify({ content }) }
    ),
  toggleAaPanelSite: (id: string, name: string, enable: boolean) =>
    request<{ ok: true; name: string; enabled: boolean }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/aapanel-legacy/sites/${encodeURIComponent(name)}/toggle`,
      { method: 'POST', body: JSON.stringify({ enable }) }
    ),
  deleteAaPanelSite: (id: string, name: string) =>
    request<{ ok: true; name: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/aapanel-legacy/sites/${encodeURIComponent(name)}`,
      { method: 'DELETE' }
    ),
  getAaPanelLogs: (id: string, type: 'error' | 'access', site?: string, lines = 120) => {
    const qs = new URLSearchParams({ type, lines: String(lines) });
    if (site) qs.set('site', site);
    return request<{ file: string; logs: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/aapanel-legacy/logs?${qs.toString()}`
    );
  },
  // Cloudflare Tunnel Controller Plugin
  getCloudflareStatus: (id: string) =>
    request<CloudflareStatusResponse>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/status`
    ),
  installCloudflaredBinary: (id: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/install-binary`,
      { method: 'POST' }
    ),
  cloudflareServiceAction: (
    id: string,
    action: 'start' | 'stop' | 'restart' | 'enable' | 'disable' | 'uninstall'
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/service`,
      { method: 'POST', body: JSON.stringify({ action }) }
    ),
  getCloudflareLogs: (id: string, lines = 120) =>
    request<{ logs: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/logs?lines=${lines}`
    ),
  startCloudflareOauth: (id: string) =>
    request<{ ok: true } & CloudflareOauthState>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/oauth/start`,
      { method: 'POST' }
    ),
  pollCloudflareOauth: (id: string) =>
    request<CloudflareOauthState>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/oauth/poll`
    ),
  cancelCloudflareOauth: (id: string) =>
    request<{ ok: true }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/oauth/cancel`,
      { method: 'POST' }
    ),
  logoutCloudflareOauth: (id: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/oauth/logout`,
      { method: 'POST' }
    ),
  listCloudflareLocalTunnels: (id: string) =>
    request<{ tunnels: CloudflareLocalTunnelItem[] }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/local/tunnels`
    ),
  createCloudflareLocalTunnel: (id: string, name: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/local/tunnels`,
      { method: 'POST', body: JSON.stringify({ name }) }
    ),
  deleteCloudflareLocalTunnel: (id: string, tunnelRef: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/local/tunnels/${encodeURIComponent(tunnelRef)}`,
      { method: 'DELETE' }
    ),
  routeCloudflareLocalDns: (id: string, tunnelRef: string, hostname: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/local/tunnels/${encodeURIComponent(tunnelRef)}/route-dns`,
      { method: 'POST', body: JSON.stringify({ hostname }) }
    ),
  getCloudflareLocalConfig: (id: string) =>
    request<{
      exists: boolean;
      path: string;
      content: string;
      parsed: { tunnelId: string | null; credentialsFile: string | null; ingress: CloudflareIngressRule[] };
    }>(`/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/local/config`),
  saveCloudflareLocalConfig: (
    id: string,
    payload: {
      content?: string;
      tunnelId?: string;
      credentialsFile?: string;
      ingress?: CloudflareIngressRule[];
      restartService?: boolean;
    }
  ) =>
    request<{ ok: true; path: string; content: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/local/config`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  deployCloudflareLocalTunnel: (
    id: string,
    tunnelId: string,
    payload?: { name?: string; ingress?: CloudflareIngressRule[] }
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/local/tunnels/${encodeURIComponent(tunnelId)}/deploy`,
      { method: 'POST', body: JSON.stringify(payload || {}) }
    ),
  loginCloudflareApi: (id: string, payload: { apiToken: string; accountId?: string }) =>
    request<{
      ok: true;
      accounts: Array<{ id: string; name: string }>;
      auth: CloudflarePublicAuth;
      updatedAt: string;
    }>(`/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api-auth`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  switchCloudflareAccount: (id: string, payload: { accountId: string; accountName?: string }) =>
    request<{ ok: true; auth: CloudflarePublicAuth }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api-auth/account`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  logoutCloudflareApi: (id: string) =>
    request<{ ok: true; auth: CloudflarePublicAuth }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api-auth`,
      { method: 'DELETE' }
    ),
  listCloudflareApiAccounts: (id: string) =>
    request<{ accounts: Array<{ id: string; name: string }> }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/accounts`
    ),
  listCloudflareApiZones: (id: string) =>
    request<{ zones: Array<{ id: string; name: string; status: string }> }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/zones`
    ),
  listCloudflareApiTunnels: (id: string) =>
    request<{ tunnels: CloudflareApiTunnelItem[] }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/tunnels`
    ),
  createCloudflareApiTunnel: (id: string, name: string) =>
    request<{ ok: true; tunnel: { id: string; name: string; status?: string } }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/tunnels`,
      { method: 'POST', body: JSON.stringify({ name }) }
    ),
  deleteCloudflareApiTunnel: (id: string, tunnelId: string) =>
    request<{ ok: true }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/tunnels/${encodeURIComponent(tunnelId)}`,
      { method: 'DELETE' }
    ),
  renameCloudflareApiTunnel: (id: string, tunnelId: string, name: string) =>
    request<{ ok: true; tunnel: { id: string; name: string; status?: string } }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/tunnels/${encodeURIComponent(tunnelId)}`,
      { method: 'PATCH', body: JSON.stringify({ name }) }
    ),
  listCloudflareTunnelDns: (id: string, tunnelId: string) =>
    request<{ records: CloudflareTunnelDnsRecord[]; target: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/tunnels/${encodeURIComponent(tunnelId)}/dns`
    ),
  addCloudflareTunnelDns: (id: string, tunnelId: string, hostname: string) =>
    request<{ ok: true; result: { hostname: string; status: string; message: string } }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/tunnels/${encodeURIComponent(tunnelId)}/dns`,
      { method: 'POST', body: JSON.stringify({ hostname }) }
    ),
  deleteCloudflareTunnelDns: (id: string, tunnelId: string, zoneId: string, recordId: string) =>
    request<{ ok: true }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/tunnels/${encodeURIComponent(tunnelId)}/dns/${encodeURIComponent(zoneId)}/${encodeURIComponent(recordId)}`,
      { method: 'DELETE' }
    ),
  getCloudflareApiTunnelConfig: (id: string, tunnelId: string) =>
    request<{ tunnelId: string; version: number; ingress: CloudflareIngressRule[] }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/tunnels/${encodeURIComponent(tunnelId)}/config`
    ),
  saveCloudflareApiTunnelConfig: (
    id: string,
    tunnelId: string,
    payload: { ingress: CloudflareIngressRule[]; syncDns?: boolean }
  ) =>
    request<{
      ok: true;
      version: number;
      ingress: CloudflareIngressRule[];
      dnsResults: Array<{ hostname: string; status: string; message: string }>;
    }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/tunnels/${encodeURIComponent(tunnelId)}/config`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  deployCloudflareApiTunnel: (id: string, tunnelId: string, name?: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/cloudflare-tunnel/api/tunnels/${encodeURIComponent(tunnelId)}/deploy`,
      { method: 'POST', body: JSON.stringify({ name }) }
    ),
  // FluffyChat Web Plugin
  checkFluffyChatPort: (id: string, port: number) =>
    request<{
      port: number;
      free: boolean;
      usedByCurrentFluffy: boolean;
      process: string | null;
      suggestedPort: number;
    }>(`/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/check-port?port=${port}`),
  getFluffyChatStatus: (id: string) =>
    request<FluffyChatStatusResponse>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/status`
    ),
  checkFluffyChatUpdate: (id: string) =>
    request<FluffyChatReleaseInfo>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/check-update`
    ),
  installFluffyChat: (
    id: string,
    payload: {
      installDir?: string;
      port?: number;
      serverName?: string;
      serverMode?: 'standalone' | 'nginx' | 'auto';
      applicationName?: string;
      defaultHomeserver?: string;
      presetHomeserver?: string;
      welcomeText?: string;
      privacyUrl?: string;
      startNow?: boolean;
      isUpdate?: boolean;
    }
  ) =>
    request<{
      ok: true;
      version: string;
      installDir: string;
      port: number;
      serverName: string;
      serverMode?: 'standalone' | 'nginx';
      output: string;
    }>(`/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/install`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleFluffyChat: (id: string, enable: boolean) =>
    request<{ ok: true; enabled: boolean; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/toggle`,
      { method: 'POST', body: JSON.stringify({ enable }) }
    ),
  updateFluffyChatRouting: (
    id: string,
    payload: {
      installDir?: string;
      port: number;
      serverName?: string;
      serverMode?: 'standalone' | 'nginx' | 'auto';
      enable?: boolean;
    }
  ) =>
    request<{ ok: true; port: number; serverName: string; serverMode?: string; configPath: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/routing`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  saveFluffyChatConfig: (
    id: string,
    payload: { installDir?: string; config?: Record<string, unknown>; rawConfigJson?: string }
  ) =>
    request<{ ok: true; configJson: Record<string, unknown>; rawConfigJson: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/config`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  testFluffyChatHomeserver: (id: string, homeserver: string) =>
    request<{
      ok: boolean;
      homeserver: string;
      resolvedUrl: string;
      wellKnownUsed: boolean;
      latencyMs: number;
      versions?: string[];
      error?: string;
    }>(`/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/test-homeserver`, {
      method: 'POST',
      body: JSON.stringify({ homeserver }),
    }),
  uninstallFluffyChat: (id: string, removeFiles = false) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/uninstall`,
      { method: 'DELETE', body: JSON.stringify({ removeFiles }) }
    ),
  getFluffyChatMatrixStatus: (id: string) =>
    request<FluffyChatMatrixStatus>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/matrix/status`
    ),
  installFluffyChatMatrix: (
    id: string,
    payload: {
      serverName: string;
      port?: number;
      allowRegistration?: boolean;
      publicOpen?: boolean;
      registrationToken?: string;
      allowFederation?: boolean;
      maxRequestSizeMb?: number;
      pointFluffy?: boolean;
      homeserverUrl?: string;
    }
  ) =>
    request<{
      ok: true;
      version: string;
      serverName: string;
      port: number;
      registrationToken: string;
      homeserverUrl: string;
      output: string;
    }>(`/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/matrix/install`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  fluffyChatMatrixService: (id: string, action: 'start' | 'stop' | 'restart') =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/matrix/service`,
      { method: 'POST', body: JSON.stringify({ action }) }
    ),
  saveFluffyChatMatrixConfig: (
    id: string,
    payload: {
      allowRegistration?: boolean;
      publicOpen?: boolean;
      registrationToken?: string;
      allowFederation?: boolean;
      maxRequestSizeMb?: number;
    }
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/matrix/config`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  pointFluffyChatToMatrix: (id: string, payload: { homeserverUrl: string; lockPreset?: boolean }) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/matrix/point-fluffy`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  uninstallFluffyChatMatrix: (id: string, removeData = false) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/matrix/uninstall`,
      { method: 'DELETE', body: JSON.stringify({ removeData }) }
    ),
  listFluffyChatMatrixUsers: (id: string) =>
    request<FluffyChatMatrixUsersResponse>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/matrix/users`
    ),
  createFluffyChatMatrixUser: (id: string, payload: { username: string; password: string }) =>
    request<{ ok: true; userId: string; users: string[]; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/matrix/users`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  resetFluffyChatMatrixPassword: (id: string, payload: { username: string; password?: string }) =>
    request<{ ok: true; userId: string; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/matrix/users/reset-password`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  deactivateFluffyChatMatrixUser: (id: string, username: string) =>
    request<{ ok: true; userId: string; users: string[]; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/matrix/users/deactivate`,
      { method: 'POST', body: JSON.stringify({ username }) }
    ),
  listFluffyChatBackups: (id: string) =>
    request<FluffyChatBackupList>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/backups`
    ),
  saveFluffyChatBackupSchedule: (
    id: string,
    payload: { schedule: 'off' | 'daily' | 'weekly'; hour: number; keepCount: number }
  ) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/backups/schedule`,
      { method: 'PUT', body: JSON.stringify(payload) }
    ),
  runFluffyChatBackupNow: (id: string, keepCount = 7) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/backups/run`,
      { method: 'POST', body: JSON.stringify({ keepCount }) }
    ),
  deleteFluffyChatBackup: (id: string, filename: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/backups/${encodeURIComponent(filename)}`,
      { method: 'DELETE' }
    ),
  restoreFluffyChatBackup: (id: string, filename: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/fluffychat/backups/${encodeURIComponent(filename)}/restore`,
      { method: 'POST' }
    ),
  // Telegram Boot / IP Notification
  getTelegramBootStatus: (refresh = false) =>
    request<TelegramBootStatusResponse>(
      `/api/panel/telegram-notify${refresh ? '?refresh=1' : ''}`
    ),
  updateTelegramBootSettings: (payload: {
    enabled?: boolean;
    notifyOnIpChange?: boolean;
    controlEnabled?: boolean;
    controlLevel?: TelegramControlLevel;
    allowShellExec?: boolean;
  }) =>
    request<TelegramBootStatusResponse>('/api/panel/telegram-notify', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  startTelegramBootLogin: (botToken: string) =>
    request<TelegramBootPendingLogin>('/api/panel/telegram-notify/login/start', {
      method: 'POST',
      body: JSON.stringify({ botToken }),
    }),
  pollTelegramBootLogin: (sessionId: string) =>
    request<
      | { status: 'expired' }
      | { status: 'pending'; expiresAt: string }
      | { status: 'connected'; data: TelegramBootStatusResponse }
    >('/api/panel/telegram-notify/login/poll', {
      method: 'POST',
      body: JSON.stringify({ sessionId }),
    }),
  cancelTelegramBootLogin: () =>
    request<{ ok: true }>('/api/panel/telegram-notify/login/cancel', {
      method: 'POST',
    }),
  connectTelegramBootManual: (payload: { botToken?: string; chatId: string }) =>
    request<TelegramBootStatusResponse>('/api/panel/telegram-notify/connect-manual', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  sendTelegramBootNow: () =>
    request<TelegramBootStatusResponse>('/api/panel/telegram-notify/send-now', {
      method: 'POST',
    }),
  logoutTelegramBoot: () =>
    request<TelegramBootStatusResponse>('/api/panel/telegram-notify/logout', {
      method: 'POST',
    }),
  // Google Drive Cloud Backup Plugin
  getGdriveStatus: (id: string) =>
    request<import('./types').GdrivePluginStatus>(
      `/api/devices/${encodeURIComponent(id)}/plugins/gdrive/status`
    ),
  installGdriveRclone: (id: string) =>
    request<{ ok: true; output: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/gdrive/install-rclone`,
      { method: 'POST' }
    ),
  saveGdriveOauthConfig: (
    id: string,
    payload: {
      clientId?: string;
      clientSecret?: string;
      clearCredentials?: boolean;
      defaultFolder?: string;
      defaultRemote?: string;
    }
  ) =>
    request<{ ok: true }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/gdrive/oauth-config`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  startGdriveOauth: (id: string, remoteName: string) =>
    request<{ ok: true; state: string; redirectUri: string; authUrl: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/gdrive/oauth/start`,
      { method: 'POST', body: JSON.stringify({ remoteName }) }
    ),
  pollGdriveOauthSession: (id: string, state: string) =>
    request<{
      status: 'pending' | 'done' | 'error' | 'expired';
      remoteName?: string;
      email?: string | null;
      error?: string | null;
    }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/gdrive/oauth/session/${encodeURIComponent(state)}`
    ),
  startGdriveRcloneLogin: (id: string, remoteName: string) =>
    request<{
      ok: true;
      remoteName: string;
      localAuthUrl: string | null;
      googleAuthUrl: string | null;
    }>(`/api/devices/${encodeURIComponent(id)}/plugins/gdrive/rclone-login/start`, {
      method: 'POST',
      body: JSON.stringify({ remoteName }),
    }),
  completeGdriveRcloneLogin: (id: string, payload: { remoteName: string; callbackUrl: string }) =>
    request<{ ok: true; remoteName: string; quota: import('./types').GdriveQuota | null }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/gdrive/rclone-login/complete`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  pollGdriveRcloneLogin: (id: string) =>
    request<{
      status: 'pending' | 'done' | 'error';
      remoteName?: string;
      quota?: import('./types').GdriveQuota | null;
      error?: string;
    }>(`/api/devices/${encodeURIComponent(id)}/plugins/gdrive/rclone-login/poll`),
  cancelGdriveRcloneLogin: (id: string) =>
    request<{ ok: true }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/gdrive/rclone-login/cancel`,
      { method: 'POST' }
    ),
  testGdriveRemote: (id: string, remote: string) =>
    request<{ ok: true; remoteName: string; quota: import('./types').GdriveQuota | null }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/gdrive/remotes/${encodeURIComponent(remote)}/test`,
      { method: 'POST' }
    ),
  listGdriveFiles: (id: string, remote: string, folder: string) =>
    request<{ target: string; files: import('./types').GdriveFileItem[] }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/gdrive/remotes/${encodeURIComponent(remote)}/files?folder=${encodeURIComponent(folder)}`
    ),
  deleteGdriveRemote: (id: string, remote: string) =>
    request<{ ok: true; deleted: string }>(
      `/api/devices/${encodeURIComponent(id)}/plugins/gdrive/remotes/${encodeURIComponent(remote)}`,
      { method: 'DELETE' }
    ),
};

export function buildWsUrl(params: Record<string, string | number>): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const qs = new URLSearchParams(
    Object.entries(params).map(([k, v]) => [k, String(v)])
  ).toString();
  return `${protocol}//${window.location.host}${withBasePath('/ws')}?${qs}`;
}

export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  return `${(bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : decimals)} ${sizes[i]}`;
}

export function formatRate(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  return `${formatBytes(bytesPerSec, bytesPerSec >= 1024 * 1024 ? 2 : 1)}/s`;
}

export function formatUptime(sec: number): string {
  if (!sec || sec < 0) return '-';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
