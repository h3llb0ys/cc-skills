import React, { useState } from "react";
import { ColorPalette } from "../../shared-ui/color-palette";
import { remaining, statusText, type KeyEdit, type Row } from "../model";

const colors = ["#22c55e", "#8b5cf6", "#87aecb", "#f97316", "#ec4899", "#14b8a6"];

export function StarimgKeys({ keys, rows, enabled, toggle, change, existing }: {
  keys: KeyEdit[];
  rows: Row[];
  enabled: boolean;
  toggle: (enabled: boolean) => void;
  change: (keys: KeyEdit[]) => void;
  existing: KeyEdit[];
}) {
  const [palette, setPalette] = useState<string>();
  const add = () => {
    const color = colors.find(c => !keys.some(k => k.color === c)) ?? colors[0];
    change([...keys, {
      id: "starimg:" + crypto.randomUUID(), name: keys.length ? "Ключ " + (keys.length + 1) : "Neon",
      color, enabled: true,
    }]);
  };
  return <>
    <h3>Другие провайдеры</h3>
    <fieldset className="pl-keys">
      <legend>Starimg</legend>
      <label>
        <input type="checkbox" checked={enabled} onChange={e => toggle(e.target.checked)} />
        Показывать Starimg
      </label>
      <small className="pl-muted">Нужен ключ доступа из кабинета Starimg. Нажмите на звезду для выбора цвета.</small>
      {keys.map(key => {
        const stored = existing.some(k => k.id === key.id);
        const row = rows.find(r => r.id === key.id);
        const left = row?.windows[0] && remaining(row.windows[0]);
        const patch = (value: Partial<KeyEdit>) =>
          change(keys.map(k => k.id === key.id ? { ...k, ...value } : k));
        const name = key.name || "Starimg";
        return <div key={key.id}>
          <div className="pl-key">
            <button type="button" className="pl-star" style={{ color: key.color }}
              aria-label={`Цвет · ${name}`} aria-expanded={palette === key.id}
              onClick={() => setPalette(palette === key.id ? undefined : key.id)}>✦</button>
            <input aria-label="Название ключа" required maxLength={48} value={key.name}
              onChange={e => patch({ name: e.target.value })} />
            <input type="password" autoComplete="new-password" aria-label={`Ключ доступа · ${name}`}
              placeholder={stored ? "••••••••" : "Ключ доступа"} required={!stored}
              maxLength={512} value={key.accessCode ?? ""}
              onChange={e => patch({ accessCode: e.target.value })} />
            <input type="checkbox" checked={key.enabled} aria-label={`Показывать · ${name}`}
              onChange={e => patch({ enabled: e.target.checked })} />
            <button type="button" aria-label={`Удалить · ${name}`}
              onClick={() => change(keys.filter(k => k.id !== key.id))}>×</button>
          </div>
          {palette === key.id && <ColorPalette color={key.color}
            onChange={color => patch({ color: color ?? colors[0] })} />}
          {enabled && key.enabled && row && <small className="pl-muted">
            {row.status === "ok" && left != null
              ? `Осталось ${left.toLocaleString("ru-RU", { maximumFractionDigits: 2 })}%`
              : statusText[row.status]}
          </small>}
        </div>;
      })}
      <button type="button" onClick={add}>＋ Добавить ключ</button>
    </fieldset>
  </>;
}
