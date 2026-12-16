import { useState, useRef, useEffect } from "react";
import { ArrowUp, ArrowDown, Copy, Trash2, GripVertical, Pause, Plus, LockKeyhole } from "lucide-react";
import { performers, isCustom, isFixed, type Stage, type Recipe } from "../routes";
import { catalog, type SettingsData } from "../pipeline";

const newId = () => "x-" + crypto.randomUUID();
export function copyRecipe(m: Recipe): Recipe {
  return { ...m, id: newId(), name: m.name.slice(0, 72) + " · копия" };
}
function blank(): Stage {
  return { id: newId(), title: "Новый этап", role: "author", prompt: "", refresh: true };
}

type Props = {
  value: Recipe;
  change: (next: Recipe) => void;
  locked?: number;
  current?: string;
  stops?: string[];
  setStops?: (value: string[]) => void;
  rename?: boolean;
  readonly?: boolean;
};
export function RouteEditor({
  value,
  change,
  locked = 0,
  current,
  stops = [],
  setStops,
  rename,
  readonly,
}: Props) {
  const { stages } = value;
  const [selection, choose] = useState<string>();
  const drag = useRef<string | undefined>(undefined);
  const index = Math.max(
    0,
    stages.findIndex((s) => s.id === (selection ?? stages[locked]?.id)),
  );
  const stage = stages[index];
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = listRef.current;
    const item = list?.children[index] as HTMLElement | undefined;
    if (!list || !item) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [index]);
  const pin = stage.id === current;
  const frozen = readonly || index < locked;
  const first = Math.max(
    current ? stages.findIndex((s) => s.id === current) + 1 : 0,
    locked,
    value.base === "custom" ? 0 : stages.findIndex((s) => s.id === "0") + 1,
  );
  const last = value.base === "custom" ? stages.length : stages.findIndex((s) => s.id === "9");
  const movable = (i: number) => !readonly && i >= first && i < last;
  const addable = !readonly && first <= last && stages.length < 60;
  function update(list: Stage[], id: string) {
    change({ ...value, stages: list });
    choose(id);
  }
  function patch(p: Partial<Stage>) {
    update(
      stages.map((s) => (s === stage ? { ...s, ...p } : s)),
      stage.id,
    );
  }
  function move(from: number, to: number) {
    if (!movable(from) || !movable(to) || from === to) return;
    const list = stages.slice();
    list.splice(to, 0, ...list.splice(from, 1));
    update(list, stages[from].id);
  }
  function add(item: Stage) {
    const list = stages.slice();
    list.splice(Math.max(first, Math.min(index + 1, last)), 0, item);
    update(list, item.id);
  }
  function remove() {
    const list = stages.filter((s) => s !== stage);
    setStops?.(stops.filter((x) => x !== stage.id));
    update(list, list[Math.min(index, list.length - 1)].id);
  }
  return (
    <div className="pc-stack tp-editor">
      {rename && (
        <label>
          Название режима
          <input
            value={value.name}
            maxLength={80}
            onChange={(e) => change({ ...value, name: e.target.value })}
          />
        </label>
      )}
      <div className="tp-grid">
        <div>
          <div className="pc-flex">
            <strong>Этапы · {stages.length}</strong>
            <button className="tp-end" type="button" disabled={!addable} onClick={() => add(blank())}>
              <Plus />
              Добавить
            </button>
          </div>
          <div ref={listRef} className="tp-route">
            {stages.map((s, i) => (
              <button
                type="button"
                key={s.id}
                aria-pressed={s === stage}
                draggable={movable(i)}
                onDragStart={(e) => {
                  drag.current = s.id;
                  e.dataTransfer.setData("text/plain", s.id);
                }}
                onDragEnd={() => {
                  drag.current = undefined;
                }}
                onDragOver={(e) => {
                  if (movable(i)) e.preventDefault();
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  move(
                    stages.findIndex((x) => x.id === drag.current),
                    i,
                  );
                  drag.current = undefined;
                }}
                onClick={() => choose(s.id)}
              >
                {movable(i) ? <GripVertical /> : <LockKeyhole />}
                <span>{i + 1}</span>
                <span>
                  {s.title || "Без названия"}
                  <small>
                    {performers[s.role]}
                    {s.rounds ? " · ×" + s.rounds : ""}
                  </small>
                </span>
                {stops.includes(s.id) && <Pause aria-label="Запланирована пауза" />}
              </button>
            ))}
          </div>
        </div>
        <section className="pc-stack tp-fields">
          <div className="pc-flex">
            <b>Этап {index + 1}</b>
            <button
              className="tp-end"
              type="button"
              title="Поднять"
              disabled={!movable(index) || !movable(index - 1)}
              onClick={() => move(index, index - 1)}
            >
              <ArrowUp />
            </button>
            <button
              type="button"
              title="Опустить"
              disabled={!movable(index) || !movable(index + 1)}
              onClick={() => move(index, index + 1)}
            >
              <ArrowDown />
            </button>
            <button
              type="button"
              title="Дублировать как поручение"
              disabled={!addable || stage.id === "approval"}
              onClick={() =>
                add({
                  ...stage,
                  id: newId(),
                  ...(stage.role === "reviewer" ? { rounds: stage.rounds ?? 2 } : {}),
                })
              }
            >
              <Copy />
            </button>
            <button
              type="button"
              title="Удалить этап"
              disabled={!movable(index) || stages.length === 1}
              onClick={remove}
            >
              <Trash2 />
            </button>
          </div>
          {frozen && !readonly && <small>Поручение уже выдано. Изменять можно следующие этапы.</small>}
          {!frozen && isFixed(stage.id) && (
            <small>Обязательный этап встроенного режима. Его положение и роль закреплены.</small>
          )}
          <label>
            Название
            <input
              disabled={frozen}
              maxLength={100}
              value={stage.title}
              onChange={(e) => patch({ title: e.target.value })}
            />
          </label>
          <label>
            Исполнитель
            <select
              disabled={frozen || !isCustom(stage.id)}
              value={stage.role}
              onChange={(e) => {
                const role = e.target.value as Stage["role"];
                patch({ role, rounds: role === "reviewer" ? 2 : undefined });
              }}
            >
              {Object.entries(performers).map(([v, name]) => (
                <option key={v} value={v}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {stage.role === "reviewer" && (
            <label>
              Раунды ревью
              <select
                disabled={frozen}
                value={stage.rounds ?? ""}
                onChange={(e) => patch({ rounds: Number(e.target.value) || undefined })}
              >
                {stage.id === "6" && <option value="">2 и ещё один после правок</option>}
                {[1, 2, 3].map((n) => (
                  <option key={n}>{n}</option>
                ))}
              </select>
            </label>
          )}
          <label>
            Промпт
            <textarea
              rows={5}
              maxLength={8000}
              disabled={frozen || stage.id === "approval"}
              value={stage.prompt}
              onChange={(e) => patch({ prompt: e.target.value })}
            />
          </label>
          {stage.id !== "approval" && (
            <>
              <label className="tp-check">
                <input
                  type="checkbox"
                  disabled={frozen}
                  checked={stage.refresh}
                  onChange={(e) => patch({ refresh: e.target.checked })}
                />
                Перечитать правила
              </label>
              {setStops && !frozen && !pin && (
                <label className="tp-check">
                  <input
                    type="checkbox"
                    checked={stops.includes(stage.id)}
                    onChange={(e) =>
                      setStops(e.target.checked ? [...stops, stage.id] : stops.filter((x) => x !== stage.id))
                    }
                  />
                  Пауза перед этапом
                </label>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}

export function ModeLibrary({
  cfg,
  edit,
}: {
  cfg: SettingsData;
  edit: (patch: Partial<SettingsData>) => void;
}) {
  const [id, select] = useState("");
  const [confirm, ask] = useState(false);
  const all = catalog(cfg);
  const presets = cfg.presets ?? [];
  const current = all.find((m) => m.id === id);
  const builtin = id === "task" || id === "cycle";
  function pick(id: string) {
    select(id);
    ask(false);
  }
  function add(m: Recipe) {
    edit({ presets: [...presets, m] });
    pick(m.id);
  }
  function change(next: Recipe) {
    ask(false);
    if (builtin) edit({ overrides: { ...cfg.overrides, [id]: next.stages } });
    else edit({ presets: presets.map((m) => (m.id === id ? next : m)) });
  }
  function remove() {
    if (builtin) {
      const overrides = { ...cfg.overrides };
      delete overrides[id];
      edit({ overrides: Object.keys(overrides).length ? overrides : undefined });
      ask(false);
      return;
    }
    edit({
      presets: presets.filter((m) => m.id !== id),
      defaultId: cfg.defaultId === id ? undefined : cfg.defaultId,
    });
    pick("");
  }
  return (
    <details className="pc-advanced" open>
      <summary>Режимы работы · {all.length}</summary>
      <div className="pc-stack">
        {all.map((m) => {
          const modified = (m.id === "cycle" || m.id === "task") && cfg.overrides?.[m.id];
          return (
            <div key={m.id} className="pc-flex">
              <strong style={{ flex: 1 }}>{m.name || "Без названия"}</strong>
              <span className="pc-sub">
                {modified && "Изменён · "}Этапов {m.stages.length}
              </span>
              <button
                type="button"
                className="pc-outline"
                aria-label={(m.id === id ? "Свернуть " : "Редактировать ") + m.name}
                onClick={() => pick(m.id === id ? "" : m.id)}
              >
                {m.id === id ? "Свернуть" : "Редактировать"}
              </button>
              <button type="button" aria-label={"Копировать " + m.name} onClick={() => add(copyRecipe(m))}>
                Копировать
              </button>
            </div>
          );
        })}
        <div className="pc-flex">
          <button
            type="button"
            className="pc-outline"
            onClick={() => add({ id: newId(), name: "Новый режим", base: "custom", stages: [blank()] })}
          >
            ＋ Создать режим
          </button>
        </div>
        {current && (
          <>
            <div className="pc-flex">
              <strong>{current.name}</strong>
              {(!builtin || cfg.overrides?.[id]) && (
                <button type="button" onClick={() => (confirm ? remove() : ask(true))}>
                  {builtin
                    ? confirm
                      ? "Подтвердить восстановление"
                      : "Восстановить оригинал"
                    : confirm
                      ? "Подтвердить удаление"
                      : "Удалить режим"}
                </button>
              )}
              {confirm && (
                <button type="button" onClick={() => ask(false)}>
                  Отмена
                </button>
              )}
            </div>
            <RouteEditor key={id} value={current} rename={!builtin} change={change} />
          </>
        )}
        <p className="pc-sub">
          Изменения вступят в силу после сохранения настроек. У запущенных задач останется своя версия.
        </p>
      </div>
    </details>
  );
}
