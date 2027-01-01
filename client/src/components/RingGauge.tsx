import { memo } from 'react';

interface RingGaugeProps {
  title: string;
  percent: number;
  centerLabel?: string;
  subtitle: string;
  detail?: string;
  warnAt?: number;
  critAt?: number;
}

export const RingGauge = memo(function RingGauge({
  title,
  percent,
  centerLabel,
  subtitle,
  detail,
  warnAt = 70,
  critAt = 85,
}: RingGaugeProps) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const size = 92;
  const stroke = 8;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - clamped / 100);

  let color = '#10b981'; // emerald-500
  let badgeClass = 'text-emerald-400';
  if (clamped >= critAt) {
    color = '#f43f5e'; // rose-500
    badgeClass = 'text-rose-400';
  } else if (clamped >= warnAt) {
    color = '#f59e0b'; // amber-500
    badgeClass = 'text-amber-400';
  }

  return (
    <div className="flex flex-col items-center rounded-2xl border border-slate-800/90 bg-[#0f172a]/90 p-3.5 text-center shadow-sm transition hover:border-slate-700/90 sm:p-5">
      <div className="relative flex items-center justify-center">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="h-[78px] w-[78px] -rotate-90 sm:h-[96px] sm:w-[96px]">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="#1e293b"
            strokeWidth={stroke}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            className="transition-all duration-300 ease-out"
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={`text-base font-bold tracking-tight sm:text-lg ${badgeClass}`}>
            {centerLabel ?? `${Math.round(clamped)}%`}
          </span>
        </div>
      </div>

      <h3 className="mt-2.5 text-xs font-semibold text-slate-200 sm:mt-3 sm:text-sm">{title}</h3>
      <p className="mt-0.5 line-clamp-1 text-[11px] font-medium text-slate-400 sm:text-xs">{subtitle}</p>
      {detail && <p className="mt-0.5 line-clamp-1 text-[10px] text-slate-500 sm:mt-1 sm:text-[11px]">{detail}</p>}
    </div>
  );
});
