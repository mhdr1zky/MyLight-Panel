import type { Server as HttpServer } from 'http';
import { URL } from 'url';
import { WebSocket, WebSocketServer } from 'ws';
import type { ClientChannel } from 'ssh2';
import { isRequestAuthenticated } from '../auth';
import { collectMetrics } from '../metrics/collector';
import { deviceStore } from '../store/deviceStore';
import { sshPool } from '../ssh/sshPool';
import { getEffectiveBasePath } from '../utils/basePath';

const rawInterval = Number(process.env.METRICS_INTERVAL_MS);
const METRICS_INTERVAL_MS =
  Number.isFinite(rawInterval) && rawInterval > 0
    ? Math.max(1500, Math.min(60000, Math.floor(rawInterval)))
    : 2500;

interface MetricsRoom {
  subscribers: Set<WebSocket>;
  timer: NodeJS.Timeout | null;
  busy: boolean;
  lastPayload: string | null;
  lastAt: number;
}

const metricsRooms = new Map<string, MetricsRoom>();

function safeSend(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

function broadcastRaw(room: MetricsRoom, serialized: string): void {
  for (const client of room.subscribers) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(serialized);
    }
  }
}

function subscribeMetrics(ws: WebSocket, deviceId: string): void {
  const pinnedCheck = deviceStore.getPinnedServices(deviceId);
  if (pinnedCheck === null) {
    safeSend(ws, { type: 'error', message: 'Server profile tidak ditemukan' });
    ws.close();
    return;
  }

  let room = metricsRooms.get(deviceId);
  const isNewRoom = !room;

  if (!room) {
    room = {
      subscribers: new Set<WebSocket>(),
      timer: null,
      busy: false,
      lastPayload: null,
      lastAt: 0,
    };
    metricsRooms.set(deviceId, room);
  }

  room.subscribers.add(ws);

  // Immediately serve fresh snapshot if available so joining clients don't wait a full tick
  if (room.lastPayload && Date.now() - room.lastAt < METRICS_INTERVAL_MS) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(room.lastPayload);
    }
  }

  const activeRoom = room;
  const runTick = async () => {
    if (activeRoom.busy || activeRoom.subscribers.size === 0) return;
    activeRoom.busy = true;
    try {
      const pinnedServices = deviceStore.getPinnedServices(deviceId);
      if (pinnedServices === null) {
        const errPayload = JSON.stringify({
          type: 'error',
          message: 'Server profile tidak ditemukan',
        });
        broadcastRaw(activeRoom, errPayload);
        for (const client of activeRoom.subscribers) {
          client.close();
        }
        return;
      }
      const metrics = await collectMetrics(deviceId, pinnedServices);
      if (activeRoom.subscribers.size > 0) {
        const serialized = JSON.stringify({ type: 'metrics', data: metrics });
        activeRoom.lastPayload = serialized;
        activeRoom.lastAt = Date.now();
        broadcastRaw(activeRoom, serialized);
      }
    } catch (err) {
      if (activeRoom.subscribers.size > 0) {
        const errPayload = JSON.stringify({
          type: 'error',
          message: err instanceof Error ? err.message : 'Gagal membaca metrik STB',
        });
        broadcastRaw(activeRoom, errPayload);
      }
    } finally {
      activeRoom.busy = false;
    }
  };

  if (isNewRoom) {
    void runTick();
    activeRoom.timer = setInterval(() => {
      void runTick();
    }, METRICS_INTERVAL_MS);
    activeRoom.timer.unref?.();
  }

  ws.on('close', () => {
    const current = metricsRooms.get(deviceId);
    if (!current) return;
    current.subscribers.delete(ws);
    if (current.subscribers.size === 0) {
      if (current.timer) {
        clearInterval(current.timer);
        current.timer = null;
      }
      metricsRooms.delete(deviceId);
    }
  });
}

export interface WebSocketServerHandle {
  wss: WebSocketServer;
  closeAll: () => void;
}

