import React from "react";

export function formatPercent(value: number, maximumFractionDigits = 2) {
  return value.toLocaleString("ru-RU", { maximumFractionDigits }) + "%";
}

export function quotaColor(value: number, index = 0) {
  if (value <= 10) return "#f87171";
  if (value <= 25) return "#fbbf24";
  return index ? "#42c9b0" : "#94acbf";
}

type GaugeProps = {
  windows: { value: number | null }[];
  star?: string;
  stale?: boolean;
};

export function QuotaGauge({ windows, star, stale }: GaugeProps) {
  const step = Math.min(4, 10 / Math.max(1, windows.length - 1));
  return (
    <svg width="46" height="46" viewBox="0 0 48 48" fill="none" strokeWidth="2.5" aria-hidden="true">
      {(windows.length ? windows : [{ value: null }]).map(({ value }, i) => {
        const radius = 21 - i * step;
        return (
          <g key={i}>
            <circle cx="24" cy="24" r={radius} stroke="currentColor" opacity=".16" />
            {value !== null && (
              <circle cx="24" cy="24" r={radius} stroke={quotaColor(value, i)}
                opacity={stale ? 0.45 : 1} pathLength="100" strokeDasharray={`${value} 100`}
                transform="rotate(-90 24 24)" strokeLinecap="round" />
            )}
          </g>
        );
      })}
      {star && <path fill={star} d="M24 13l3 8 8 3-8 3-3 8-3-8-8-3 8-3z" />}
    </svg>
  );
}
