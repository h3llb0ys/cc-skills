import { useEffect, useId, useState } from "react";
import * as Tooltip from "@radix-ui/react-tooltip";
import {
  experimental_Icon as Icon,
  experimental_useProviders,
  experimental_useRpcQuery,
  useRpc,
  useSdk,
} from "@get-bb/plugin-sdk/app";
import { ModeLibrary } from "./route-editor";
import { rpcContract } from "../contract";
import {
  catalog,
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
type Gate = keyof Profile["gates"];
const gateHelp: Record<Gate, string> = {
  rules:
    "На отмеченных выше этапах агент должен перечислить в отчёте файлы правил, которые перечитал. Проверка срабатывает, если список отсутствует. Для спецификации и плана скилы /brainstorming и /writing-plans обязательны при любой настройке.",
  proof:
    "Агент должен указать, что проверил и с каким результатом. При верификации и приёмке задачи нужен отдельный результат для каждого критерия. Плагин проверяет наличие этих сведений.",
  rounds:
    "Как поступить, если автор просит пропустить оставшиеся раунды ревью спецификации или плана? Число раундов задаётся выше. Первый раунд обязателен.",
  review:
    "Как поступить, если автор просит пропустить повторное ревью кода? Обычно проходят два раунда. Если после второго были правки, нужен третий раунд.",
};

function GateHelp({ gate }: { gate: Gate }) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip.Root open={open} onOpenChange={setOpen}>
      <Tooltip.Trigger
        type="button"
        className="pc-help"
        aria-label={"Подробнее · " + gateLabels[gate]}
        onClick={(event) => {
          // Radix normally dismisses on click. Also allow opening on a touch screen.
          event.preventDefault();
          setOpen(true);
        }}
      >
        <Icon name="CircleHelp" />
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="pc-help-tip" sideOffset={6} collisionPadding={12}>
          {gateHelp[gate]}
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

export function Settings() {
  const id = useId();
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "profile", input: null });
  const rpc = useRpc<typeof rpcContract>();
  const [draft, setDraft] = useState<SettingsData>();
  const [showDefaults, setShowDefaults] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const current = draft ?? data;
  const conflict = draft && data && draft.version !== data.version;
  const p = showDefaults
    ? {
        ...profileSchema.parse({}),
        presets: current?.presets,
        overrides: current?.overrides,
        version: current?.version,
        defaultId: undefined,
      }
    : current;
  if (!p) return <p>{error ? String(error) : "Загрузка настроек…"}</p>;
  const preset = p.presets?.find((x) => x.id === p.defaultId);
  function edit(changes: Partial<SettingsData>) {
    setShowDefaults(false);
    setNotice("");
    setDraft({ ...p!, ...changes });
  }
  return (
    <form
      className="pc pc-stack pc-settings"
      onSubmit={async (e) => {
        e.preventDefault();
        if (conflict) return;
        setBusy(true);
        try {
          const missing = catalog(p).find(
            (m) => !m.name.trim() || m.stages.some((s) => !s.prompt.trim() || !s.title.trim()),
          );
          if (missing)
            throw Error(
              "Заполните название режима, названия этапов и промпты. Проверьте «" +
                (missing.name || "Новый режим") +
                "».",
            );
          await rpc.call("save_profile", jsonData(settingsSchema.parse(p)));
          setDraft(undefined);
          setShowDefaults(false);
          setNotice("Настройки сохранены для новых запусков.");
        } catch (e) {
          setNotice(String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="pc-sub">
        Настройки действуют только для новых запусков. При запуске можно выбрать другие параметры.
      </p>
      <div className="pc-flex pc-fields">
        <label>
          Режим по умолчанию
          <Mode
            value={p.defaultId ?? p.mode}
            presets={p.presets}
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
      <p className="pc-sub">
        {preset
          ? "Выбран режим «" + preset.name + "». Этапов: " + preset.stages.length
          : p.mode === "cycle"
            ? "MR Cycle начинается с реализации согласованного плана и заканчивается отчётом по коду."
            : stopHelp[p.stop]}
      </p>
      <ModeLibrary cfg={p} edit={edit} />
      <label>
        Корень Companion на машине автора
        <input
          placeholder="Абсолютный путь, если используется Companion"
          value={p.companion}
          onChange={(e) => edit({ companion: e.target.value })}
        />
      </label>
      <p className="pc-sub">
        Каталог с правилами и папкой Work. При старте Task Pipeline автор сохранит регистрацию задачи
        локальным коммитом в main Companion. При пустом пути действуют инструкции рабочего окружения.
      </p>
      <h3>Роли</h3>
      <p className="pc-sub">
        Настройки задачи из чата важнее профиля. Провайдер существующего треда фиксирован.
      </p>
      {(Object.keys(roles) as (keyof typeof roles)[]).map((k) => (
        <Model key={k} title={roles[k]} role={p[k]} update={(v) => edit({ [k]: v })} />
      ))}
      <label className="pc-flex">
        <span>Раундов ревью на каждый документ в Task Pipeline</span>
        <select value={p.rounds} onChange={(e) => edit({ rounds: +e.target.value })}>
          {[1, 2, 3].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </label>
      <h3>Перечитывать применимые инструкции</h3>
      <div className="pc-checks">
        {(Object.keys(refreshLabels) as Refresh[]).map((k) => (
          <label key={k}>
            <input
              type="checkbox"
              checked={p.refresh.includes(k)}
              onChange={(e) =>
                edit({ refresh: e.target.checked ? [...p.refresh, k] : p.refresh.filter((x) => x !== k) })
              }
            />
            {refreshLabels[k]}
          </label>
        ))}
      </div>
      <h3>Контроль переходов</h3>
      <dl className="pc-gate-key pc-sub">
        <dt>Блокировать</dt>
        <dd>Не принимать отчёт до исправления.</dd>
        <dt>Предупредить</dt>
        <dd>Принять отчёт и сохранить предупреждение в истории.</dd>
        <dt>Отключить</dt>
        <dd>Пропустить только эту проверку отчёта.</dd>
      </dl>
      <Tooltip.Provider delayDuration={250}>
        {(Object.keys(gateLabels) as Gate[]).map((k) => (
          <div className="pc-flex" key={k}>
            <div className="pc-gate-name">
              <label htmlFor={id + k}>{gateLabels[k]}</label>
              <GateHelp gate={k} />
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
      </Tooltip.Provider>
      <p className="pc-sub">
        При любом выборе ревью запускается по плану. Для пропуска повторного раунда автор должен указать
        причину. Согласование плана, проверка версии и разрешения остаются обязательными.
      </p>
      <div className="pc-flex">
        {conflict && (
          <div role="alert">
            Настройки изменились в другом окне. Скопируйте нужные правки перед загрузкой.
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setDraft(undefined);
                setShowDefaults(false);
                setNotice("");
              }}
            >
              Отменить свои правки и загрузить актуальные настройки
            </button>
          </div>
        )}
        <button disabled={busy || conflict} className="pc-primary">
          Сохранить
        </button>
        <button
          type="button"
          className="pc-outline"
          disabled={busy}
          onClick={() => {
            setShowDefaults(!showDefaults);
            setNotice(
              showDefaults
                ? ""
                : "Выбраны значения по умолчанию. Созданные режимы сохранятся. Для применения нажмите «Сохранить».",
            );
          }}
        >
          {showDefaults ? "Отменить сброс" : "Сбросить настройки"}
        </button>
        <span role="status">{notice}</span>
      </div>
    </form>
  );
}
