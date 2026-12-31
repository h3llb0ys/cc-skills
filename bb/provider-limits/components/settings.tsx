import { StarimgKeys } from "./starimg-keys";
import { useState } from "react";
import { experimental_useProviders } from "@get-bb/plugin-sdk/app";
import { optionsSchema, statusText, type Options, type KeyEdit } from "../model";
import { useLimits } from "../hooks/use-limits";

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
      ...snapshot.rows.filter(r => !r.account).map(r => r.id),
      ...(draft.providers["acp-grok"] ? ["acp-grok"] : []),
      ...providers.filter((p) => p.available).map((p) => p.id),
    ]),
  ];
  return (
    <form
      className="pl-settings"
      data-bb-plugin="provider-limits"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!loaded || busy || conflict) return;
        setBusy(true);
        try {
          const minutes = Number(refreshInput);
          const next =
            refreshInput.trim() === "" || !Number.isFinite(minutes)
              ? { ...draft, refreshSeconds: Number.NaN }
              : { ...draft, refreshSeconds: Math.round(minutes * 60) };
          await save(optionsSchema.parse(next), changes);
          setChanges(undefined);
          setEdits(undefined);
          setRefreshDraft(undefined);
          setMessage("Сохранено");
        } catch {
          setMessage(
            "Не удалось сохранить настройки. Проверьте значения и соединение.",
          );
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset className="pl-settings-fields" disabled={!loaded || busy}>
        <p>
          Иконки находятся над настройками в левой панели. Если их нет: Settings
          → Appearance → Navigation → Provider Limits.
        </p>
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
        <label>
          <input
            type="checkbox"
            checked={draft.onlyAuthenticated}
            onChange={(e) => edit({ onlyAuthenticated: e.target.checked })}
          />{" "}
          Только провайдеры с подтверждённым входом и доступными лимитами
        </label>
        <p className="pl-muted">
          У Claude внешнее кольцо — недельный лимит, внутреннее — текущая
          сессия, если выбраны оба периода. У остальных провайдеров порядок
          соответствует ответу BB. Кольца показывают остаток от 100% до 0%.
          Данные относятся к машине сервера BB.
        </p>
        {ids.map((id) => {
          const row = snapshot.rows.find((r) => r.id === id);
          const current = draft.providers[id] ?? {
            enabled: true,
            windows: null,
          };
          const update = (value: typeof current) =>
            edit({ providers: { ...draft.providers, [id]: value } });
          return (
            <fieldset key={id}>
              <legend>
                {providers.find((p) => p.id === id)?.displayName ?? id}
              </legend>
              <label>
                <input
                  type="checkbox"
                  checked={current.enabled}
                  onChange={(e) =>
                    update({ ...current, enabled: e.target.checked })
                  }
                />{" "}
                Показывать провайдера
              </label>
              <p className="pl-muted">
                {row
                  ? statusText[row.status]
                  : "Лимиты для этого провайдера недоступны"}
              </p>
              <label>
                <input
                  type="checkbox"
                  checked={current.windows === null}
                  onChange={(e) =>
                    update({
                      ...current,
                      windows: e.target.checked
                        ? null
                        : (row?.windows.map((w) => w.label) ?? []),
                    })
                  }
                />{" "}
                Все периоды автоматически
              </label>
              {row?.windows.map((w) => (
                <label key={w.label}>
                  <input
                    type="checkbox"
                    checked={
                      current.windows === null ||
                      current.windows.includes(w.label)
                    }
                    onChange={(e) => {
                      const labels =
                        current.windows ?? row.windows.map((w) => w.label);
                      update({
                        ...current,
                        windows: e.target.checked
                          ? [...labels, w.label]
                          : labels.filter((l) => l !== w.label),
                      });
                    }}
                  />
                  {w.label}
                </label>
              ))}
            </fieldset>
          );
        })}
        {options.starimgKeys ? <StarimgKeys keys={changes?.keyEdits ?? options.starimgKeys} existing={options.starimgKeys}
          rows={snapshot.rows} enabled={draft.providers.starimg?.enabled !== false}
          toggle={enabled => edit({ providers: { ...draft.providers, starimg: { enabled, windows: null } } })}
          change={keyEdits => {
            setChanges({ keyEdits, keyRevision: changes?.keyRevision ?? options.keyRevision });
            setMessage("");
          }} /> : loaded && <p role="alert">Не удалось загрузить ключи Starimg.</p>}
        {conflict && <div role="alert">
          Список ключей изменился в другом окне. Ваши правки ключей не сохранены.{" "}
          <button type="button" onClick={() => setChanges(undefined)}>Загрузить актуальный список</button>
        </div>}
        <button type="submit" disabled={busy || conflict}>
          {busy ? "Сохранение…" : "Сохранить"}
        </button>
      </fieldset>
      <span role="status">{!loaded ? "Загрузка настроек…" : message}</span>
      {(error || snapshot.error) && (
        <p role="alert">{error || snapshot.error}</p>
      )}
    </form>
  );
}
