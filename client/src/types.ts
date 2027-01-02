export type AuthType = 'password' | 'privateKey';
export type ConnectionStatus = 'connected' | 'connecting' | 'disconnected';
export type PowerAction =
  | 'drop_caches'
  | 'sync_ntp'
  | 'restart_network'
  | 'reboot'
  | 'shutdown';
export type ServiceAction =
  | 'start'
  | 'stop'
  | 'restart'
  | 'reload'
  | 'enable'
  | 'disable';

export type NavTab =
  | 'fleet'
  | 'home'
  | 'websites'
  | 'deploy'
  | 'databases'
  | 'backups'
  | 'health'
  | 'files'
  | 'docker'
  | 'plugins'
  | 'services'
  | 'network'
  | 'storage'
  | 'cron'
  | 'terminal'
  | 'settings';

export interface DeviceProfile {
  id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  useSudo?: boolean;
  authType: AuthType;
  group?: string;
  notes?: string;
  pinnedServices: string[];
  status: ConnectionStatus;
  createdAt: string;
  updatedAt: string;
}

export interface DeviceFormPayload {
  name: string;
  host: string;
  port: number;
  username: string;
  useSudo?: boolean;
  authType: AuthType;
  secret?: string;
  passphrase?: string;
  group?: string;
  notes?: string;
  deviceId?: string;
}

export interface TestConnectionResponse {
  ok: true;
  latencyMs: number;
  hostname: string;
  os: string;
  model: string;
}

export interface ThermalZone {
  zone: string;
  type: string;
  tempC: number;
}

export interface DiskInfo {
  filesystem: string;
  mount: string;
  sizeBytes: number;
  usedBytes: number;
  availBytes: number;
  usePercent: number;
}

export interface NetworkInterfaceMetrics {
  name: string;
  state: string;
  ips: string[];
  rxBytesPerSec: number;
  txBytesPerSec: number;
  rxTotalBytes: number;
  txTotalBytes: number;
}

export interface SystemMetrics {
  timestamp: number;
  hostname: string;
  os: string;
  kernel: string;
  arch: string;
  model: string;
  uptimeSec: number;
  coreCount: number;
  loadAvg: [number, number, number];
  cpu: {
    totalPercent: number;
    cores: number[];
    freqMhz: number | null;
    governor: string | null;
    availableGovernors: string[];
  };
  thermal: ThermalZone[];
  memory: {
    totalBytes: number;
    usedBytes: number;
    availableBytes: number;
    cachedBytes: number;
    swapTotalBytes: number;
    swapUsedBytes: number;
  };
  disks: DiskInfo[];
  network: {
    interfaces: NetworkInterfaceMetrics[];
  };
  counts: {
    websitesEnabled: number;
    databases: number;
    dockerRunning: number;
    dockerTotal: number;
    servicesRunning: number;
  };
  pinnedServices: Array<{ unit: string; active: string }>;
}

export interface ServiceItem {
  unit: string;
  load: string;
  active: string;
  sub: string;
  description: string;
  pinned: boolean;
}

export interface MetricHistoryPoint {
  time: string;
  cpu: number;
  temp: number;
  ram: number;
  netByIface: Record<string, { rxKB: number; txKB: number }>;
}

export type NginxSiteSource = 'nginx' | 'conf.d';

export interface NginxSiteSummary {
  name: string;
  source?: NginxSiteSource;
  configPath?: string;
  enabled: boolean;
  hasBackup: boolean;
  serverNames: string[];
  listenPorts: string[];
  mode: 'proxy' | 'php' | 'static' | 'unknown';
  target: string;
  publicUrl?: string | null;
  sizeBytes: number;
  modifiedAt: string;
}

