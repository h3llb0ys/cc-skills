import { useEffect, useId, useState } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import { experimental_useProviders, experimental_useRpcQuery, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { ModeLibrary } from "./route-editor";
import { rpcContract } from "../contract";
import {
  catalog,
  otherModes,
  jsonData,
  gateLabels,
  profileSchema,
  refreshLabels,
  stopLabels,
  type Profile,
  type SettingsData,
  settingsSchema,
  type Refresh,
  type Role,
} from "../pipeline";

const roles = { coordinator: "Координатор", author: "Автор", reviewer: "Ревьюер" };
const stopHelp: Record<Profile["stop"], string> = {
  research: "Автор изучит задачу и аналоги, затем остановится до написания спецификации.",
  spec: "Автор подготовит спецификацию по /brainstorming и разберёт замечания. После «Продолжить» начнётся работа над планом.",
  plan: "После ревью спецификации автор составит по ней план в формате /writing-plans. Запуск остановится после ревью плана.",
  local:
    "После согласования плана автор реализует задачу и проведёт проверки. Цикл завершится приёмкой без публикации.",
};
type Gate = keyof typeof gateLabels;
const gateHelp: Record<Gate, string> = {
  rules:
    "При подготовке окружения, работе с документами и ревью через очередь проверяется, указал ли агент прочитанные файлы правил. На обычном шаге галочка добавляет только просьбу перечитать правила. Для спецификации и плана скилы /brainstorming и /writing-plans обязательны при любой настройке.",
  proof:
    "Для окружения, документов и ревью через очередь проверяется наличие доказательств. Обычные шаги принимают краткий итог. При приёмке координатор сам сверяет результат для каждого критерия.",
  rounds:
    "Как поступить, если автор просит пропустить оставшиеся раунды ревью спецификации или плана? Число раундов задаётся выше. Первый раунд обязателен.",
};

function Help({ label, text }: { label: string; text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip.Root open={open} onOpenChange={setOpen}>
      <Tooltip.Trigger
        type="button"
        className="pc-help"
        aria-label={"Подробнее · " + label}
        onClick={(event) => {
          // Radix normally dismisses on click. Also allow opening on a touch screen.
          event.preventDefault();
          setOpen(true);
        }}
      >
        ?
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="pc-help-tip" sideOffset={6} collisionPadding={12}>
          {text}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

export function Model({ title, role, update }: { title: string; role: Role; update: (next: Role) => void }) {
  const { providers } = experimental_useProviders();
  const sdk = useSdk();
  const [models, setModels] = useState<Awaited<ReturnType<typeof sdk.providers.models>>["models"]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setError("");
    setModels([]);
    if (role.providerId)
      void sdk.providers
        .models({ providerId: role.providerId })
        .then((data) => {
          if (current) {
            setModels(data.models);
            setError(data.modelLoadError?.detail ?? "");
          }
        })
        .catch((e) => {
          if (current) setError(String(e));
        });
    return () => {
      current = false;
    };
  }, [role.providerId, sdk]);
  const efforts = models.find((m) => m.id === role.model)?.supportedReasoningEfforts ?? [];
  function select(
    field: keyof Role,
    label: string,
    fallback: string,
    items: readonly { id: string; displayName: string }[],
    disabled = false,
  ) {
    const current = role[field];
    // Switching provider resets model and effort. Switching model resets only effort.
    function choose(value?: string) {
      if (field === "providerId") update({ providerId: value });
      else if (field === "model") update({ providerId: role.providerId, model: value });
      else update({ ...role, reasoningLevel: value });
    }
    return (
      <select
        aria-label={title + " · " + label}
        value={current ?? ""}
        disabled={disabled}
        onChange={(e) => choose(e.target.value || undefined)}
      >
        <option value="">{fallback}</option>
        {current && !items.some((item) => item.id === current) && (
          <option value={current}>{current} · недоступно</option>
        )}
        {items.map(({ id, displayName }) => (
          <option key={id} value={id}>
            {displayName}
          </option>
        ))}
      </select>
    );
  }
  const options = efforts.map((o) => ({ id: o.reasoningEffort, displayName: o.label ?? o.reasoningEffort }));
  return (
    <section>
      <strong>{title}</strong>
      <div className="pc-flex">
        {select("providerId", "провайдер", "Из BB", providers)}
        {select("model", "модель", "Модель BB", models, !role.providerId)}
        {select("reasoningLevel", "усилие", "Усилие BB", options, !options.length)}
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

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

const tabs = ["Режимы", "Роли и модели", "Companion", "Проверки"] as const;
type Tab = (typeof tabs)[number];

function sections(p: SettingsData) {
  return {
    Режимы: [
      p.mode,
      p.defaultId,
      p.stop,
      p.presets ?? [],
      p.overrides?.cycle,
      p.overrides?.task,
      p.overrides?.pyramid,
    ],
    "Роли и модели": [p.coordinator, p.author, p.reviewer],
    Companion: [p.companion, [...p.refresh].sort()],
    Проверки: [p.rounds, p.gates],
  };
}

function changedTabs(base: SettingsData, next: SettingsData) {
  if (base === next) return [];
  const before = sections(base);
  const after = sections(next);
  return tabs.filter((t) => JSON.stringify(before[t]) !== JSON.stringify(after[t]));
}

function SettingsTabs({
  id,
  tab,
  setTab,
  dirty,
}: {
  id: string;
  tab: Tab;
  setTab: (next: Tab) => void;
  dirty: Tab[];
}) {
  return (
    <div role="tablist" aria-label="Настройки Task Pipeline" className="tp-tabs">
      {tabs.map((t, i) => (
        <button
          type="button"
          key={t}
          role="tab"
          id={id + "tab" + i}
          aria-selected={t === tab}
          aria-controls={id + "panel"}
          tabIndex={t === tab ? 0 : -1}
          onClick={() => setTab(t)}
          onKeyDown={(e) => {
            const next: Record<string, number> = {
              ArrowLeft: i - 1,
              ArrowRight: i + 1,
              Home: 0,
              End: tabs.length - 1,
            };
            if (!Object.hasOwn(next, e.key)) return;
            e.preventDefault();
            const index = (next[e.key] + tabs.length) % tabs.length;
            setTab(tabs[index]);
            document.getElementById(id + "tab" + index)?.focus();
          }}
        >
          {t}
          {dirty.includes(t) && (
            <span className="tp-dirty" aria-label="Есть изменения" title="Есть изменения" />
          )}
        </button>
      ))}
    </div>
  );
}

export function Settings() {
  const id = useId();
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "profile", input: null });
  const rpc = useRpc<typeof rpcContract>();
  const [draft, setDraft] = useState<SettingsData>();
  const [defaults, setDefaults] = useState<SettingsData>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<Tab>("Режимы");
  const [editor, setEditor] = useState("");
  const p = defaults ?? draft ?? data;
  const conflict = p && data && p.version !== data.version;
  if (!p) return <p>{error ? String(error) : "Загрузка настроек…"}</p>;
  const dirty = data ? changedTabs(data, p) : [];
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
    setDraft(!conflict && data && !changedTabs(data, next).length ? undefined : next);
  }
  return (
    <form
      className="pc pc-stack pc-settings"
      onSubmit={async (e) => {
        e.preventDefault();
        if (conflict || busy || !dirty.length) return;
        setBusy(true);
        try {
          const missing = catalog(p).find(
            (m) =>
              !m.name.trim() ||
              m.stages.some((s) => !("include" in s) && (!s.prompt.trim() || !s.title.trim())),
          );
          if (missing) {
            setTab("Режимы");
            setEditor(missing.id);
            throw Error(
              "Заполните название режима, названия этапов и промпты. Проверьте «" +
                (missing.name || "Новый режим") +
                "».",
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
      <Tooltip.Provider delayDuration={250}>
        <fieldset disabled={busy} className="pc-stack tp-content">
          {!editing && <SettingsTabs id={id} tab={tab} setTab={setTab} dirty={dirty} />}
          <div
            className="pc-stack"
            role={editing ? undefined : "tabpanel"}
            id={id + "panel"}
            aria-labelledby={editing ? undefined : id + "tab" + tabs.indexOf(tab)}
          >
            {tab === "Режимы" && (
              <>
                {!editing && (
                  <>
                    <div className="pc-flex pc-fields">
                      <label>
                        Режим по умолчанию
                        <Mode
                          value={p.defaultId ?? p.mode}
                          presets={otherModes(p)}
                          change={(v) =>
                            edit(
                              v === "task" || v === "cycle"
                                ? { mode: v, defaultId: undefined }
                                : { defaultId: v },
                            )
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
                    {(preset?.base ?? p.mode) === "task" && (
                      <span className="pc-sub">{stopHelp[p.stop]}</span>
                    )}
                  </>
                )}
                <ModeLibrary cfg={p} edit={edit} id={editor} select={setEditor} />
              </>
            )}
            {tab === "Роли и модели" && (
              <>
                <div className="tp-roles">
                  <div className="tp-columns pc-sub">
                    <span>Роль</span>
                    <span>Провайдер</span>
                    <span>Модель</span>
                    <span>Усилие</span>
                  </div>
                  {(Object.keys(roles) as (keyof typeof roles)[]).map((k) => (
                    <Model key={k} title={roles[k]} role={p[k]} update={(v) => edit({ [k]: v })} />
                  ))}
                </div>
                <div className="pc-sub">
                  При запуске можно изменить модель и усилие. Провайдер существующего треда закреплён.
                </div>
              </>
            )}
            {tab === "Companion" && (
              <>
                <div>
                  <div className="pc-gate-name">
                    <label htmlFor={id + "root"}>Корень Companion на машине автора</label>
                    <Help
                      label="Корень Companion"
                      text="Каталог с правилами и папкой Work. Если путь пуст, действуют инструкции рабочего окружения."
                    />
                  </div>
                  <input
                    id={id + "root"}
                    placeholder="Абсолютный путь, если используется Companion"
                    value={p.companion}
                    onChange={(e) => edit({ companion: e.target.value })}
                  />

                  <p className="pc-sub">
                    При указанном пути автор сохранит регистрацию задачи локальным коммитом в main Companion.
                  </p>
                </div>
                <strong>Когда перечитывать правила</strong>
                <div className="pc-checks">
                  {(Object.keys(refreshLabels) as Refresh[]).map((k) => (
                    <label key={k}>
                      <input
                        type="checkbox"
                        checked={p.refresh.includes(k)}
                        onChange={(e) =>
                          edit({
                            refresh: e.target.checked ? [...p.refresh, k] : p.refresh.filter((x) => x !== k),
                          })
                        }
                      />
                      {refreshLabels[k]}
                    </label>
                  ))}
                </div>
              </>
            )}
            {tab === "Проверки" && (
              <>
                <label className="pc-flex">
                  <span>Раундов на каждый документ · Task Pipeline</span>
                  <select value={p.rounds} onChange={(e) => edit({ rounds: +e.target.value })}>
                    {[1, 2, 3].map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>

                <div className="pc-gate-name">
                  <strong>Контроль переходов</strong>
                  <Help
                    label="Контроль переходов"
                    text="Блокировать — вернуть отчёт на исправление. Предупредить — принять отчёт и записать предупреждение в историю. Отключить — пропустить только эту проверку отчёта."
                  />
                </div>
                {(Object.keys(gateLabels) as Gate[]).map((k) => (
                  <div className="pc-flex" key={k}>
                    <div className="pc-gate-name">
                      <label htmlFor={id + k}>{gateLabels[k]}</label>
                      <Help label={gateLabels[k]} text={gateHelp[k]} />
                    </div>
                    <select
                      id={id + k}
                      value={p.gates[k]}
                      onChange={(e) => edit({ gates: { ...p.gates, [k]: e.target.value } })}
                    >
                      <option value="block">Блокировать</option>
                      <option value="warn">Предупредить</option>
                      <option value="off">Отключить</option>
                    </select>
                  </div>
                ))}

                <p className="pc-sub">
                  Согласование плана, проверка версии и разрешения остаются обязательными.
                </p>
              </>
            )}
          </div>
        </fieldset>
      </Tooltip.Provider>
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
                      ...profileSchema.parse({}),
                      presets: p.presets,
                      overrides: p.overrides,
                      version: p.version,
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
        <span className="tp-end pc-sub">{dirty.length > 0 && "Есть изменения"}</span>
        {dirty.length > 0 && !conflict && !defaults && (
          <button type="button" disabled={busy} onClick={discard}>
            Отменить всё
          </button>
        )}
        <button disabled={busy || conflict || !dirty.length} className="pc-primary">
          Сохранить
        </button>
      </div>
    </form>
  );
}
