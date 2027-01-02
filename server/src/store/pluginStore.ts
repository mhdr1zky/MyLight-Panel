import fs from 'fs';
import path from 'path';
import { DATA_DIR } from '../utils/crypto';
import { assertValidMountPoint, assertValidServiceName } from '../utils/sanitize';

export interface WebStackConfig {
  webServices: string[];
}

export interface CasaOsConfig {
  casaosPort: number;
  casaosServices: string[];
  automountUsb?: boolean;
}

export interface DockerConfig {
  usbMount?: string;
  dockerDataRoot?: string;
  rememberContainers: boolean;
  lastContainers: string[];
  dockerServices: string[];
}

export interface WifiNmcliConfig {
  wifiServices: string[];
  autoConnectEnabled: boolean;
  wifiRouteMetric: number;
  lanFriendlyMode: boolean;
}

export interface StoredPluginState {
  deviceId: string;
  pluginId: string;
  installed: boolean;
  enabled: boolean;
  version: string;
  installedAt: string;
  updatedAt: string;
  config:
    | WebStackConfig
    | CasaOsConfig
    | DockerConfig
    | WifiNmcliConfig
    | Record<string, unknown>;
}

const PLUGINS_FILE = path.join(DATA_DIR, 'plugins.json');

export const DEFAULT_WEB_SERVICES = ['nginx', 'php8.2-fpm', 'mariadb'];
export const DEFAULT_DOCKER_SERVICES = ['docker', 'docker.socket', 'containerd'];
export const DEFAULT_CASAOS_SERVICES = [
  'casaos-gateway',
  'casaos-message-bus',
  'casaos-local-storage',
  'casaos-user-service',
  'casaos-app-management',
  'casaos',
];

export function defaultWebStackConfig(): WebStackConfig {
  return {
    webServices: [...DEFAULT_WEB_SERVICES],
  };
}

export function defaultCasaOsConfig(): CasaOsConfig {
  return {
    casaosPort: 81,
    casaosServices: [...DEFAULT_CASAOS_SERVICES],
    automountUsb: false,
  };
}

export function defaultDockerConfig(): DockerConfig {
  return {
    rememberContainers: true,
    lastContainers: [],
    dockerServices: [...DEFAULT_DOCKER_SERVICES],
  };
}

export function defaultWifiNmcliConfig(): WifiNmcliConfig {
  return {
    wifiServices: ['NetworkManager'],
    autoConnectEnabled: true,
    wifiRouteMetric: 600,
    lanFriendlyMode: true,
  };
}

export function sanitizeWifiNmcliConfig(
  input: Partial<WifiNmcliConfig>,
  existing?: Partial<WifiNmcliConfig>
): WifiNmcliConfig {
  const base = { ...defaultWifiNmcliConfig(), ...(existing || {}) };
  const rawMetric =
    input.wifiRouteMetric !== undefined ? Number(input.wifiRouteMetric) : base.wifiRouteMetric;
  const wifiRouteMetric =
    Number.isInteger(rawMetric) && rawMetric >= -1 && rawMetric <= 65535
      ? rawMetric
      : base.wifiRouteMetric;

  return {
    wifiServices: sanitizeServiceList(input.wifiServices, base.wifiServices),
    autoConnectEnabled:
      input.autoConnectEnabled !== undefined
        ? Boolean(input.autoConnectEnabled)
        : base.autoConnectEnabled,
    wifiRouteMetric,
    lanFriendlyMode:
      input.lanFriendlyMode !== undefined ? Boolean(input.lanFriendlyMode) : base.lanFriendlyMode,
  };
}

function ensureDir(): void {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
}

