import { StarimgKeys } from "./starimg-keys";
import { useState } from "react";
import { experimental_useProviders } from "@get-bb/plugin-sdk/app";
import { visibleRows, optionsSchema, statusText, type Options, type KeyEdit } from "../model";
import { useLimits } from "../hooks/use-limits";

type CheckProps = { label: string; checked: boolean; change: (checked: boolean) => void };

function Check({ label, checked, change }: CheckProps) {
  return (
    <label>
      <input type="checkbox" checked={checked} onChange={(e) => change(e.target.checked)} />
      {label}
    </label>
  );
}

export function Settings() {
  const { options, snapshot, error, save, loaded } = useLimits();
  const { providers } = experimental_useProviders();
  const [changes, setChanges] = useState<{ keyEdits: KeyEdit[]; keyRevision?: string }>();
  const [edits, setEdits] = useState<Options>();
  const [refreshDraft, setRefreshDraft] = useState<string>();
  const draft = edits ?? options;
  const refreshInput = refreshDraft ?? String(draft.refreshSeconds / 60);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const conflict = changes && changes.keyRevision !== options.keyRevision && !busy;
  function edit(patch: Partial<Options>) {
    setEdits({ ...draft, ...patch });
    setMessage("");
  }
  const ids = [
    ...new Set([
      ...snapshot.rows.filter((r) => !r.account).map((r) => r.id),
      ...(draft.providers["acp-grok"] ? ["acp-grok"] : []),
      ...providers.filter((p) => p.available).map((p) => p.id),
    ]),
  ];
  const name = (id: string) => providers.find((p) => p.id === id)?.displayName ?? id;
  const names = visibleRows(snapshot.rows, draft)
    .filter((row) => !row.account)
    .map((row) => name(row.id));
  return (
    <form
      className="pl-settings"
      data-bb-plugin="provider-limits"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!loaded || busy || conflict) return;
        setBusy(true);
        try {
          const refreshSeconds = Math.round(Number(refreshInput) * 60);
          await save(optionsSchema.parse({ ...draft, refreshSeconds }), changes);
          setChanges(undefined);
          setEdits(undefined);
          setRefreshDraft(undefined);
          setMessage("Сохранено");
        } catch {
          setMessage("Не удалось сохранить настройки. Проверьте значения и соединение.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset className="pl-settings-fields" disabled={!loaded || busy}>
        <details className="pl-card pl-main">
          <summary>
            <span>
              Основные провайдеры<small>{names.join(" · ") || "Нет активных провайдеров"}</small>
            </span>
            <span className="pl-muted">{names.length}</span>
          </summary>
          {ids.map((id) => {
            const row = snapshot.rows.find((r) => r.id === id);
            const current = draft.providers[id] ?? { enabled: true, windows: null };
            const labels = row?.windows.map((w) => w.label) ?? [];
            const selected = current.windows ?? labels;
            const update = (patch: Partial<typeof current>) =>
              edit({ providers: { ...draft.providers, [id]: { ...current, ...patch } } });
            return (
              <fieldset key={id}>
                <legend>{name(id)}</legend>
                <Check label="Показывать провайдера" checked={current.enabled}
                  change={(enabled) => update({ enabled })} />
                <p className="pl-muted">
                  {row ? statusText[row.status] : "Лимиты для этого провайдера недоступны"}
                </p>
                <Check label="Все периоды автоматически" checked={current.windows === null}
                  change={(auto) => update({ windows: auto ? null : labels })} />
                {labels.map((label) => (
                  <Check key={label} label={label} checked={selected.includes(label)}
                    change={(on) => update({
                      windows: on ? [...selected, label] : selected.filter((item) => item !== label),
                    })} />
                ))}
              </fieldset>
            );
          })}
        </details>
        {options.starimgKeys ? (
          <StarimgKeys
            keys={changes?.keyEdits ?? options.starimgKeys}
            existing={options.starimgKeys}
            rows={snapshot.rows}
            enabled={draft.providers.starimg?.enabled !== false}
            toggle={(enabled) =>
              edit({ providers: { ...draft.providers, starimg: { enabled, windows: null } } })
            }
            change={(keyEdits) => {
              setChanges({ keyEdits, keyRevision: changes?.keyRevision ?? options.keyRevision });
              setMessage("");
            }}
          />
        ) : (
          loaded && <p role="alert">Не удалось загрузить ключи Starimg.</p>
        )}
        {conflict && (
          <div role="alert">
            Список ключей изменился в другом окне. Ваши правки ключей не сохранены.{" "}
            <button type="button" onClick={() => setChanges(undefined)}>
              Загрузить актуальный список
            </button>
          </div>
        )}
        <details className="pl-card pl-general">
          <summary>
            Общие настройки
            <span className="pl-muted">
              {draft.refreshSeconds / 60} мин · {draft.iconSize} px
            </span>
          </summary>
          <div className="pl-controls">
            <label>
              Общий интервал обновления, минут{" "}
              <input
                type="number"
                min="0.5"
                step="any"
                max="1440"
                required
                value={refreshInput}
                onChange={(e) => {
                  setRefreshDraft(e.target.value);
                  setMessage("");
                }}
              />
            </label>
            <label>
              Размер иконок с кольцами, px
              <input
                type="range"
                min="28"
                max="44"
                step="1"
                value={draft.iconSize}
                onChange={(e) => edit({ iconSize: Number(e.target.value) })}
              />
              <output>{draft.iconSize}</output>
            </label>
            <Check label="Только провайдеры с доступными лимитами" checked={draft.onlyAuthenticated}
              change={(onlyAuthenticated) => edit({ onlyAuthenticated })} />
          </div>
        </details>
        <button className="pl-save" type="submit" disabled={busy || conflict}>
          {busy ? "Сохранение…" : "Сохранить"}
        </button>
      </fieldset>
      <span role="status">{!loaded ? "Загрузка настроек…" : message}</span>
      {(error || snapshot.error) && <p role="alert">{error || snapshot.error}</p>}
    </form>
  );
}