export interface AaPanelSiteSummary {
  name: string;
  configPath: string;
  enabled: boolean;
  stopped: boolean;
  hasBackup: boolean;
  serverNames: string[];
  listenPorts: string[];
  mode: 'proxy' | 'php' | 'static' | 'unknown';
  target: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface AaPanelWwwrootDir {
  name: string;
  path: string;
  modifiedAt: string;
}

export interface AaPanelStatusResponse {
  webServer?: 'apache' | 'nginx';
  hasAaPanelNginx: boolean;
  hasAaPanelApache?: boolean;
  hasVhostDir: boolean;
  hasWwwroot: boolean;
  nginxStatus: string;
  apacheStatus?: string;
  webServerStatus?: string;
  vhostDir: string;
  wwwrootDir: string;
  phpIncludes: string[];
  phpSockets: string[];
  sites: AaPanelSiteSummary[];
  wwwrootDirs: AaPanelWwwrootDir[];
}

export interface DatabaseItem {
  name: string;
  tables: number;
  sizeMb: number;
  isSystem: boolean;
}

export interface DatabaseUserItem {
  user: string;
  host: string;
}

export interface TailscalePeer {
  id: string;
  hostName: string;
  dnsName: string;
  os: string;
  ips: string[];
  online: boolean;
  active: boolean;
  relay: string;
  curAddr: string;
  rxBytes: number;
  txBytes: number;
}

export interface TailscaleStatus {
  version: string;
  backendState: string;
  ips: string[];
  self: {
    hostName: string;
    dnsName: string;
    os: string;
    online: boolean;
  } | null;
  peers: TailscalePeer[];
}

export interface VnstatTrafficEntry {
  date: { year: number; month?: number; day?: number };
  rx: number;
  tx: number;
}

export interface VnstatInterface {
  name: string;
  traffic: {
    total: { rx: number; tx: number };
    day?: VnstatTrafficEntry[];
    month?: VnstatTrafficEntry[];
  };
}

export interface NetworkInsights {
  tailscale: TailscaleStatus | null;
  vnstat: {
    vnstatversion: string;
    interfaces: VnstatInterface[];
  } | null;
}

export interface StorageAnalysis {
  rootDisk: {
    sizeBytes: number;
    usedBytes: number;
    availBytes: number;
    usePercent: number;
  };
  topDirs: Array<{ path: string; sizeBytes: number }>;
  cleanable: {
    aptCacheBytes: number;
    journalUsage: string;
    tmpBytes: number;
  };
}

export type CleanupAction =
  | 'apt_clean'
  | 'apt_autoremove'
  | 'journal_vacuum'
  | 'docker_prune'
  | 'tmp_clean';

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  isSymlink: boolean;
  sizeBytes: number;
  mode: string;
  modifiedAt: string;
}

export interface DockerContainerItem {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  ports: string;
  cpu: string;
  memUsage: string;
  memPerc: string;
}

export interface DockerImageItem {
  id: string;
  repository: string;
  tag: string;
  size: string;
  created: string;
}

export type DockerAction = 'start' | 'stop' | 'restart' | 'remove';

export interface FleetSummaryItem {
  device: DeviceProfile;
  online: boolean;
  latencyMs: number | null;
  hostname: string;
  os: string;
  uptimeSec: number;
  load1m: number;
  ramPercent: number;
  diskPercent: number;
  tempC: number | null;
  ips: string[];
  error: string | null;
}

export interface BatchCommandResult {
  deviceId: string;
  name: string;
  host: string;
  ok: boolean;
  code: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  error: string | null;
}

export interface CronJobItem {
  lineIndex: number;
  schedule: string;
  command: string;
  enabled: boolean;
  raw: string;
}

export interface OpenPortItem {
  proto: string;
  state: string;
  localAddr: string;
  port: number;
  process: string;
}

export interface StorageToolStatus {
  name: string;
  available: boolean;
  pkg: string;
  required: boolean;
}

export interface BlockPartition {
  name: string;
  path: string;
  parentPath: string;
  sizeBytes: number;
  fstype: string;
  label: string;
  uuid: string;
  mountpoints: string[];
  usedBytes: number;
  availBytes: number;
  usePercent: number;
  inFstab: boolean;
  fstabOptions: string;
  fstabMountPoint: string;
  ro: boolean;
  protected: boolean;
  protectedReason: string;
}

