import { Network } from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatBytes, formatRate } from '../api';
import type { MetricHistoryPoint, NetworkInterfaceMetrics } from '../types';

interface HomeChartsProps {
  history: MetricHistoryPoint[];
  cpuCores: number[];
  netChartData: Array<{ time: string; rx: number; tx: number }>;
  interfaces: NetworkInterfaceMetrics[];
  activeIfaceName: string;
  activeIface?: NetworkInterfaceMetrics;
  onSelectIface: (name: string) => void;
}

export default function HomeCharts({
  history,
  cpuCores,
  netChartData,
  interfaces,
  activeIfaceName,
  activeIface,
  onSelectIface,
}: HomeChartsProps) {
  return (
    <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-2">
      <div className="rounded-2xl border border-slate-800/90 bg-slate-950/60 p-3.5 sm:p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-100">CPU &amp; Suhu Real-time</h2>
            <p className="truncate text-xs text-slate-400">
              Per-core: {cpuCores.map((c, idx) => `C${idx} ${Math.round(c)}%`).join(' • ')}
            </p>
          </div>
          <div className="flex items-center gap-3 text-[11px]">
            <span className="flex items-center gap-1 text-cyan-300">
              <span className="h-2 w-2 rounded-full bg-cyan-400" />
              CPU %
            </span>
            <span className="flex items-center gap-1 text-amber-300">
              <span className="h-2 w-2 rounded-full bg-amber-400" />
              Temp °C
            </span>
          </div>
        </div>

        <div className="h-48 sm:h-56">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={history}>
              <defs>
                <linearGradient id="cpuGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#22d3ee" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#22d3ee" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="tempGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.25} />
                  <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis dataKey="time" stroke="#64748b" fontSize={10} tickLine={false} />
              <YAxis domain={[0, 100]} stroke="#64748b" fontSize={10} tickLine={false} width={30} />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0f172a',
                  borderColor: '#334155',
                  borderRadius: '0.75rem',
                  fontSize: '12px',
                }}
              />
              <Area
                type="monotone"
                dataKey="cpu"
                name="CPU (%)"
                stroke="#22d3ee"
                strokeWidth={2}
                fill="url(#cpuGrad)"
                isAnimationActive={false}
              />
              <Area
                type="monotone"
                dataKey="temp"
                name="Suhu (°C)"
                stroke="#f59e0b"
                strokeWidth={2}
                fill="url(#tempGrad)"
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-800/90 bg-slate-950/60 p-3.5 sm:p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Network className="h-4 w-4 text-emerald-400" />
              Trafik Jaringan
            </h2>
            <p className="truncate text-xs text-slate-400">
              RX {formatRate(activeIface?.rxBytesPerSec || 0)} • TX{' '}
              {formatRate(activeIface?.txBytesPerSec || 0)}
              {activeIface
                ? ` • Total ${formatBytes(activeIface.rxTotalBytes)} / ${formatBytes(activeIface.txTotalBytes)}`
                : ''}
            </p>
          </div>

          <select
            value={activeIfaceName}
            onChange={(e) => onSelectIface(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 font-mono text-xs text-slate-200 outline-none focus:border-cyan-500"
          >
            {interfaces.map((iface) => (
              <option key={iface.name} value={iface.name}>
                {iface.name} ({iface.state})
              </option>
            ))}
          </select>
        </div>

        <div className="h-48 sm:h-56">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={netChartData}>
              <defs>
                <linearGradient id="rxGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#10b981" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="txGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#818cf8" stopOpacity={0.3} />
                  <stop offset="95%" stopColor="#818cf8" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
              <XAxis dataKey="time" stroke="#64748b" fontSize={10} tickLine={false} />
              <YAxis stroke="#64748b" fontSize={10} tickLine={false} width={34} />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#0f172a',
                  borderColor: '#334155',
                  borderRadius: '0.75rem',
                  fontSize: '12px',
                }}
              />
              <Area
                type="monotone"
                dataKey="rx"
                name="RX (KB/s)"
                stroke="#10b981"
                strokeWidth={2}
                fill="url(#rxGrad)"
                isAnimationActive={false}
              />
              <Area
                type="monotone"
                dataKey="tx"
                name="TX (KB/s)"
                stroke="#818cf8"
                strokeWidth={2}
                fill="url(#txGrad)"
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
}