export function attachWebSocketServer(server: HttpServer): WebSocketServerHandle {
  const wss = new WebSocketServer({ noServer: true });

  const handleUpgrade = (req: import('http').IncomingMessage, socket: import('stream').Duplex, head: Buffer) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      const basePath = getEffectiveBasePath(req);
      const isWsPath =
        reqUrl.pathname === '/ws' || Boolean(basePath && reqUrl.pathname === `${basePath}/ws`);
      if (!isWsPath) {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } catch {
      socket.destroy();
    }
  };

  server.on('upgrade', handleUpgrade);

  wss.on('connection', async (ws, req) => {
    if (!isRequestAuthenticated(req)) {
      safeSend(ws, { type: 'error', message: 'Unauthorized: silakan login terlebih dahulu.' });
      ws.close(4401, 'Unauthorized');
      return;
    }

    const reqUrl = new URL(req.url || '/ws', 'http://127.0.0.1');
    const type = reqUrl.searchParams.get('type');
    const deviceId = reqUrl.searchParams.get('deviceId') || '';

    if (!deviceId) {
      safeSend(ws, { type: 'error', message: 'Missing deviceId parameter' });
      ws.close();
      return;
    }

    if (type === 'metrics') {
      subscribeMetrics(ws, deviceId);
      return;
    }

    if (type === 'terminal') {
      const cols = Number(reqUrl.searchParams.get('cols')) || 100;
      const rows = Number(reqUrl.searchParams.get('rows')) || 30;
      let stream: ClientChannel | null = null;

      try {
        safeSend(ws, { type: 'status', status: 'connecting' });
        stream = await sshPool.openShell(deviceId, cols, rows);
        safeSend(ws, { type: 'status', status: 'connected' });

        stream.on('data', (chunk: Buffer) => {
          safeSend(ws, { type: 'output', data: chunk.toString('utf8') });
        });

        stream.stderr.on('data', (chunk: Buffer) => {
          safeSend(ws, { type: 'output', data: chunk.toString('utf8') });
        });

        stream.on('close', () => {
          safeSend(ws, { type: 'status', status: 'closed' });
          if (ws.readyState === WebSocket.OPEN) {
            ws.close();
          }
        });

        ws.on('message', (raw) => {
          if (!stream) return;
          try {
            const msg = JSON.parse(raw.toString('utf8'));
            if (msg.type === 'input' && typeof msg.data === 'string') {
              stream.write(msg.data);
            } else if (msg.type === 'resize') {
              const nextRows = Math.max(10, Math.min(120, Math.floor(Number(msg.rows) || 30)));
              const nextCols = Math.max(20, Math.min(300, Math.floor(Number(msg.cols) || 100)));
              stream.setWindow(nextRows, nextCols, 0, 0);
            }
          } catch {
            // ignore malformed frame
          }
        });

        ws.on('close', () => {
          if (stream) {
            try {
              stream.end();
              stream.close();
            } catch {
              // ignore
            }
            stream = null;
          }
        });
      } catch (err) {
        safeSend(ws, {
          type: 'error',
          message: err instanceof Error ? err.message : 'Gagal membuka sesi SSH terminal',
        });
        ws.close();
      }
      return;
    }

    safeSend(ws, { type: 'error', message: `Unknown WebSocket type: ${type}` });
    ws.close();
  });

  const closeAll = () => {
    server.removeListener('upgrade', handleUpgrade);
    for (const room of metricsRooms.values()) {
      if (room.timer) {
        clearInterval(room.timer);
        room.timer = null;
      }
      for (const client of room.subscribers) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      room.subscribers.clear();
    }
    metricsRooms.clear();

    for (const client of wss.clients) {
      try {
        client.terminate();
      } catch {
        // ignore
      }
    }

    try {
      wss.close();
    } catch {
      // ignore
    }
  };

  return { wss, closeAll };
}
