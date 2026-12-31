import React, { useState } from "react";
import { ColorPalette } from "../../shared-ui/color-palette";
import { Balance, ProviderControls, type Controls } from "./provider-controls";
import { remaining, statusText, type KeyEdit, type Row } from "../model";

const colors = ["#22c55e", "#8b5cf6", "#87aecb", "#f97316", "#ec4899", "#14b8a6"];

export function StarimgKeys({
  keys,
  rows,
  controls,
  change,
  existing,
}: {
  keys: KeyEdit[];
  rows: Row[];
  controls: Controls;
  change: (keys: KeyEdit[]) => void;
  existing: KeyEdit[];
}) {
  const { enabled } = controls.current;
  const [palette, setPalette] = useState<string>();
  const add = () => {
    const id = "starimg:" + crypto.randomUUID();
    const color = colors.find((c) => !keys.some((k) => k.color === c)) ?? colors[0];
    change([...keys, { id, name: keys.length ? "Новый ключ" : "Neon", color, enabled: true }]);
    setPalette(id);
  };
  const suffix = new Intl.PluralRules("ru").select(keys.length);
  return (
    <>
      <h3 className="pl-caption">Другие провайдеры</h3>
      <section className="pl-card pl-keys" aria-label="Starimg">
        <div className="pl-title">
          <span aria-hidden="true">✦</span>
          <div className="pl-grow">
            <strong>Starimg</strong>
            <small>
              {keys.length} {suffix === "one" ? "ключ" : suffix === "few" ? "ключа" : "ключей"}
            </small>
          </div>
          <ProviderControls name="Starimg" {...controls} />
        </div>
        {keys.map((key) => {
          const stored = existing.some((k) => k.id === key.id);
          const row = key.accessCode?.trim() ? undefined : rows.find((r) => r.account?.id === key.id);
          const left = row?.windows[0] && remaining(row.windows[0]);
          const patch = (value: Partial<KeyEdit>) => {
            change(keys.map((k) => (k.id === key.id ? { ...k, ...value } : k)));
          };
          const name = key.name || "Starimg";
          return (
            <div className="pl-entry" key={key.id}>
              <div className="pl-key" data-off={!enabled || !key.enabled}>
                <button
                  type="button"
                  className="pl-star"
                  style={{ color: key.color }}
                  aria-label={`Цвет · ${name}`}
                  title="Изменить цвет"
                  aria-expanded={palette === key.id}
                  onClick={() => setPalette(palette === key.id ? undefined : key.id)}
                >
                  ✦
                </button>
                <div className="pl-key-name">
                  <input
                    aria-label="Название ключа"
                    required
                    pattern=".*\S.*"
                    maxLength={48}
                    value={key.name}
                    onChange={(e) => patch({ name: e.target.value })}
                  />
                  <input
                    type="password"
                    autoComplete="new-password"
                    aria-label={`Ключ доступа · ${name}`}
                    placeholder={stored ? "••••••••" : "Ключ доступа"}
                    pattern=".*\S.*"
                    required={!stored}
                    maxLength={512}
                    value={key.accessCode ?? ""}
                    onChange={(e) => patch({ accessCode: e.target.value })}
                  />
                </div>
                <Balance value={left} />
                <input
                  type="checkbox"
                  role="switch"
                  disabled={!enabled}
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
              {row && row.status !== "ok" && (
                <small className="pl-key-warning">
                  {left != null ? "Не удалось обновить баланс. Показан последний остаток." : statusText[row.status]}
                </small>
              )}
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
    </>
  );
}
