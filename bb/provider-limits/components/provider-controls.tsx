import { useState } from "react";
import { formatPercent, quotaColor, QuotaGauge } from "./quota-gauge";
import { remaining, statusText, type Options, type Row } from "../model";

const presets = [30, 60, 300, 600, 900, 1800, 3600, 7200, 14400];
function duration(seconds: number) {
  if (seconds < 60) return seconds + " сек";
  if (seconds % 3600 === 0) return seconds / 3600 + " ч";
  return (seconds / 60).toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + " мин";
}

type Provider = Options["providers"][string];
export type Controls = {
  current: Provider;
  seconds: number;
  update: (patch: Partial<Provider>) => void;
};

export function ProviderControls({ name, current, seconds, update }: Controls & { name: string }) {
  const [custom, setCustom] = useState(false);
  const title = "Интервал обновления · " + name;
  const times = presets.includes(seconds) ? presets : [...presets, seconds].sort((a,b) => a-b);
  return <>
    <div className="pl-interval">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 6v6l4 2" />
      </svg>
      {custom ? <>
        <input type="number" aria-label={title + ", минут"} autoFocus required
          min="0.5" max="1440" step="any" defaultValue={seconds / 60}
          onBlur={e => {
            if (!e.currentTarget.validity.valid) return;
            update({ refreshSeconds: Math.round(e.currentTarget.valueAsNumber * 60) });
            setCustom(false);
          }}
          onKeyDown={e => {
            if (e.key === "Escape") setCustom(false);
            if (e.key === "Enter") {
              e.preventDefault();
              if (e.currentTarget.reportValidity()) e.currentTarget.blur();
            }
          }} />
        мин
      </> : (
        <select value={seconds} aria-label={title} title={title}
          onChange={e => e.target.value === "custom" ? setCustom(true) : update({refreshSeconds: Number(e.target.value)})}>
          {times.map(t => <option key={t} value={t}>{duration(t)}</option>)}
          <option value="custom">Свой…</option>
        </select>
      )}
    </div>
    <input type="checkbox" role="switch" aria-label={"Показывать · " + name}
      checked={current.enabled} onChange={e => update({enabled: e.target.checked})} />
  </>;
}

export function Balance({ value }: { value?: number | null }) {
  const color = value == null ? undefined : quotaColor(value);
  return (
    <>
      {value != null && (
        <div className="pl-meter" aria-hidden="true">
          <div style={{ width: value + "%", background: color }} />
        </div>
      )}
      <span className="pl-percent" style={{ color: value != null && value <= 25 ? color : undefined }}>
        {value != null ? formatPercent(value) : "—"}
      </span>
    </>
  );
}

const periodNames = new Map([
  ["Weekly limit", "Неделя"],
  ["Weekly", "Неделя"],
  ["Current session", "Сессия"],
  ["5 hour", "5 часов"],
  ["5 hours", "5 часов"],
  ["Gemini 5h", "Gemini · 5 часов"],
  ["Gemini 7d", "Gemini · неделя"],
  ["Cursor plan", "Тариф Cursor"],
]);

export function ProviderRow({ name, icon, row, controls }: {
  name: string; icon: React.ReactNode; row?: Row; controls: Controls;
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
      return (periodNames.get(w.label) ?? w.label) + " " + (value == null ? "—" : formatPercent(value));
    });
  const status = row?.status !== "ok" ? (row ? statusText[row.status] : "Лимиты недоступны")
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
            <small data-warning={row && row.status !== "ok"}>{status}</small>
          </span>
        </button>
        <ProviderControls name={name} {...controls} />
      </div>
      {open && windows.length > 0 && (
        <div className="pl-periods">
          {windows.map((w) => {
            const value = remaining(w);
            const reset = Date.parse(w.resetsAt ?? "");
            return (
              <label className="pl-period" key={w.label}>
                <QuotaGauge windows={[{ value }]} />
                <span>
                  {periodNames.get(w.label) ?? w.label}
                  {Number.isFinite(reset) && (
                    <small>
                      {value == null
                        ? "Ждём обновления"
                        : "Сброс " +
                          new Date(reset).toLocaleString("ru-RU", {
                            day: "numeric",
                            month: "short",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                    </small>
                  )}
                </span>
                <Balance value={value} />
                <input
                  type="checkbox"
                  role="switch"
                  checked={selected.includes(w.label)}
                  disabled={!current.enabled}
                  onChange={(e) =>
                    update({
                      windows: e.target.checked
                        ? [...selected, w.label]
                        : selected.filter((l) => l !== w.label),
                    })
                  }
                />
              </label>
            );
          })}
          <label className="pl-auto">
            Все периоды автоматически
            <input
              type="checkbox"
              role="switch"
              disabled={!current.enabled}
              checked={current.windows === null}
              onChange={(e) => update({ windows: e.target.checked ? null : labels })}
            />
          </label>
        </div>
      )}
    </div>
  );
}
