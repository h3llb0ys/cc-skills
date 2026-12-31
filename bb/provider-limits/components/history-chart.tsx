import { DAY, type HistorySeries } from "../history-model";

export function HistoryChart({ series, now }: { series?: HistorySeries; now: number }) {
  if (!series?.points.length) return <small className="pl-muted">История появится после обновления</small>;
  const { points, spent, tokens } = series;
  const x = (at: number) => (3 + 274 * (1 - (now - at) / DAY)).toFixed(2);
  const y = (value: number) => (3 + (100 - value) * 0.56).toFixed(2);
  const path = points
    .map((p) => (p.start ? `M${x(p.at)} ${y(p.value)}` : `H${x(p.at)}V${y(p.value)}`))
    .join("");
  const amount =
    spent == null
      ? "Недостаточно замеров"
      : spent.toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + (tokens ? " ток." : " п. п.");
  return (
    <div className="pl-history">
      <svg viewBox="0 0 280 80" role="img" aria-label={"Остаток за 24 часа, замеров: " + points.length}>
        <path d="M3 3H277M3 31H277M3 59H277" stroke="currentColor" opacity=".14" strokeDasharray="3 4" />
        <path d={path} fill="none" stroke="#94acbf" strokeWidth="1.8" strokeLinejoin="round" />
        {points.map(
          (p, i) =>
            (i === points.length - 1 || (p.start && points[i + 1]?.start)) && (
              <circle key={p.at} cx={x(p.at)} cy={y(p.value)} r="2.6" fill="#94acbf" />
            ),
        )}
        <g fill="currentColor" opacity=".65" fontSize="10">
          <text x="0" y="75">
            −24 ч
          </text>
          <text x="140" y="75" textAnchor="middle">
            −12 ч
          </text>
          <text x="280" y="75" textAnchor="end">
            Сейчас
          </text>
        </g>
      </svg>
      <div className="pl-line">
        <small>Расход по замерам</small>
        <span>{amount}</span>
      </div>
    </div>
  );
}
