import { useState, useRef, useEffect } from "react";
import {
  Layers,
  ArrowUp,
  ArrowDown,
  Copy,
  Trash2,
  GripVertical,
  Pause,
  Plus,
  LockKeyhole,
} from "lucide-react";
import {
  isBuiltin,
  builtinTemplate,
  cycleSlot,
  expand,
  dependents,
  op,
  type Template,
  type Item,
  performers,
  promptStage,
  promptLimit,
  isCustom,
  isFixed,
  type Stage,
  type Recipe,
} from "../routes";
import { catalog, type SettingsData } from "../pipeline";

const newId = () => "x-" + crypto.randomUUID();
export function copyRecipe(m: Recipe): Recipe;
export function copyRecipe(m: Template): Template;
export function copyRecipe(m: Template): Template {
  return {
    ...m,
    stages: m.stages.map((s) => ("include" in s ? s : promptStage(s))),
    id: newId(),
    name: m.name.slice(0, 72) + " · копия",
  };
}
function blank(): Stage {
  return { id: newId(), title: "Новый этап", role: "author", prompt: "", refresh: true };
}

type Props = (
  | { modes: Template[]; value: Template; change: (next: Template) => void }
  | { modes?: undefined; value: Recipe; change: (next: Recipe) => void }
) & {
  openMode?: (id: string, stage: string) => void;
  initialStage?: string;
  locked?: number;
  current?: string;
  stops?: string[];
  setStops?: (value: string[]) => void;
  rename?: boolean;
  readonly?: boolean;
};
export function RouteEditor({
  modes,
  value,
  change,
  openMode,
  initialStage,
  locked = 0,
  current,
  stops = [],
  setStops,
  rename,
  readonly,
}: Props) {
  const { stages } = value;
  const [selection, choose] = useState(initialStage);
  const drag = useRef<string | undefined>(undefined);
  const index = Math.max(
    0,
    stages.findIndex((s) => s.id === (selection ?? stages[locked]?.id)),
  );
  const stage = stages[index];
  const target = (s: Item) => ("include" in s ? modes?.find((m) => m.id === s.include) : undefined);
  const linked = target(stage);
  const blocked = dependents(modes ?? [], value.id);
  const choices = (primary = false) =>
    modes
      ?.filter((m) => !blocked.has(m.id) && (!primary || m.base === "cycle"))
      .map((m) => (
        <option key={m.id} value={m.id}>
          {m.name}
        </option>
      ));
  const options = choices();
  const title = (s: Item) => ("include" in s ? (target(s)?.name ?? "Режим удалён") : s.title);
  let total: number | undefined;
  let preview: Stage[] = [];
  let problem = "";
  if (modes) {
    try {
      total = expand(value, modes).stages.length;
      if (linked) preview = expand({ ...value, stages: [stage] }, modes).stages;
    } catch (error) {
      problem = String(error);
    }
  }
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
  const slot = value.base === "task" ? stages.findIndex((s) => s.id === cycleSlot && "include" in s) : -1;
  const first = Math.max(
    current ? stages.findIndex((s) => s.id === current) + 1 : 0,
    locked,
    slot >= 0 ? slot + 1 : value.base === "custom" ? 0 : stages.findIndex((s) => s.id === "0") + 1,
  );
  const last =
    slot >= 0
      ? stages.findIndex((s) => s.id === "verify")
      : value.base === "custom"
        ? stages.length
        : stages.findIndex((s) => s.id === "9");
  const movable = (i: number) => !readonly && i >= first && i < last && !isFixed(stages[i].id);
  const addable = !readonly && first <= last && stages.length < 60;
  function commit(next: Template) {
    if (modes) change(next);
    else change(expand(next, []));
  }
  function update(list: Item[], id: string) {
    commit({ ...value, stages: list });
    choose(id);
  }
  function patch(p: Partial<Item>) {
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
  function add(item: Item) {
    if (
      "include" in item &&
      stages.length === 1 &&
      "prompt" in stage &&
      !stage.prompt &&
      stage.title === "Новый этап"
    )
      return update([item], item.id);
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
            onChange={(e) => commit({ ...value, name: e.target.value })}
          />
        </label>
      )}
      <div className="tp-grid">
        <div>
          <div className="pc-flex">
            <strong>Шаги · {stages.length}</strong>
            {total !== undefined && total !== stages.length && (
              <small className="tp-end">К выполнению · {total}</small>
            )}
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
                {"include" in s && <Layers className="tp-layers" />}
                <span>
                  {title(s) || "Без названия"}
                  <small>{"include" in s ? "Сценарий" : performers[s.role]}</small>
                </span>
                {stops.includes(s.id) && <Pause aria-label="Запланирована пауза" />}
              </button>
            ))}
          </div>
          {problem && <small role="alert">{problem}</small>}
          <div className="tp-insert">
            {" "}
            <button className="pc-outline" type="button" disabled={!addable} onClick={() => add(blank())}>
              <Plus />
              Добавить шаг
            </button>
            {!!options?.length && (
              <select
                aria-label="Вставить сценарий"
                value=""
                disabled={!addable}
                onChange={(e) => add({ id: newId(), include: e.target.value })}
              >
                <option value="" disabled>
                  ＋ Вставить сценарий…
                </option>
                {options}
              </select>
            )}
          </div>
        </div>
        <section className="pc-stack tp-fields">
          <div className="pc-flex">
            <b>
              {linked ? "Сценарий" : "Этап"} {index + 1}
            </b>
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
              title={linked ? "Дублировать сценарий" : "Дублировать как поручение"}
              disabled={!addable || op(stage.id) === "approval"}
              onClick={() =>
                add(
                  "include" in stage
                    ? { ...stage, id: newId() }
                    : {
                        id: newId(),
                        title: stage.title,
                        role: stage.role,
                        prompt: stage.prompt,
                        refresh: stage.refresh,
                      },
                )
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
          {"include" in stage ? (
            <>
              <label>
                Сценарий
                <select value={stage.include} onChange={(e) => patch({ include: e.target.value })}>
                  {stage.id === cycleSlot ? choices(true) : options}
                </select>
              </label>
              <label>
                Дополнительные инструкции
                <textarea
                  rows={4}
                  maxLength={4000}
                  placeholder="Необязательно. Например, проверь только изменения API"
                  value={stage.extra ?? ""}
                  onChange={(e) => patch({ extra: e.target.value || undefined })}
                />
              </label>
              <small>Добавятся к каждому шагу только в этом месте.</small>
              {!problem && linked && (
                <>
                  <div className="tp-preview">
                    <strong>Состав сценария · {preview.length}</strong>
                    {preview.map((s, i) => (
                      <details key={s.id}>
                        <summary>
                          {i + 1}. {s.title} <small>{performers[s.role]}</small>
                        </summary>
                        <div>{s.prompt}</div>
                      </details>
                    ))}
                  </div>
                  <button
                    type="button"
                    className="pc-outline"
                    onClick={() => openMode?.(linked.id, stage.id)}
                  >
                    Редактировать сценарий ↗
                  </button>
                  <small>Правки исходного сценария применятся во всех режимах при следующем запуске.</small>
                </>
              )}
            </>
          ) : (
            <>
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
                    patch({ role, rounds: undefined });
                  }}
                >
                  {Object.entries(performers).map(([v, name]) => (
                    <option key={v} value={v}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              {isCustom(stage.id) && stage.role === "reviewer" && !stage.rounds && (
                <small>
                  Одна проверка через очередь. Для нескольких проходов выберите автора и опишите их в промпте.
                </small>
              )}
              <label>
                Промпт
                <textarea
                  rows={5}
                  maxLength={promptLimit}
                  disabled={frozen || op(stage.id) === "approval"}
                  value={stage.prompt}
                  onChange={(e) => patch({ prompt: e.target.value })}
                />
              </label>
              {op(stage.id) !== "approval" && (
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
                          setStops(
                            e.target.checked ? [...stops, stage.id] : stops.filter((x) => x !== stage.id),
                          )
                        }
                      />
                      Пауза перед этапом
                    </label>
                  )}
                </>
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
  id,
  select,
}: {
  cfg: SettingsData;
  id: string;
  select: (id: string) => void;
  edit: (patch: Partial<SettingsData>) => void;
}) {
  const [confirm, ask] = useState(false);
  const [parents, setParents] = useState<{ id: string; stage: string }[]>([]);
  const [initial, setInitial] = useState<string>();
  function openMode(child: string, stage: string) {
    ask(false);
    setParents([...parents, { id, stage }]);
    setInitial(undefined);
    select(child);
  }
  function back() {
    const parent = parents.at(-1);
    ask(false);
    setParents(parents.slice(0, -1));
    setInitial(parent?.stage);
    select(parent?.id ?? "");
  }
  const all = catalog(cfg);
  const presets = cfg.presets ?? [];
  const current = all.find((m) => m.id === id);
  const users = all.filter((m) => m.stages.some((s) => "include" in s && s.include === id));
  const builtin = isBuiltin(id);
  function add(m: Template) {
    edit({ presets: [...presets, m] });
    select(m.id);
  }
  function change(next: Template) {
    ask(false);
    if (builtin) {
      const original = builtinTemplate(id, cfg.refresh);
      if (JSON.stringify(next.stages) === JSON.stringify(original.stages)) remove();
      else edit({ overrides: { ...cfg.overrides, [id]: next.stages } });
    } else edit({ presets: presets.map((m) => (m.id === id ? next : m)) });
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
    select("");
  }
  if (current)
    return (
      <div className="pc-stack">
        <div className="pc-flex">
          <button type="button" className="pc-outline" onClick={back}>
            {parents.length ? "‹ Назад" : "‹ К режимам"}
          </button>
          <strong style={{ flex: 1, overflowWrap: "anywhere" }}>
            {parents.map((p) => all.find((m) => m.id === p.id)?.name + " › ")}
            {current.name || "Новый режим"}
          </strong>
          {(!builtin || cfg.overrides?.[id]) && (
            <button
              type="button"
              disabled={!builtin && !!users.length}
              onClick={() => (confirm ? remove() : ask(true))}
            >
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
        {!!users.length && <small>Используется в режимах: {users.map((m) => m.name).join(", ")}</small>}
        <RouteEditor
          modes={all}
          initialStage={initial}
          openMode={openMode}
          key={id}
          value={current}
          rename={!builtin}
          change={change}
        />
      </div>
    );
  return (
    <div className="pc-stack tp-library">
      {all.map((m) => {
        const modified = isBuiltin(m.id) && cfg.overrides?.[m.id];
        return (
          <div key={m.id} className="pc-flex">
            <strong style={{ flex: 1 }}>{m.name || "Без названия"}</strong>
            <span className="pc-sub">
              {modified && "Изменён · "}Этапов {m.stages.length}
            </span>
            <button
              type="button"
              className="pc-outline"
              aria-label={"Редактировать " + m.name}
              onClick={() => select(m.id)}
            >
              Редактировать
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
    </div>
  );
}
