import { useState } from "react";
import { experimental_useRpcQuery, useRpc } from "@get-bb/plugin-sdk/app";
import { ModeLibrary, missingField } from "./route-editor";
import { rpcContract } from "../contract";
import {
  catalog,
  otherModes,
  jsonData,
  stopLabels,
  type Profile,
  type SettingsData,
  settingsSchema,
} from "../pipeline";

const stopHelp: Record<Profile["stop"], string> = {
  research: "Автор изучит задачу и аналоги, затем остановится до написания спецификации.",
  spec: "Автор подготовит спецификацию по /brainstorming и разберёт замечания. После «Продолжить» начнётся работа над планом.",
  plan: "После ревью спецификации автор составит по ней план в формате /writing-plans. Запуск остановится после ревью плана.",
  local:
    "После согласования плана автор реализует задачу и проведёт проверки. Цикл завершится приёмкой без публикации.",
};
export function Mode({
  value,
  change,
  presets,
}: {
  value: string;
  change: (v: string) => void;
  presets?: SettingsData["presets"];
}) {
  return (
    <select value={value} onChange={(e) => change(e.target.value)}>
      <option value="cycle">MR Cycle · только код</option>
      <option value="task">Task Pipeline · вся задача</option>
      {presets?.map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ))}
    </select>
  );
}
export function Stop({ value, change }: { value: Profile["stop"]; change: (v: Profile["stop"]) => void }) {
  return (
    <select value={value} onChange={(e) => change(e.target.value as Profile["stop"])}>
      {Object.entries(stopLabels).map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

function values(p: SettingsData) {
  return JSON.stringify([p.mode, p.defaultId, p.stop, p.presets ?? [], p.overrides ?? {}]);
}

export function Settings() {
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "profile", input: null });
  const rpc = useRpc<typeof rpcContract>();
  const [draft, setDraft] = useState<SettingsData>();
  const [defaults, setDefaults] = useState<SettingsData>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState("");
  const p = defaults ?? draft ?? data;
  const conflict = p && data && p.version !== data.version;
  if (!p) return <p>{error ? String(error) : "Загрузка настроек…"}</p>;
  const dirty = data && values(data) !== values(p);
  const editing = editor && catalog(p).some((m) => m.id === editor);
  function discard() {
    setDraft(undefined);
    setDefaults(undefined);
    setEditor("");
    setNotice("");
  }
  const preset = catalog(p).find((x) => x.id === p.defaultId);
  function edit(changes: Partial<SettingsData>) {
    setDefaults(undefined);
    setNotice("");
    const next = { ...p!, ...changes };
    setDraft(!conflict && data && values(data) === values(next) ? undefined : next);
  }
  return (
    <form
      className="pc pc-stack pc-settings"
      onSubmit={async (e) => {
        e.preventDefault();
        if (conflict || busy || !dirty) return;
        setBusy(true);
        try {
          for (const mode of catalog(p)) {
            const index = mode.stages.findIndex((s) => missingField(s));
            if (mode.name.trim() && index < 0) continue;
            setEditor(mode.id);
            throw Error(
              !mode.name.trim()
                ? "Заполните название режима."
                : "«" +
                    mode.name +
                    "», шаг " +
                    (index + 1) +
                    " · заполните " +
                    missingField(mode.stages[index]) +
                    ".",
            );
          }
          await rpc.call("save_profile", jsonData(settingsSchema.parse(p)));
          setDraft(undefined);
          setDefaults(undefined);
          setNotice("Настройки сохранены для новых запусков.");
        } catch (e) {
          setNotice(String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset disabled={busy} className="pc-stack tp-content">
        {!editing && (
          <>
            <div className="pc-flex pc-fields">
              <label>
                Режим по умолчанию
                <Mode
                  value={p.defaultId ?? p.mode}
                  presets={otherModes(p)}
                  change={(v) =>
                    edit(v === "task" || v === "cycle" ? { mode: v, defaultId: undefined } : { defaultId: v })
                  }
                />
              </label>
              {(preset?.base ?? p.mode) === "task" && (
                <label>
                  Точка остановки
                  <Stop value={p.stop} change={(stop) => edit({ stop })} />
                </label>
              )}
            </div>
            {(preset?.base ?? p.mode) === "task" && <span className="pc-sub">{stopHelp[p.stop]}</span>}
          </>
        )}
        <ModeLibrary cfg={p} edit={edit} id={editor} select={setEditor} />
      </fieldset>
      {conflict && (
        <div role="alert">
          Настройки изменились в другом окне. Скопируйте нужные правки перед загрузкой.
          <button type="button" disabled={busy} onClick={discard}>
            Отменить свои правки и загрузить актуальные настройки
          </button>
        </div>
      )}
      {notice && (
        <div role="status" className="pc-sub">
          {notice}
        </div>
      )}
      <div className="pc-flex tp-footer">
        {!editing && (
          <button
            type="button"
            className="pc-outline"
            disabled={busy}
            onClick={() => {
              setDefaults(
                defaults
                  ? undefined
                  : {
                      ...p,
                      mode: "cycle",
                      defaultId: undefined,
                      stop: "local",
                    },
              );
              setNotice(
                defaults
                  ? ""
                  : "Выбраны значения по умолчанию. Созданные режимы сохранятся. Для применения нажмите «Сохранить».",
              );
            }}
          >
            {defaults ? "Отменить сброс" : "Сбросить настройки"}
          </button>
        )}
        <span className="tp-end pc-sub">{dirty && "Есть изменения"}</span>
        {dirty && !conflict && !defaults && (
          <button type="button" disabled={busy} onClick={discard}>
            Отменить всё
          </button>
        )}
        <button disabled={busy || conflict || !dirty} className="pc-primary">
          Сохранить
        </button>
      </div>
    </form>
  );
}