function readAll(): StoredPluginState[] {
  ensureDir();
  if (!fs.existsSync(PLUGINS_FILE)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(PLUGINS_FILE, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAll(items: StoredPluginState[]): void {
  ensureDir();
  const tmp = `${PLUGINS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(items, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, PLUGINS_FILE);
}

function sanitizeServiceList(list: unknown, fallback: string[]): string[] {
  if (!Array.isArray(list)) return fallback;
  const cleaned = list
    .map((s) => String(s).trim())
    .filter(Boolean)
    .map((s) => assertValidServiceName(s));
  return cleaned.length > 0 ? Array.from(new Set(cleaned)).slice(0, 20) : fallback;
}

export function sanitizeWebStackConfig(
  input: Partial<WebStackConfig>,
  existing?: Partial<WebStackConfig>
): WebStackConfig {
  const base = { ...defaultWebStackConfig(), ...(existing || {}) };
  return {
    webServices: sanitizeServiceList(input.webServices, base.webServices),
  };
}

export function sanitizeCasaOsConfig(
  input: Partial<CasaOsConfig>,
  existing?: Partial<CasaOsConfig>
): CasaOsConfig {
  const base = { ...defaultCasaOsConfig(), ...(existing || {}) };
  const rawPort = input.casaosPort !== undefined ? Number(input.casaosPort) : base.casaosPort;
  const casaosPort =
    Number.isInteger(rawPort) && rawPort >= 80 && rawPort <= 65535 ? rawPort : base.casaosPort;

  const automountUsb =
    input.automountUsb !== undefined
      ? Boolean(input.automountUsb)
      : Boolean(base.automountUsb);

  return {
    casaosPort,
    casaosServices: sanitizeServiceList(input.casaosServices, base.casaosServices),
    automountUsb,
  };
}

export function sanitizeDockerConfig(
  input: Partial<DockerConfig>,
  existing?: Partial<DockerConfig>
): DockerConfig {
  const base = { ...defaultDockerConfig(), ...(existing || {}) };

  let usbMount = base.usbMount;
  if (input.usbMount !== undefined) {
    const trimmed = String(input.usbMount || '').trim();
    usbMount = trimmed ? assertValidMountPoint(trimmed) : undefined;
  }

  const rememberContainers =
    input.rememberContainers !== undefined
      ? Boolean(input.rememberContainers)
      : base.rememberContainers;

  const lastContainers = Array.isArray(input.lastContainers)
    ? input.lastContainers
        .map((c) => String(c).trim())
        .filter((c) => /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/.test(c))
        .slice(0, 50)
    : base.lastContainers;

  return {
    usbMount,
    dockerDataRoot:
      input.dockerDataRoot !== undefined
        ? String(input.dockerDataRoot || '').trim() || undefined
        : base.dockerDataRoot,
    rememberContainers,
    lastContainers,
    dockerServices: sanitizeServiceList(input.dockerServices, base.dockerServices),
  };
}

export const pluginStore = {
  listByDevice(deviceId: string): StoredPluginState[] {
    return readAll().filter((p) => p.deviceId === deviceId);
  },

  listByPlugin(pluginId: string): StoredPluginState[] {
    return readAll().filter((p) => p.pluginId === pluginId);
  },

  setEnabledByPlugin(pluginId: string, enabled: boolean): void {
    const items = readAll();
    const now = new Date().toISOString();
    let changed = false;
    for (let i = 0; i < items.length; i++) {
      if (items[i].pluginId === pluginId && items[i].installed && items[i].enabled !== enabled) {
        items[i] = { ...items[i], enabled, updatedAt: now };
        changed = true;
      }
    }
    if (changed) writeAll(items);
  },

  get(deviceId: string, pluginId: string): StoredPluginState | null {
    return readAll().find((p) => p.deviceId === deviceId && p.pluginId === pluginId) || null;
  },

  upsert(state: Omit<StoredPluginState, 'installedAt' | 'updatedAt'>): StoredPluginState {
    const items = readAll();
    const idx = items.findIndex(
      (p) => p.deviceId === state.deviceId && p.pluginId === state.pluginId
    );
    const now = new Date().toISOString();
    if (idx >= 0) {
      const updated: StoredPluginState = {
        ...items[idx],
        ...state,
        updatedAt: now,
      };
      items[idx] = updated;
      writeAll(items);
      return updated;
    }
    const created: StoredPluginState = {
      ...state,
      installedAt: now,
      updatedAt: now,
    };
    items.push(created);
    writeAll(items);
    return created;
  },

  remove(deviceId: string, pluginId: string): boolean {
    const items = readAll();
    const next = items.filter((p) => !(p.deviceId === deviceId && p.pluginId === pluginId));
    if (next.length === items.length) return false;
    writeAll(next);
    return true;
  },
};
