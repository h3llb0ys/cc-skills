import { quotaColor } from "./quota-gauge";

export function Switch({
  label,
  checked,
  disabled,
  change,
}: {
  label?: string;
  checked: boolean;
  disabled?: boolean;
  change: (on: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(e) => change(e.target.checked)}
    />
  );
}

export function QuotaBar({ value }: { value: number }) {
  return (
    <div className="pl-meter" aria-hidden="true">
      <div style={{ width: value + "%", background: quotaColor(value) }} />
    </div>
  );
}

export function timestamp(ms: number) {
  return new Date(ms).toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function resetText(ms: number, now = Date.now()) {
  const mins = Math.ceil((ms - now) / 60000);
  if (mins <= 0) return "Ждём обновления";
  const hours = Math.floor(mins / 60);
  const parts =
    hours >= 24
      ? [Math.floor(hours / 24) + " д", hours % 24 && (hours % 24) + " ч"]
      : [hours && hours + " ч", mins % 60 && (mins % 60) + " мин"];
  return "Сброс через " + parts.filter(Boolean).join(" ");
}

export function ResetTime({ at }: { at: string | null }) {
  const ms = Date.parse(at ?? "");
  return Number.isFinite(ms) ? <small title={timestamp(ms)}>{resetText(ms)}</small> : null;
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

export const periodName = (label: string) => periodNames.get(label) ?? label;
