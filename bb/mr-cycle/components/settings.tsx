import { useEffect, useState } from "react";
import { experimental_useProviders, experimental_useRpcQuery, useRpc, useSdk } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../contract";
import {
  jsonData,
  gateLabels,
  refreshLabels,
  stopLabels,
  type Profile,
  type Refresh,
  type Role,
} from "../pipeline";

const roles = { coordinator: "Координатор", author: "Автор", reviewer: "Ревьюер" };
function Model({ title, role, update }: { title: string; role: Role; update: (next: Role) => void }) {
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

export function Mode({ value, change }: { value: Profile["mode"]; change: (v: Profile["mode"]) => void }) {
  return (
    <select value={value} aria-label="Режим" onChange={(e) => change(e.target.value as Profile["mode"])}>
      <option value="cycle">MR Cycle · только код</option>
      <option value="task">Task Pipeline · вся задача</option>
    </select>
  );
}
export function Stop({ value, change }: { value: Profile["stop"]; change: (v: Profile["stop"]) => void }) {
  return (
    <select value={value} aria-label="Точка остановки" onChange={(e) => change(e.target.value as Profile["stop"])}>
      {Object.entries(stopLabels).map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

export function Settings() {
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "profile", input: null });
  const rpc = useRpc<typeof rpcContract>();
  const [draft, setDraft] = useState<Profile>();
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const p = draft ?? data;
  if (!p) return <p>{error ? String(error) : "Загрузка настроек…"}</p>;
  function edit(changes: Partial<Profile>) {
    setNotice("");
    setDraft({ ...p!, ...changes });
  }
  return (
    <form
      className="pc pc-stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          setDraft(await rpc.call("save_profile", jsonData(p)));
          setNotice("Настройки сохранены для новых запусков.");
        } catch (e) {
          setNotice(String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="pc-flex">
        <Mode value={p.mode} change={(mode) => edit({ mode })} />
        <Stop value={p.stop} change={(stop) => edit({ stop })} />
      </div>
      <label>
        Корень Companion на машине автора
        <input
          placeholder="Абсолютный путь, если используется Companion"
          value={p.companion}
          onChange={(e) => edit({ companion: e.target.value })}
        />
      </label>
      <h3>Роли</h3>
      <p className="pc-sub">Настройки задачи из чата важнее профиля. Провайдер существующего треда фиксирован.</p>
      {(Object.keys(roles) as (keyof typeof roles)[]).map((k) => (
        <Model key={k} title={roles[k]} role={p[k]} update={(v) => edit({ [k]: v })} />
      ))}
      <div className="pc-flex">
        Раунды ревью спецификации и плана
        <select value={p.rounds} onChange={(e) => edit({ rounds: +e.target.value })}>
          {[1, 2, 3].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </div>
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
      {(Object.keys(gateLabels) as (keyof Profile["gates"])[]).map((k) => (
        <label className="pc-flex" key={k}>
          <span>{gateLabels[k]}</span>
          <select value={p.gates[k]} onChange={(e) => edit({ gates: { ...p.gates, [k]: e.target.value } })}>
            <option value="block">Блокировать</option>
            <option value="warn">Предупредить</option>
            <option value="off">Отключить</option>
          </select>
        </label>
      ))}
      <p className="pc-sub">
        Пропуск дополнительного раунда требует причины. Согласование плана, актуальность версии и разрешения
        остаются обязательными.
      </p>
      <div className="pc-flex">
        <button disabled={busy} className="pc-primary">
          Сохранить
        </button>
        <span role="status">{notice}</span>
      </div>
    </form>
  );
}
