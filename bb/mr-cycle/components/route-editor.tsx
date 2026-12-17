import { useState, useRef, useEffect } from "react";
import {
  Layers,
  Star,
  ChevronRight,
  ShieldCheck,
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
  expand,
  dependents,
  type Template,
  type Item,
  performers,
  promptStage,
  promptLimit,
  isCustom,
  needsApproval,
  stepContract,
  copyAssignment,
  validateRoute,
  type Stage,
  type Recipe,
} from "../routes";
import { previewPrompt } from "../prompts";
import { catalog, type Launch, type SettingsData } from "../pipeline";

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
export function missingField(item: Item) {
  if ("include" in item) return;
  if (!item.title.trim()) return "название";
  if (!item.prompt.trim()) return "промпт";
}
function blank(): Stage {
  return { id: newId(), title: "Новый этап", role: "author", prompt: "", refresh: true };
}

type Props = (
  | { modes: Template[]; value: Template; change: (next: Template) => void }
  | { modes?: undefined; value: Recipe; change: (next: Recipe) => void }
) & {
  openMode?: (id: string, stage: string) => void;
  inherited?: string[];
  launch?: Launch;
  extract?: (next: Template, child: Template) => void;
  initialStage?: string;
  locked?: number;
  endAt?: string;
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
  inherited = [],
  launch,
  extract,
  locked = 0,
  endAt,
  current,
  stops = [],
  setStops,
  rename,
  readonly,
}: Props) {
  const { stages } = value;
  const [selection, choose] = useState(initialStage ?? value.stages.find((s) => missingField(s))?.id);
  const [detail, showDetail] = useState(!!selection);
  const drag = useRef<string | undefined>(undefined);
  const index = Math.max(
    0,
    stages.findIndex((s) => s.id === (selection ?? stages[locked]?.id)),
  );
  const stage = stages[index];
  const target = (s: Item) => ("include" in s ? modes?.find((m) => m.id === s.include) : undefined);
  const linked = target(stage);
  const blocked = dependents(modes ?? [], value.id);
  const options = modes
    ?.filter((m) => !blocked.has(m.id))
    .map((m) => (
      <option key={m.id} value={m.id}>
        {m.name}
      </option>
    ));

  const title = (s: Item) => ("include" in s ? (target(s)?.name ?? "Режим удалён") : s.title);
  let total: number | undefined;
  let preview: Stage[] = [];
  let problem = "";
  if (modes) {
    try {
      const resolved = expand(value, modes);
      total = resolved.stages.length;
      validateRoute(resolved);
      if (linked) preview = expand({ ...value, stages: [stage] }, modes).stages;
    } catch (error) {
      problem = String(error);
    }
  }
  const limit = endAt ? stages.findIndex((s) => s.id === endAt) : -1;
  const last = limit >= 0 ? limit + 1 : stages.length;
  const end = stages.findIndex((s, i) => i >= index && !("include" in s) && !!stepContract(s.id));
  const range = stages.slice(index, end < 0 ? last : Math.min(last, end));
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const list = listRef.current;
    const item = list?.children[index] as HTMLElement | undefined;
    if (!list || !item) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [index, detail]);
  const pin = stage.id === current;
  const outside = index >= last;
  const frozen = readonly || index < locked || outside;
  const first = Math.max(current ? stages.findIndex((s) => s.id === current) + 1 : 0, locked);
  const movable = (i: number) => !readonly && i >= first && i < last && (!!launch || i !== limit);
  const addable = !readonly && (limit < 0 || first <= limit) && stages.length < 60;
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
    showDetail(true);
    if (
      "include" in item &&
      stages.length === 1 &&
      "prompt" in stage &&
      !stage.prompt &&
      stage.title === "Новый этап"
    )
      return update([item], item.id);
    const list = stages.slice();
    list.splice(Math.max(first, Math.min(index + 1, limit < 0 ? last : limit)), 0, item);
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
      {problem && <small role="alert">{problem}</small>}
      {missingField(stage) && (
        <small role="alert">
          Шаг {index + 1} · заполните {missingField(stage)}
        </small>
      )}
      <div className="tp-grid" data-detail={detail}>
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
                aria-invalid={!!missingField(s) || undefined}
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
                onClick={() => {
                  choose(s.id);
                  showDetail(true);
                }}
              >
                {movable(i) ? <GripVertical /> : <LockKeyhole />}
                <span>{i + 1}</span>
                {"include" in s && <Layers className="tp-layers" />}
                <span>
                  {title(s) || "Без названия"}
                  <small>{"include" in s ? "Сценарий" : performers[s.role]}</small>
                </span>
                {!("include" in s) && needsApproval(s) && <ShieldCheck aria-label="С согласованием" />}
                {stops.includes(s.id) && <Pause aria-label="Запланирована пауза" />}
              </button>
            ))}
          </div>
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
            <button type="button" className="tp-back" onClick={() => showDetail(false)}>
              ‹ К шагам · {index + 1}/{stages.length}
            </button>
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
              disabled={!addable}
              onClick={() =>
                add("include" in stage ? { ...stage, id: newId() } : copyAssignment(stage, newId()))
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
          {frozen && !readonly && (
            <small>
              {launch || outside
                ? "Этот шаг вне запуска."
                : "Поручение уже выдано. Изменять можно следующие этапы."}
            </small>
          )}
          {"include" in stage ? (
            <>
              <label>
                Сценарий
                <select value={stage.include} onChange={(e) => patch({ include: e.target.value })}>
                  {options}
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
                        <Preview stage={s} inherited={inherited} />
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
              <fieldset className="tp-performer" disabled={frozen}>
                <legend>Исполнитель</legend>
                {Object.entries(performers)
                  .filter(([v]) => v !== "reviewer" || stage.role === v)
                  .map(([role, name]) => (
                    <button
                      key={role}
                      type="button"
                      aria-pressed={stage.role === role}
                      onClick={() => {
                        if (stage.role !== role) patch({ role: role as Stage["role"], rounds: undefined });
                      }}
                    >
                      {name}
                    </button>
                  ))}
              </fieldset>
              {isCustom(stage.id) && stage.role === "reviewer" && !stage.rounds && (
                <small>Для новых запусков автор поручит проверку независимому ревьюеру в сабтреде.</small>
              )}
              <label>
                Промпт
                <textarea
                  rows={5}
                  maxLength={promptLimit}
                  disabled={frozen}
                  value={stage.prompt}
                  onChange={(e) => patch({ prompt: e.target.value })}
                />
              </label>
              <label className="tp-check">
                <input
                  type="checkbox"
                  disabled={frozen}
                  checked={stage.refresh}
                  onChange={(e) => patch({ refresh: e.target.checked })}
                />
                Перечитать правила
              </label>
              <label className="tp-check">
                <input
                  type="checkbox"
                  disabled={frozen}
                  checked={needsApproval(stage)}
                  onChange={(e) => patch({ requireApproval: e.target.checked })}
                />
                Требовать согласования результата
              </label>
              {stepContract(stage.id) && (
                <small>
                  {stepContract(stage.id)} Копия будет обычным поручением без этой автоматической проверки.
                </small>
              )}
              <Preview stage={stage} launch={launch} inherited={inherited} />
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
          {extract && range.length > 0 && (
            <Extract
              key={stage.id}
              labels={range.map(title)}
              start={index}
              create={(name, count) => {
                const child: Template = {
                  id: newId(),
                  name,
                  base: "custom",
                  stages: range
                    .slice(0, count)
                    .map((s) => ("include" in s ? { ...s, id: newId() } : copyAssignment(s, newId()))),
                };
                const link = { id: newId(), include: child.id };
                const next = stages.slice();
                next.splice(index, count, link);
                extract({ ...value, stages: next }, child);
                choose(link.id);
              }}
            />
          )}
        </section>
      </div>
    </div>
  );
}

function Preview({ stage, inherited, launch }: { stage: Stage; inherited: string[]; launch?: Launch }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="tp-prompt" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Итоговый промпт</summary>
      {open && (
        <>
          <small>
            {launch
              ? "Данные из формы. Токен, версии документов и результаты предыдущих шагов появятся во время запуска."
              : "Пример поручения. Данные задачи появятся при запуске."}
          </small>
          <div>{previewPrompt(stage, inherited, launch)}</div>
        </>
      )}
    </details>
  );
}

