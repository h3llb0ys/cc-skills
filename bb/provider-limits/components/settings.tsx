import { SortableList } from "./sortable-list";
import { useState } from "react";
import { experimental_useProviders, experimental_ProviderIcon as ProviderIcon } from "@get-bb/plugin-sdk/app";
import { intervalFor } from "../refresh";
import type { Draft, Snapshot } from "../model";
import { useLimits } from "../hooks/use-limits";
import { StarimgKeys, type KeyEditor } from "./starimg-keys";
import { ProviderRow, type Controls } from "./provider-controls";
import { Switch, timestamp } from "./shared";

function timing(snapshot: Snapshot, id: string) {
  const rows = snapshot.rows.filter((r) => (r.account ? id === "starimg" : r.id === id));
  const last = rows.map((r) => r.observedAt ?? snapshot.updatedAt).filter((t): t is number => t != null);
  const next = snapshot.nextAt?.[id];
  return [
    last.length && "Обновлено: " + timestamp(Math.min(...last)),
    next && "Следующий запрос ≈ " + timestamp(next),
  ]
    .filter(Boolean)
    .join("\n");
}

export function Settings() {
  const { options, snapshot, error, save, loaded, refresh } = useLimits();
  const { providers } = experimental_useProviders();
  const [editor, setEditor] = useState<KeyEditor>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [size, setSize] = useState<number>();
  const ids = new Set([
    ...snapshot.rows.filter((r) => !r.account).map((r) => r.id),
    ...(options.providers["acp-grok"] ? ["acp-grok"] : []),
    ...providers.filter((p) => p.available).map((p) => p.id),
  ]);
  async function edit(patch: Partial<Draft>) {
    if (!loaded || busy) return false;
    setBusy(true);
    setMessage("Сохранение…");
    try {
      await save({ ...options, ...patch });
      setMessage("Сохранено");
      return true;
    } catch {
      setMessage("Не удалось сохранить. Проверьте значения и актуальность настроек.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  function controls(id: string): Controls {
    const current = options.providers[id] ?? { enabled: true, windows: null };
    return {
      current,
      seconds: intervalFor(options, id),
      timing: timing(snapshot, id),
      update: (patch) => edit({ providers: { ...options.providers, [id]: { ...current, ...patch } } }),
      refresh: async () => {
        setMessage("");
        try {
          const result = await refresh(id);
          const rows = result.rows.filter((r) => (r.account ? id === "starimg" : r.id === id));
          setMessage(
            rows.length && rows.every((r) => r.status === "ok") ? "Обновлено" : "Не все лимиты доступны",
          );
        } catch {
          setMessage("Не удалось обновить лимиты");
        }
      },
    };
  }
  function applySize() {
    if (size != null && size !== options.iconSize) void edit({ iconSize: size });
    setSize(undefined);
  }
  return (
    <div className="pl-settings" data-bb-plugin="provider-limits">
      <fieldset className="pl-settings-fields" disabled={!loaded || busy}>
        <details className="pl-card pl-general" inert={!!editor && !!options.starimgKeys}>
          <summary>
            Общие настройки<span className="pl-muted">{size ?? options.iconSize} px</span>
          </summary>
          <div className="pl-controls">
            <label>
              Размер иконок с кольцами, px
              <input
                type="range"
                min="28"
                max="44"
                value={size ?? options.iconSize}
                onChange={(e) => setSize(e.target.valueAsNumber)}
                onPointerUp={applySize}
                onKeyUp={applySize}
                onBlur={applySize}
              />
              <output>{size ?? options.iconSize}</output>
            </label>
            <label>
              Только провайдеры с доступными лимитами
              <Switch
                checked={options.onlyAuthenticated}
                change={(onlyAuthenticated) => edit({ onlyAuthenticated })}
              />
            </label>
            <label>
              История за 24 часа
              <Switch checked={options.historyEnabled} change={historyEnabled => edit({historyEnabled})} />
            </label>
            <small>Графики в подсказках колец. При отключении история удаляется.</small>
          </div>
        </details>
        <h3 className="pl-caption">Основные провайдеры</h3>
        <section className="pl-card pl-main" inert={!!editor && !!options.starimgKeys}>
          <SortableList
            items={[...ids].map((id) => {
              const provider = providers.find((p) => p.id === id);
              return { id, provider, name: provider?.displayName ?? id };
            })}
            order={options.providerOrder}
            disabled={!!editor}
            save={(providerOrder) => edit({ providerOrder })}
          >
            {({ id, name, provider }) => (
              <ProviderRow
                name={name}
                icon={<ProviderIcon providerKind="agent" provider={provider ?? { id }} className="pl-logo" />}
                row={snapshot.rows.find((r) => !r.account && r.id === id)}
                controls={controls(id)}
              />
            )}
          </SortableList>
          {!ids.size && <p className="pl-muted">{loaded ? "Нет доступных провайдеров" : "Загрузка…"}</p>}
        </section>
        {options.starimgKeys ? (
          <StarimgKeys
            edit={editor}
            setEdit={setEditor}
            keys={options.starimgKeys}
            order={options.starimgOrder}
            reorder={(starimgOrder) => edit({ starimgOrder })}
            revision={options.keyRevision}
            rows={snapshot.rows}
            controls={controls("starimg")}
            change={(keyEdits) => edit({ keyEdits })}
          />
        ) : (
          loaded && <p role="alert">Не удалось загрузить ключи Starimg.</p>
        )}
      </fieldset>
      <small role="status">{message}</small>
      {(error || snapshot.error) && <p role="alert">{error || snapshot.error}</p>}
    </div>
  );
}
