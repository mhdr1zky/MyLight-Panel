export type PanelRunMode = 'hybrid' | 'telegram';

export interface StartWebServerOptions {
  autoStopMinutes?: number;
  onAutoStop?: (minutes: number) => void;
}

export interface WebServerStatus {
  mode: PanelRunMode;
  running: boolean;
  host: string;
  port: number;
  urls: string[];
  startedAt: string | null;
  autoStopAt: string | null;
}

type WebServerModule = typeof import('./webServer');

let loadedModule: WebServerModule | null = null;

export function getPanelRunMode(): PanelRunMode {
  const raw = String(process.env.MYLIGHT_MODE || 'hybrid').trim().toLowerCase();
  return raw === 'telegram' ? 'telegram' : 'hybrid';
}

function getDefaultStatus(): WebServerStatus {
  return {
    mode: getPanelRunMode(),
    running: false,
    host: process.env.HOST || '127.0.0.1',
    port: Number(process.env.PORT) || 4100,
    urls: [],
    startedAt: null,
    autoStopAt: null,
  };
}

export function getWebServerStatus(): WebServerStatus {
  if (!loadedModule) {
    return getDefaultStatus();
  }
  const state = loadedModule.getWebServerInstanceState();
  return {
    mode: getPanelRunMode(),
    ...state,
  };
}

export async function startWebServer(options?: StartWebServerOptions): Promise<WebServerStatus> {
  if (!loadedModule) {
    // Lazy-load Express, CORS, WS, and all API routes only when the web panel is actually needed
    loadedModule = await import('./webServer');
  }
  const state = await loadedModule.startWebServerInstance(options);
  return {
    mode: getPanelRunMode(),
    ...state,
  };
}

export async function stopWebServer(): Promise<WebServerStatus> {
  if (!loadedModule) {
    return getDefaultStatus();
  }
  const state = await loadedModule.stopWebServerInstance();
  return {
    mode: getPanelRunMode(),
    ...state,
  };
}