export interface BlockDevice {
  name: string;
  path: string;
  sizeBytes: number;
  type: string;
  tran: string;
  rm: boolean;
  hotplug: boolean;
  model: string;
  vendor: string;
  fstype: string;
  label: string;
  uuid: string;
  mountpoints: string[];
  ro: boolean;
  protected: boolean;
  protectedReason: string;
  isExternal: boolean;
  partitions: BlockPartition[];
}

export interface FstabEntry {
  source: string;
  mountPoint: string;
  fstype: string;
  options: string;
  dump: string;
  pass: string;
  raw: string;
}

export interface MountedExternalDisk {
  path: string;
  mountPoint: string;
  fstype: string;
  uuid: string;
  sizeBytes: number;
  usedBytes: number;
  availBytes: number;
  usePercent: number;
}

export interface StorageDisksResponse {
  devices: BlockDevice[];
  tools: StorageToolStatus[];
  protectedPaths: string[];
  fstabEntries: FstabEntry[];
  mountedExternal: MountedExternalDisk[];
  rootDisk: {
    sizeBytes: number;
    usedBytes: number;
    availBytes: number;
    usePercent: number;
  };
}

export interface WebRootCandidate {
  id: string;
  name: string;
  siteName: string | null;
  siteEnabled: boolean;
  siteMode: 'php' | 'static' | 'unknown' | 'folder';
  sourcePath: string;
  isSymlink: boolean;
  symlinkTarget: string | null;
  sizeBytes: number;
  onExternal: boolean;
  backupPaths: string[];
  hasNginxBackup: boolean;
}

export type MigrationMode = 'nginx_root' | 'symlink';

export interface DatabaseStorageStatus {
  installed: boolean;
  serviceUnit: string;
  active: string;
  version: string;
  datadir: string;
  sizeBytes: number;
  onExternal: boolean;
  confDir: string;
  hasCustomConfig: boolean;
  hasSystemdMountGuard: boolean;
  appArmorActive: boolean;
}

export type GitAuthMode = 'none' | 'pat' | 'ssh_key';
export type DeployStatus = 'uninitialized' | 'synced' | 'update_available' | 'deploying' | 'failed';

export interface DeployProgress {
  action: 'init' | 'deploy' | 'rollback';
  phase: string;
  message: string;
  percent: number;
  startedAt: string;
  elapsedMs: number;
  lastLine?: string;
}

export interface DeployHistoryEntry {
  id: string;
  timestamp: string;
  trigger: 'manual' | 'auto' | 'rollback' | 'init';
  prevSha: string;
  newSha: string;
  commitMessage: string;
  ok: boolean;
  durationMs: number;
  output: string;
}

