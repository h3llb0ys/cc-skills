import { StarimgKeys } from "./starimg-keys";
import { useState } from "react";
import { ProviderRow, type Controls } from "./provider-controls";
import { intervalFor } from "../refresh";
import {
  experimental_useProviders,
  experimental_ProviderIcon as ProviderIcon,
} from "@get-bb/plugin-sdk/app";
import type { Draft } from "../model";
import { useLimits } from "../hooks/use-limits";

export function Settings() {
  const { options, snapshot, error, save, loaded } = useLimits();
  const { providers } = experimental_useProviders();
  const [edits, setEdits] = useState<Draft>();
  const draft: Draft = edits ?? options;
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const conflict = edits && edits.keyRevision !== options.keyRevision && !busy;
  function edit(patch: Partial<Draft>) {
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
  function controls(id: string): Controls {
    const current = draft.providers[id] ?? { enabled: true, windows: null };
    return {
      current,
      seconds: intervalFor(draft, id),
      update: patch => edit({ providers: { ...draft.providers, [id]: { ...current, ...patch } } }),
    };
  }
  return (
    <form
      className="pl-settings"
      data-bb-plugin="provider-limits"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!loaded || busy || conflict) return;
        setBusy(true);
        try {
          await save(draft);
          setEdits(undefined);
          setMessage("Сохранено");
        } catch {
          setMessage("Не удалось сохранить настройки. Проверьте значения и соединение.");
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset className="pl-settings-fields" disabled={!loaded || busy}>
        <h3 className="pl-caption">Основные провайдеры</h3>
        <section className="pl-card pl-main">
          {ids.map((id) => {
            const provider = providers.find((p) => p.id === id);
            return (
              <ProviderRow
                key={id}
                name={provider?.displayName ?? id}
                icon={
                  <ProviderIcon providerKind="agent" provider={provider ?? { id }} className="pl-logo" />
                }
                row={snapshot.rows.find((r) => !r.account && r.id === id)}
                controls={controls(id)}
              />
            );
          })}
          {!ids.length && <p className="pl-muted">{loaded ? "Нет доступных провайдеров" : "Загрузка…"}</p>}
        </section>
        {options.starimgKeys ? (
          <StarimgKeys
            keys={draft.keyEdits ?? options.starimgKeys}
            existing={options.starimgKeys}
            rows={snapshot.rows}
            controls={controls("starimg")}
            change={keyEdits => edit({keyEdits})}
          />
        ) : (
          loaded && <p role="alert">Не удалось загрузить ключи Starimg.</p>
        )}
        {conflict && (
          <div role="alert">
            Настройки изменились в другом окне. Ваши правки не сохранены.{" "}
            <button type="button" onClick={() => setEdits(undefined)}>
              Отменить правки и загрузить настройки
            </button>
          </div>
        )}
        <details className="pl-card pl-general">
          <summary>
            Общие настройки
            <span className="pl-muted">{draft.iconSize} px</span>
          </summary>
          <div className="pl-controls">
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
            <label>
              Только провайдеры с доступными лимитами
              <input
                type="checkbox"
                role="switch"
                checked={draft.onlyAuthenticated}
                onChange={(e) => edit({ onlyAuthenticated: e.target.checked })}
              />
            </label>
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
