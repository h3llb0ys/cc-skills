import { Switch, QuotaBar, ResetTime, periodName } from "./shared";
import { useState } from "react";
import { formatPercent, quotaColor, QuotaGauge } from "./quota-gauge";
import { remaining, statusText, type Options, type Row, type UsageWindow } from "../model";

const presets = [30, 60, 300, 600, 900, 1800, 3600, 7200, 14400];
function duration(seconds: number) {
  if (seconds < 60) return seconds + " сек";
  if (seconds % 3600 === 0) return seconds / 3600 + " ч";
  return (seconds / 60).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + " мин";
}

type Provider = Options["providers"][string];
export type Controls = {
  current: Provider;
  timing: string;
  refresh: () => Promise<void>;
  seconds: number;
  update: (patch: Partial<Provider>) => void;
};

export function ProviderControls({ name, current, refresh, ...props }: Controls & { name: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button
        className="pl-refresh"
        type="button"
        aria-label={"Обновить · " + name}
        title={"Обновить " + name}
        disabled={busy || !current.enabled}
        aria-busy={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await refresh();
          } finally {
            setBusy(false);
          }
        }}
      >
        ↻
      </button>
      <IntervalPicker name={name} {...props} />
      <Switch
        label={"Показывать · " + name}
        checked={current.enabled}
        change={(enabled) => props.update({ enabled })}
      />
    </>
  );
}

function IntervalPicker({
  name,
  seconds,
  update,
  timing,
}: Pick<Controls, "seconds" | "update" | "timing"> & { name: string }) {
  const [custom, setCustom] = useState(false);
  const title = "Интервал обновления · " + name;
  const times = presets.includes(seconds) ? presets : [...presets, seconds].sort((a, b) => a - b);
  return (
    <>
      <div className="pl-interval" title={timing || title}>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          aria-hidden="true"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 6v6l4 2" />
        </svg>
        {custom ? (
          <>
            <input
              type="number"
              aria-label={title + ", минут"}
              autoFocus
              required
              min="0.5"
              max="1440"
              step="any"
              defaultValue={seconds / 60}
              onBlur={(e) => {
                if (!e.currentTarget.reportValidity()) return;
                const refreshSeconds = Math.round(e.currentTarget.valueAsNumber * 60);
                if (refreshSeconds !== seconds) update({ refreshSeconds });
                setCustom(false);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") setCustom(false);
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (e.currentTarget.reportValidity()) e.currentTarget.blur();
                }
              }}
            />
            мин
          </>
        ) : (
          <select
            value={seconds}
            aria-label={title}
            onChange={(e) =>
              e.target.value === "custom"
                ? setCustom(true)
                : update({ refreshSeconds: Number(e.target.value) })
            }
          >
            {times.map((t) => (
              <option key={t} value={t}>
                {duration(t)}
              </option>
            ))}
            <option value="custom">Свой…</option>
          </select>
        )}
      </div>
    </>
  );
}

export function Balance({ value }: { value?: number | null }) {
  const color = value == null ? undefined : quotaColor(value);
  return (
    <>
      {value != null && <QuotaBar value={value} />}
      <span className="pl-percent" style={{ color: value != null && value <= 25 ? color : undefined }}>
        {value != null ? formatPercent(value) : "—"}
      </span>
    </>
  );
}

export function ProviderRow({
  name,
  icon,
  row,
  controls,
}: {
  name: string;
  icon: React.ReactNode;
  row?: Row;
  controls: Controls;
}) {
  const { current, update } = controls;
  const [open, setOpen] = useState(false);
  const windows = row?.windows ?? [];
  const labels = windows.map((w) => w.label);
  const selected = current.windows ?? labels;
  const summary = windows
    .filter((w) => selected.includes(w.label))
    .map((w) => {
      const value = remaining(w);
      return periodName(w.label) + " " + (value == null ? "—" : formatPercent(value));
    });
  const status =
    row?.status !== "ok"
      ? row
        ? statusText[row.status]
        : "Лимиты недоступны"
      : summary.join(" · ") || (windows.length ? "Периоды скрыты" : "Нет данных");
  return (
    <div className="pl-provider" data-off={!current.enabled}>
      <div className="pl-title">
        <button
          type="button"
          className="pl-name"
          disabled={!windows.length}
          aria-expanded={windows.length ? open : undefined}
          onClick={() => setOpen(!open)}
        >
          {icon}
          <span>
            <strong>{name}</strong>
            <small data-warning={row && row.status !== "ok"} title={status}>
              {row?.status === "error" ? "⚠ " + (summary.length ? "Данные устарели" : "Нет ответа") : status}
            </small>
          </span>
        </button>
        <ProviderControls name={name} {...controls} />
      </div>
      {open && windows.length > 0 && (
        <div className="pl-periods">
          {windows.map((w) => (
            <PeriodRow
              key={w.label}
              window={w}
              disabled={!current.enabled}
              checked={selected.includes(w.label)}
              change={(on) =>
                update({ windows: on ? [...selected, w.label] : selected.filter((l) => l !== w.label) })
              }
            />
          ))}
          <label className="pl-auto">
            Все периоды автоматически
            <Switch
              disabled={!current.enabled}
              checked={current.windows === null}
              change={(auto) => update({ windows: auto ? null : labels })}
            />
          </label>
        </div>
      )}
    </div>
  );
}

function PeriodRow({ window, ...props }: { window: UsageWindow } & React.ComponentProps<typeof Switch>) {
  const value = remaining(window);
  return (
    <label className="pl-period">
      <QuotaGauge windows={[{ value }]} />
      <span>
        {periodName(window.label)}
        <ResetTime at={window.resetsAt} />
      </span>
      <Balance value={value} />
      <Switch {...props} />
    </label>
  );
}
