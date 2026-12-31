import React, { useState } from "react";
import { ColorPalette } from "../../shared-ui/color-palette";
import { formatPercent } from "./quota-gauge";
import { StarimgBalance } from "./starimg-balance";
import { remaining, statusText, type KeyEdit, type Row } from "../model";

const colors = ["#22c55e", "#8b5cf6", "#87aecb", "#f97316", "#ec4899", "#14b8a6"];

export function StarimgKeys({
  keys,
  rows,
  enabled,
  toggle,
  change,
  existing,
}: {
  keys: KeyEdit[];
  rows: Row[];
  enabled: boolean;
  toggle: (enabled: boolean) => void;
  change: (keys: KeyEdit[]) => void;
  existing: KeyEdit[];
}) {
  const [palette, setPalette] = useState<string>();
  const [selected, select] = useState<string>();
  const active = keys.find((k) => k.id === selected) ?? keys.find((k) => k.enabled) ?? keys[0];
  const balance = (key: KeyEdit) => (key.accessCode?.trim() ? undefined : rows.find((r) => r.account?.id === key.id));
  const add = () => {
    const id = "starimg:" + crypto.randomUUID();
    const color = colors.find((c) => !keys.some((k) => k.color === c)) ?? colors[0];
    change([...keys, { id, name: keys.length ? "Новый ключ" : "Neon", color, enabled: true }]);
    select(id);
    setPalette(id);
  };
  const suffix = new Intl.PluralRules("ru").select(keys.length);
  return (
    <>
      <h3 className="pl-caption">Другие провайдеры</h3>
      <section className="pl-card pl-keys" aria-label="Starimg">
        <div className="pl-line">
          <span aria-hidden="true">✦</span>
          <strong>Starimg</strong>
          <small>
            {keys.length} {suffix === "one" ? "ключ" : suffix === "few" ? "ключа" : "ключей"}
          </small>
          <input
            type="checkbox"
            role="switch"
            aria-label="Показывать Starimg"
            checked={enabled}
            onChange={(e) => toggle(e.target.checked)}
          />
        </div>
        {keys.map((key) => {
          const stored = existing.some((k) => k.id === key.id);
          const row = balance(key);
          const left = row?.windows[0] && remaining(row.windows[0]);
          const patch = (value: Partial<KeyEdit>) => {
            select(key.id);
            change(keys.map((k) => (k.id === key.id ? { ...k, ...value } : k)));
          };
          const name = key.name || "Starimg";
          return (
            <div
              className="pl-entry"
              key={key.id}
              onMouseEnter={() => select(key.id)}
              onFocus={() => select(key.id)}
            >
              <div className="pl-key" data-off={!enabled || !key.enabled}>
                <button
                  type="button"
                  className="pl-star"
                  style={{ color: key.color }}
                  aria-label={`Цвет · ${name}`}
                  aria-expanded={palette === key.id}
                  onClick={() => setPalette(palette === key.id ? undefined : key.id)}
                >
                  ✦
                </button>
                <div className="pl-key-name">
                  <input
                    aria-label="Название ключа"
                    required pattern=".*\S.*"
                    maxLength={48}
                    value={key.name}
                    onChange={(e) => patch({ name: e.target.value })}
                  />
                  <input
                    type="password"
                    autoComplete="new-password"
                    aria-label={`Ключ доступа · ${name}`}
                    placeholder={stored ? "••••••••" : "Ключ доступа"}
                    pattern=".*\S.*" required={!stored}
                    maxLength={512}
                    value={key.accessCode ?? ""}
                    onChange={(e) => patch({ accessCode: e.target.value })}
                  />
                </div>
                <span className="pl-percent" data-low={left != null && left <= 10}>
                  {left != null ? formatPercent(left) : row ? statusText[row.status] : "—"}
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  checked={key.enabled}
                  aria-label={`Показывать · ${name}`}
                  onChange={(e) => patch({ enabled: e.target.checked })}
                />
                <button
                  type="button"
                  className="pl-remove"
                  aria-label={`Удалить · ${name}`}
                  onClick={() => change(keys.filter((k) => k.id !== key.id))}
                >
                  ×
                </button>
              </div>
              {palette === key.id && (
                <ColorPalette
                  color={key.color}
                  onChange={(color) => patch({ color: color ?? colors[0] })}
                />
              )}
            </div>
          );
        })}
        <button className="pl-add" type="button" onClick={add}>
          ＋　Добавить ключ
        </button>
      </section>
      {active && (
        <>
          <small className="pl-muted">При наведении на кружочек</small>
          <div className="pl-card">
            <StarimgBalance
              account={active}
              row={balance(active)}
              hidden={!enabled || !active.enabled}
            />
          </div>
        </>
      )}
      <small className="pl-muted">
        Нажмите на звезду, чтобы сменить цвет. Для входа нужен ключ доступа из кабинета Starimg.
      </small>
    </>
  );
}
