import { statusText, type Row, type UsageWindow } from "../model";
import { formatPercent, QuotaGauge } from "./quota-gauge";
import { periodName, QuotaBar, ResetTime, timestamp } from "./shared";

export function QuotaTooltip({
  row,
  name,
  windows,
  updatedAt,
  error,
}: {
  row: Row;
  name: string;
  windows: (UsageWindow & { value: number | null })[];
  updatedAt: number | null;
  error: string | null;
}) {
  const observed = row.observedAt ?? updatedAt;
  return (
    <>
      <div className="pl-line">
        <QuotaGauge windows={windows} star={row.account?.color} stale={!!error || row.status === "error"} />
        <strong>{row.account?.name ?? name}</strong>
        <small>{row.account ? "Starimg" : row.plan}</small>
      </div>
      {windows.map(({ label, value, tokens, resetsAt, usedPercent }) => (
        <div className="pl-window" key={label}>
          <div className="pl-line">
            <b>{periodName(label)}</b>
            {value != null && <span>Осталось {formatPercent(value)}</span>}
          </div>
          {value != null && (
            <>
              <QuotaBar value={value} />
              <small>
                {tokens
                  ? Math.max(0, tokens.total - tokens.used).toLocaleString("ru-RU") +
                    " из " +
                    tokens.total.toLocaleString("ru-RU") +
                    " токенов"
                  : "Использовано " + formatPercent(usedPercent)}
              </small>
            </>
          )}
          <ResetTime at={resetsAt} />
        </div>
      ))}
      {row.status !== "ok" && <p>{statusText[row.status]}</p>}
      {error && <p>{error}</p>}
      <small className="pl-muted">Обновлено: {observed ? timestamp(observed) : "ещё нет данных"}</small>
    </>
  );
}