function Extract({
  labels,
  start,
  create,
}: {
  labels: string[];
  start: number;
  create: (name: string, count: number) => void;
}) {
  const [name, setName] = useState("");
  const [count, setCount] = useState(1);
  const size = Math.min(count, labels.length);
  return (
    <details>
      <summary>Выделить в сценарий</summary>
      <div className="pc-stack">
        <label>
          До шага включительно
          <select value={size} onChange={(e) => setCount(+e.target.value)}>
            {labels.map((label, i) => (
              <option key={i} value={i + 1}>
                {start + i + 1}. {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Название сценария
          <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </label>
        <button
          type="button"
          className="pc-outline"
          disabled={!name.trim()}
          onClick={() => create(name.trim(), size)}
        >
          Заменить шаги {start + 1}–{start + size} ссылкой
        </button>
      </div>
    </details>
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
  function change(next: Template, child?: Template) {
    ask(false);
    if (child) {
      const list = [...presets, child];
      edit(
        builtin
          ? { presets: list, overrides: { ...cfg.overrides, [id]: next.stages } }
          : { presets: list.map((m) => (m.id === id ? next : m)) },
      );
      return;
    }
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
    back();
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
          extract={presets.length < 64 ? change : undefined}
          inherited={parents.flatMap((p) => {
            const link = all.find((m) => m.id === p.id)?.stages.find((s) => s.id === p.stage);
            return link && "include" in link && link.extra?.trim() ? [link.extra.trim()] : [];
          })}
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
      <div className="pc-flex">
        <strong>Режимы</strong>
        <button
          disabled={presets.length >= 64}
          type="button"
          className="tp-end pc-outline"
          onClick={() => add({ id: newId(), name: "Новый режим", base: "custom", stages: [blank()] })}
        >
          ＋ Создать режим
        </button>
      </div>
      <small>Звёздочка задаёт режим для новых запусков.</small>
      {all.map((m) => {
        let count;
        try {
          count = expand(m, all).stages.length;
        } catch {
          /* incomplete draft */
        }
        const modified = isBuiltin(m.id) && cfg.overrides?.[m.id];
        const selected = (cfg.defaultId ?? cfg.mode) === m.id;
        return (
          <div key={m.id} className="tp-mode">
            <button
              type="button"
              aria-pressed={selected}
              title="По умолчанию"
              aria-label={"По умолчанию · " + m.name}
              onClick={() =>
                edit(
                  m.id === "task" || m.id === "cycle"
                    ? { mode: m.id, defaultId: undefined }
                    : { defaultId: m.id },
                )
              }
            >
              <Star fill={selected ? "currentColor" : "none"} />
            </button>
            <button
              type="button"
              className="tp-open"
              aria-label={"Редактировать " + m.name}
              onClick={() => {
                setInitial(undefined);
                select(m.id);
              }}
            >
              <strong>{m.name || "Без названия"}</strong>
              <span className="pc-sub">
                {modified && "Изменён · "}
                {count ? "Этапов " + count : "Проверьте шаги"}
              </span>
              <ChevronRight />
            </button>
            <button
              type="button"
              title="Копировать"
              disabled={presets.length >= 64}
              aria-label={"Копировать " + m.name}
              onClick={() => add(copyRecipe(m))}
            >
              <Copy />
            </button>
          </div>
        );
      })}
    </div>
  );
}
