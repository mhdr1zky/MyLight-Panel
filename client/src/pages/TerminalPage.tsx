import '@xterm/xterm/css/xterm.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { Minus, Plus, RefreshCw, Terminal as TerminalIcon, Trash2 } from 'lucide-react';
import { buildWsUrl } from '../api';

const MOBILE_KEYS: Array<{ label: string; data: string }> = [
  { label: 'Esc', data: '\x1b' },
  { label: 'Tab', data: '\t' },
  { label: 'Ctrl+C', data: '\x03' },
  { label: 'Ctrl+D', data: '\x04' },
  { label: 'Ctrl+L', data: '\x0c' },
  { label: '↑', data: '\x1b[A' },
  { label: '↓', data: '\x1b[B' },
  { label: '←', data: '\x1b[D' },
  { label: '→', data: '\x1b[C' },
];

interface TerminalPageProps {
  deviceId: string;
  deviceLabel: string;
}

export function TerminalPage({ deviceId, deviceLabel }: TerminalPageProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const [status, setStatus] = useState<'connecting' | 'connected' | 'closed' | 'error'>(
    'connecting'
  );
  const [fontSize, setFontSize] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth < 640 ? 12 : 14
  );
  const [sessionKey, setSessionKey] = useState(0);

  const sendKey = useCallback((data: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'input', data }));
      termRef.current?.focus();
    }
  }, []);

  const connect = useCallback(() => {
    setSessionKey((k) => k + 1);
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const term = new Terminal({
      cursorBlink: true,
      scrollback: 1500,
      fontSize,
      fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
      theme: {
        background: '#070b14',
        foreground: '#e2e8f0',
        cursor: '#22d3ee',
        selectionBackground: '#0e749066',
        black: '#0f172a',
        red: '#f43f5e',
        green: '#10b981',
        yellow: '#f59e0b',
        blue: '#38bdf8',
        magenta: '#c084fc',
        cyan: '#22d3ee',
        white: '#cbd5e1',
      },
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon());
    term.open(container);
    fitAddon.fit();

    termRef.current = term;
    fitRef.current = fitAddon;

    setStatus('connecting');
    term.writeln(`\x1b[36m[MyLight Panel] Menghubungkan SSH ke ${deviceLabel}...\x1b[0m`);

    const ws = new WebSocket(
      buildWsUrl({
        type: 'terminal',
        deviceId,
        cols: term.cols,
        rows: term.rows,
      })
    );
    wsRef.current = ws;

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'output') {
          term.write(msg.data);
        } else if (msg.type === 'status') {
          setStatus(msg.status);
          if (msg.status === 'closed') {
            term.writeln('\r\n\x1b[33m[Sesi SSH ditutup]\x1b[0m');
          }
        } else if (msg.type === 'error') {
          setStatus('error');
          term.writeln(`\r\n\x1b[31m[Error] ${msg.message}\x1b[0m`);
        }
      } catch {
        // ignore
      }
    };

    ws.onclose = () => {
      setStatus((prev) => (prev === 'error' ? 'error' : 'closed'));
    };

    const dataDispose = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    let rafId: number | null = null;
    const resizeObserver = new ResizeObserver(() => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        fitAddon.fit();
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      });
    });
    resizeObserver.observe(container);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
      dataDispose.dispose();
      ws.close();
      term.dispose();
      wsRef.current = null;
      termRef.current = null;
      fitRef.current = null;
    };
  }, [deviceId, deviceLabel, sessionKey]);

  useEffect(() => {
    if (termRef.current && fitRef.current) {
      termRef.current.options.fontSize = fontSize;
      fitRef.current.fit();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(
          JSON.stringify({
            type: 'resize',
            cols: termRef.current.cols,
            rows: termRef.current.rows,
          })
        );
      }
    }
  }, [fontSize]);

  return (
    <div className="flex h-[calc(100dvh-10.25rem-env(safe-area-inset-bottom))] min-h-[320px] flex-col overflow-hidden rounded-2xl border border-slate-800/90 bg-[#070b14] sm:h-[calc(100dvh-10.5rem-env(safe-area-inset-bottom))] lg:h-[calc(100dvh-8.5rem)]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-[#0f172a] px-3 py-2 sm:px-4 sm:py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <TerminalIcon className="h-4 w-4 shrink-0 text-cyan-400" />
          <span className="truncate font-mono text-xs font-semibold text-slate-200">{deviceLabel}</span>
          <span
            className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase ${
              status === 'connected'
                ? 'bg-emerald-500/15 text-emerald-300'
                : status === 'connecting'
                  ? 'bg-amber-500/15 text-amber-300'
                  : 'bg-rose-500/15 text-rose-300'
            }`}
          >
            {status}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            onClick={() => setFontSize((s) => Math.max(10, s - 1))}
            title="Perkecil font"
            aria-label="Perkecil font terminal"
            className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
          >
            <Minus className="h-3.5 w-3.5" />
          </button>
          <span className="w-6 text-center font-mono text-[11px] text-slate-400">{fontSize}</span>
          <button
            onClick={() => setFontSize((s) => Math.min(22, s + 1))}
            title="Perbesar font"
            aria-label="Perbesar font terminal"
            className="rounded-lg border border-slate-700 bg-slate-800 p-1.5 text-slate-300 hover:bg-slate-700"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => termRef.current?.clear()}
            className="ml-0.5 inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs text-slate-300 hover:bg-slate-700 sm:px-2.5"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Clear</span>
          </button>
          <button
            onClick={connect}
            className="inline-flex items-center gap-1 rounded-lg bg-cyan-600 px-2 py-1.5 text-xs font-medium text-white hover:bg-cyan-500 sm:px-2.5"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Reconnect</span>
          </button>
        </div>
      </div>

      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden" />

      {/* Quick helper keys bar for touch/mobile */}
      <div className="flex items-center gap-1.5 overflow-x-auto border-t border-slate-800 bg-[#0f172a] px-2 py-1.5 sm:hidden">
        {MOBILE_KEYS.map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={() => sendKey(k.data)}
            className="shrink-0 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1.5 font-mono text-[11px] font-medium text-slate-200 active:bg-slate-700"
          >
            {k.label}
          </button>
        ))}
      </div>
    </div>
  );
}