export interface DeploymentItem {
  id: string;
  deviceId: string;
  name: string;
  siteName?: string;
  repoUrl: string;
  branch: string;
  targetPath: string;
  authMode: GitAuthMode;
  hasToken: boolean;
  deployKeyPath?: string;
  chownUser?: string;
  preservePaths: string[];
  postDeployCommands: string[];
  autoCheckEnabled: boolean;
  autoCheckIntervalSec: number;
  autoDeploy: boolean;
  lastCheckedAt?: string;
  lastDeployedAt?: string;
  lastLocalSha?: string;
  lastRemoteSha?: string;
  lastCommitMsg?: string;
  lastError?: string;
  status: DeployStatus;
  progress?: DeployProgress | null;
  historyCount: number;
  latestHistory: DeployHistoryEntry | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeploymentPayload {
  name: string;
  siteName?: string | null;
  repoUrl: string;
  branch: string;
  targetPath: string;
  authMode: GitAuthMode;
  token?: string;
  clearToken?: boolean;
  deployKeyPath?: string;
  chownUser?: string;
  preservePaths: string[];
  postDeployCommands: string[];
  autoCheckEnabled: boolean;
  autoCheckIntervalSec: number;
  autoDeploy: boolean;
}

export interface GitCommitInfo {
  sha: string;
  shortSha: string;
  author: string;
  date: string;
  subject: string;
}

export interface BackupRunEntry {
  id: string;
  timestamp: string;
  trigger: 'manual' | 'scheduled';
  ok: boolean;
  durationMs: number;
  fileName: string;
  sizeBytes: number;
  localPath?: string;
  rcloneTarget?: string;
  output: string;
}

export interface BackupConfig {
  id: string;
  deviceId: string;
  name: string;
  enabled: boolean;
  schedule: 'daily' | 'weekly';
  hour: number;
  minute: number;
  includeDatabases: boolean;
  databases: string[];
  includeSourcePaths: string[];
  excludePatterns: string[];
  includeNginx: boolean;
  includeEnvPaths: string[];
  targetLocalMount?: string;
  targetLocalSubdir: string;
  rcloneRemote?: string;
  keepLast: number;
  lastRunAt?: string;
  lastOk?: boolean;
  history: BackupRunEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface AlertEventEntry {
  id: string;
  timestamp: string;
  deviceId: string;
  severity: 'warning' | 'critical' | 'recovery';
  kind: 'temp' | 'disk' | 'varlog' | 'service' | 'test';
  message: string;
  sentTo: string[];
}

export interface AlertConfig {
  deviceId: string;
  enabled: boolean;
  intervalSec: number;
  cooldownMin: number;
  maxTempC: number;
  maxDiskPercent: number;
  maxVarLogPercent: number;
  watchedServices: string[];
  autoRestartServices: boolean;
  hasTelegramToken: boolean;
  telegramChatId: string;
  hasDiscordWebhook: boolean;
  events: AlertEventEntry[];
  updatedAt: string;
}

export interface ProcessItem {
  pid: number;
  ppid: number;
  user: string;
  cpuPercent: number;
  memPercent: number;
  rssKb: number;
  comm: string;
  args: string;
  protected: boolean;
}

export interface WebStackConfig {
  webServices: string[];
}

export interface CasaOsConfig {
  casaosPort: number;
  casaosServices: string[];
  automountUsb?: boolean;
}

export interface CasaOsUserItem {
  id: number;
  username: string;
  role: string;
  email: string;
  nickname: string;
  description: string;
  createdAt: string;
  updatedAt: string;
}

export interface DockerConfig {
  usbMount?: string;
  dockerDataRoot?: string;
  rememberContainers: boolean;
  lastContainers: string[];
  dockerServices: string[];
}

export interface WifiNetworkItem {
  ssid: string;
  signal: number;
  security: string;
  device: string;
  active: boolean;
}

export interface WifiNmcliConfig {
  wifiServices?: string[];
  autoConnectEnabled?: boolean;
  wifiRouteMetric?: number;
  lanFriendlyMode?: boolean;
}

export interface WifiDeviceInfo {
  device: string;
  type: string;
  state: string;
  connection: string;
}

export interface WifiProfileItem {
  name: string;
  uuid: string;
  ssid: string;
  device: string;
  autoconnect: boolean;
  priority: number;
  routeMetric: number | null;
  state: string;
  active: boolean;
}

export interface WifiStatusResponse {
  nmcliInstalled: boolean;
  nmcliVersion: string | null;
  nmActive: string;
  nmEnabled: string;
  wifiRadio: string;
  wifiDriver: string | null;
  powersaveDisabled: boolean;
  netplanRenderer: string | null;
  rfkillSoftBlocked: boolean;
  rfkillHardBlocked: boolean;
  wifiDevices: WifiDeviceInfo[];
  ethernetDevices: WifiDeviceInfo[];
  defaultRoutes: string[];
  conflicts: string[];
  profiles: WifiProfileItem[];
  config: WifiNmcliConfig;
}

export interface SambaShareItem {
  name: string;
  path: string;
  comment: string;
  readOnly: boolean;
  guestOk: boolean;
  browseable: boolean;
}

export interface TailscaleRouteItem {
  mode: 'serve' | 'funnel';
  httpsPort: number;
  path: string;
  target: string;
  url: string | null;
}

export interface TunnelHelperStatus {
  tailscaleInstalled: boolean;
  tailscaleActive: string;
  tailscaleIp: string | null;
  tailscaleDnsName?: string | null;
  tailscaleBackendState?: string | null;
  tailscaleAuthUrl?: string | null;
  tailscaleServeStatus: string;
  tailscaleFunnelStatus: string;
  routes?: TailscaleRouteItem[];
  localPorts?: Array<{ port: number; process: string }>;
  cloudflaredInstalled: boolean;
  cloudflaredActive: string;
  cloudflaredVersion: string | null;
}

export interface PluginHostPreflight {
  os: string;
  arch: string;
  memTotalBytes: number;
  memAvailBytes: number;
  rootDisk: {
    sizeBytes: number;
    usedBytes: number;
    availBytes: number;
    usePercent: number;
  };
  usbMounts: Array<{
    mount: string;
    sizeBytes: number;
    usedBytes: number;
    availBytes: number;
    usePercent: number;
  }>;
  nginxInstalled: boolean;
  mariadbInstalled: boolean;
  phpFpmUnit: string;
  dockerInstalled: boolean;
  casaosInstalled: boolean;
  tailscaleInstalled: boolean;
  cloudflaredInstalled: boolean;
  tailscaleIp: string | null;
  sambaInstalled: boolean;
  nmcliInstalled: boolean;
  wifiSsid: string | null;
  btDevice?: string | null;
  btHardware?: boolean;
  bluezInstalled?: boolean;
  btBlocked?: boolean;
  btRunning?: boolean;
  casaosPort: number | null;
  dockerDataRoot: string | null;
  casaosUnits: string[];
  devmonInstalled?: boolean;
  devmonActive?: boolean;
  runningContainers: string[];
  busyPorts: Array<{ port: number; address: string; process: string }>;
  services: {
    nginx: string;
    mariadb: string;
    phpFpm: string;
    docker: string;
    casaos: string;
    tailscaled: string;
    cloudflared: string;
    smbd: string;
    nmbd: string;
    networkManager: string;
    bluetooth?: string;
  };
  webRunning: boolean;
  casaosRunning: boolean;
  dockerRunning: boolean;
  tunnelRunning: boolean;
  sambaRunning: boolean;
  wifiRunning: boolean;
  casaosWarnings: string[];
  dockerWarnings: string[];
  telegramConnected?: boolean;
  telegramEnabled?: boolean;
  telegramBotUsername?: string;
  telegramMonitorRunning?: boolean;
}

export interface WebStackLiveProbe {
  os: string;
  arch: string;
  memTotalBytes: number;
  memAvailBytes: number;
  nginxInstalled: boolean;
  mariadbInstalled: boolean;
  phpFpmUnit: string;
  running: boolean;
  services: {
    nginx: string;
    mariadb: string;
    phpFpm: string;
  };
  warnings: string[];
}

export interface CasaOsLiveProbe {
  os: string;
  arch: string;
  casaosInstalled: boolean;
  casaosPort: number | null;
  casaosUnits: string[];
  devmonInstalled?: boolean;
  devmonActive?: boolean;
  running: boolean;
  services: {
    casaos: string;
  };
  warnings: string[];
}

export interface DockerLiveProbe {
  os: string;
  arch: string;
  rootDisk: {
    sizeBytes: number;
    usedBytes: number;
    availBytes: number;
    usePercent: number;
  };
  usbMounts: Array<{
    mount: string;
    sizeBytes: number;
    usedBytes: number;
    availBytes: number;
    usePercent: number;
  }>;
  dockerInstalled: boolean;
  dockerDataRoot: string | null;
  runningContainers: string[];
  running: boolean;
  services: {
    docker: string;
  };
  warnings: string[];
}

export interface TunnelLiveProbe {
  tailscaleInstalled: boolean;
  cloudflaredInstalled: boolean;
  tailscaleIp: string | null;
  running: boolean;
  services: {
    tailscaled: string;
    cloudflared: string;
  };
  warnings: string[];
}

export interface CloudflareTunnelLiveProbe {
  cloudflaredInstalled: boolean;
  cloudflaredCertExists: boolean;
  cloudflaredServiceInstalled: boolean;
  cloudflaredMode?: string;
  cloudflaredUnit?: string | null;
  cloudflaredDocker?: string | null;
  apiConnected: boolean;
  accountName: string | null;
  selectedTunnelName: string | null;
  running: boolean;
  services: {
    cloudflared: string;
  };
  warnings: string[];
}

export interface FluffyChatLiveProbe {
  fluffychatInstalled: boolean;
  fluffychatSiteEnabled: boolean;
  fluffychatPort: number;
  fluffychatHomeserver: string | null;
  fluffychatMode?: 'standalone' | 'nginx' | 'none';
  nginxInstalled: boolean;
  running: boolean;
  services: {
    nginx: string;
    standalone?: string;
  };
  warnings: string[];
}

export interface GdriveLiveProbe {
  rcloneInstalled: boolean;
  rcloneVersion: string;
  remotes: string[];
  remoteCount: number;
  backupJobCount: number;
  warnings: string[];
}

export interface GdriveRemoteInfo {
  name: string;
  email: string | null;
  connectedAt: string | null;
  authMode: 'rclone_web' | 'oauth_direct' | 'detected';
}

export interface GdriveQuota {
  total: number;
  used: number;
  free: number;
  trashed: number;
}

export interface GdriveFileItem {
  name: string;
  sizeBytes: number;
  modTime: string;
  isDir: boolean;
  mimeType: string;
}

export interface GdrivePluginStatus {
  rcloneInstalled: boolean;
  rcloneVersion: string;
  remotes: GdriveRemoteInfo[];
  oauth: {
    clientId: string;
    hasClientId: boolean;
    hasClientSecret: boolean;
    usingEnvCredentials: boolean;
    redirectUri: string;
  };
  defaultRemote: string;
  defaultFolder: string;
  rcloneAuthSession: {
    running: boolean;
    remoteName: string | null;
  };
  backups: BackupConfig[];
}

export interface CloudflarePublicAuth {
  connected: boolean;
  tokenLabel: string | null;
  accountId: string | null;
  accountName: string | null;
  tokenStatus: 'valid' | 'invalid' | 'unknown';
  selectedTunnelId: string | null;
  selectedTunnelName: string | null;
  updatedAt: string | null;
}

export interface CloudflareOauthState {
  status: 'idle' | 'starting' | 'waiting' | 'success' | 'error';
  url: string | null;
  running: boolean;
  certExists: boolean;
  certPath: string | null;
  certModifiedAt: string | null;
  output: string;
}

export interface CloudflareStatusResponse {
  arch: string;
  cloudflaredInstalled: boolean;
  cloudflaredPath: string | null;
  cloudflaredVersion: string | null;
  serviceInstalled: boolean;
  serviceUnit?: string | null;
  serviceActive: string;
  serviceEnabled: string;
  serviceMode: 'token' | 'config' | 'docker' | 'process' | 'unknown';
  runtimeMode?: 'systemd' | 'docker' | 'process' | 'none';
  processRunning?: boolean;
  processSummary?: string | null;
  dockerContainer?: string | null;
  dockerImage?: string | null;
  dockerState?: string | null;
  oauthCertExists: boolean;
  oauthCertPath: string | null;
  oauthCertModifiedAt: string | null;
  localConfigPath: string | null;
  localConfigExists: boolean;
  apiAuth: CloudflarePublicAuth;
  oauthSession: CloudflareOauthState | null;
}

export interface CloudflareIngressRule {
  hostname?: string;
  path?: string;
  service: string;
  originRequest?: {
    noTLSVerify?: boolean;
    httpHostHeader?: string;
  };
}

export interface CloudflareApiTunnelItem {
  id: string;
  name: string;
  status: string;
  createdAt: string | null;
  configSrc: string;
  connectionsCount: number;
  colos: string[];
  connections?: Array<{
    coloName: string;
    originIp: string;
    clientVersion: string;
    openedAt: string | null;
  }>;
  hostnames?: string[];
  rulesCount?: number;
}

export interface CloudflareTunnelDnsRecord {
  id: string;
  zoneId: string;
  zoneName: string;
  name: string;
  content: string;
  proxied: boolean;
}

export interface CloudflareLocalTunnelItem {
  id: string;
  name: string;
  created_at?: string;
  connections?: Array<{ colo_name?: string; origin_ip?: string }>;
}

export interface FluffyChatStatusResponse {
  installDir: string;
  installed: boolean;
  installedVersion: string | null;
  diskUsage: string;
  standaloneInstalled?: boolean;
  standaloneActive?: string;
  serverMode?: 'standalone' | 'nginx' | 'none';
  serviceActive?: boolean;
  nginxInstalled: boolean;
  nginxActive: string;
  nginxConfigPath: string | null;
  siteEnabled: boolean;
  port: number;
  serverName: string;
  configJson: Record<string, unknown>;
  rawConfigJson: string;
}

export interface FluffyChatReleaseInfo {
  latestVersion: string;
  downloadUrl: string;
  publishedAt: string | null;
  htmlUrl: string;
  releaseNotes: string;
}

export interface FluffyChatMatrixStatus {
  arch: string;
  installed: boolean;
  serviceInstalled: boolean;
  serviceActive: string;
  version: string | null;
  diskUsage: string;
  memoryBytes: number;
  config: {
    serverName: string;
    port: number;
    allowRegistration: boolean;
    publicOpen?: boolean;
    registrationToken: string;
    allowFederation: boolean;
    maxRequestSizeMb: number;
  } | null;
}

export interface FluffyChatMatrixUsersResponse {
  serverName: string;
  users: string[];
  raw: string;
}

export interface FluffyChatBackupList {
  backupDir: string;
  schedule: 'off' | 'daily' | 'weekly';
  hour: number;
  keepCount: number;
  totalBytes: number;
  items: Array<{
    filename: string;
    sizeBytes: number;
    createdAt: string;
  }>;
}

export interface SambaLiveProbe {
  sambaInstalled: boolean;
  running: boolean;
  services: {
    smbd: string;
    nmbd: string;
  };
  warnings: string[];
}

export interface WifiLiveProbe {
  nmcliInstalled: boolean;
  wifiRadio?: string;
  wifiSsid: string | null;
  running: boolean;
  services: {
    networkManager: string;
  };
  warnings: string[];
}

export interface BluetoothLiveProbe {
  btHardware: boolean;
  btDevice: string | null;
  bluezInstalled: boolean;
  btBlocked: boolean;
  running: boolean;
  services: {
    bluetooth: string;
  };
  warnings: string[];
}

export interface AaPanelLiveProbe {
  aapanelDetected: boolean;
  webServer?: 'apache' | 'nginx';
  vhostCount: number;
  wwwrootCount: number;
  running: boolean;
  services: {
    nginx: string;
    apache?: string;
  };
  warnings: string[];
}

export interface TelegramNotifyLiveProbe {
  connected: boolean;
  hasBotToken: boolean;
  botUsername: string;
  accountName: string;
  accountUsername: string;
  hostname: string;
  monitorRunning: boolean;
  controlEnabled?: boolean;
  botControlRunning?: boolean;
  lastSentAt: string | null;
  lastError: string | null;
  warnings: string[];
}

export interface PluginItem {
  id: string;
  name: string;
  shortName: string;
  version: string;
  category: 'stack' | 'network' | 'storage' | 'system';
  description: string;
  requirements: string[];
  comingSoon?: boolean;
  installed: boolean;
  enabled: boolean;
  status: 'not_installed' | 'disabled' | 'active' | 'coming_soon';
  installedAt: string | null;
  updatedAt: string | null;
  config: WebStackConfig | CasaOsConfig | DockerConfig | Record<string, unknown>;
  live:
    | WebStackLiveProbe
    | CasaOsLiveProbe
    | DockerLiveProbe
    | TunnelLiveProbe
    | CloudflareTunnelLiveProbe
    | FluffyChatLiveProbe
    | GdriveLiveProbe
    | SambaLiveProbe
    | WifiLiveProbe
    | BluetoothLiveProbe
    | AaPanelLiveProbe
    | TelegramNotifyLiveProbe
    | null;
  probeError: string | null;
}

export interface UfwRuleItem {
  index: number;
  to: string;
  action: string;
  from: string;
  v6: boolean;
  comment: string;
  raw: string;
}

export interface UfwStatusResponse {
  available: boolean;
  active: boolean;
  canManage: boolean;
  isRoot: boolean;
  port: number;
  portAllowed: boolean;
  sshPort: number;
  rules: UfwRuleItem[];
  raw: string;
  error: string | null;
}

export interface PanelSettingsResponse {
  port: number;
  configuredPort: number;
  host: string;
  configuredHost: string;
  pendingRestart: boolean;
  envFilePath: string;
  envWritable: boolean;
  autoRestartSupported: boolean;
  gateEnabled: boolean;
  gateCode: string;
  localIps: string[];
  suggestedUrls: string[];
  ufw: UfwStatusResponse;
}

export interface AntiCrashServiceCandidate {
  unit: string;
  enabled: boolean;
  active: boolean;
}

export interface AntiCrashThresholds {
  bootDelaySec: number;
  stepDelaySec: number;
  minFreeMb: number;
  maxTempC: number;
  maxLoadInt: number;
  maxDiskPct: number;
  maxUncleanBoots: number;
}

export interface AntiCrashRecommendation {
  level: 'none' | 'recommended' | 'upgrade' | 'safe_mode';
  title: string;
  message: string;
}

export interface AntiCrashShieldStatus {
  supported: boolean;
  installed: boolean;
  needsUpgrade: boolean;
  safeModeActive: boolean;
  uncleanBoots: number;
  cutCount: number;
  healthGuardActive: string;
  healthGuardMemKb: number | null;
  staggerTimerEnabled: string;
  healthyTimerEnabled: string;
  bootGuardEnabled: string;
  sshOomProtected: boolean;
  kernelPanic: string;
  staggerServices: string[];
  detectedHeavyServices: AntiCrashServiceCandidate[];
  thresholds: AntiCrashThresholds;
  memTotalMb: number | null;
  memAvailMb: number | null;
  tempC: number | null;
  diskUsedPct: number | null;
  recommendation: AntiCrashRecommendation;
  logTail: string;
}

export interface AntiCrashInstallPayload {
  staggeredServices?: string[];
  bootDelaySec?: number;
  stepDelaySec?: number;
  minFreeMb?: number;
  maxTempC?: number;
  maxLoadInt?: number;
  maxDiskPct?: number;
  maxUncleanBoots?: number;
}

export interface TelegramBootIps {
  local: string[];
  tailscale: string[];
  publicIp: string | null;
}

export interface TelegramBootPendingLogin {
  sessionId: string;
  botUsername: string;
  botFirstName: string;
  pairCode: string;
  deepLink: string;
  expiresAt: string;
}

export type TelegramControlLevel = 'readonly' | 'standard' | 'admin';

export interface TelegramBootStatusResponse {
  enabled: boolean;
  notifyOnIpChange: boolean;
  controlEnabled?: boolean;
  controlLevel?: TelegramControlLevel;
  allowShellExec?: boolean;
  defaultDeviceId?: string;
  botControlRunning?: boolean;
  lastCommandAt?: string | null;
  botLastError?: string | null;
  panelMode?: 'hybrid' | 'telegram';
  webRunning?: boolean;
  connected: boolean;
  hasBotToken: boolean;
  botUsername: string;
  botFirstName: string;
  chatId: string;
  accountName: string;
  accountUsername: string;
  connectedAt: string | null;
  lastSentAt: string | null;
  lastSentReason: 'boot' | 'reconnect' | 'ip_change' | 'manual' | null;
  lastSentIps: TelegramBootIps | null;
  lastError: string | null;
  hostname: string;
  internetOnline: boolean;
  currentIps: TelegramBootIps;
  panelUrls: string[];
  tailscaleDns?: string | null;
  tailscaleHttpsUrls?: string[];
  publicHttpsUrls?: string[];
  bootNotifiedThisRun: boolean;
  monitorRunning?: boolean;
  pendingLogin: TelegramBootPendingLogin | null;
  updatedAt: string;
}
