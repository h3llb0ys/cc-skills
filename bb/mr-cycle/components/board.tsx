import { reviewOrder } from "../legacy-review";
import { useMemo, useState } from "react";
import {
  experimental_useRpcQuery,
  experimental_useSidebarThreads,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../contract";
import {
  catalog,
  otherModes,
  configuredMode,
  jsonData,
  launchSchema,
  nextStops,
  startChoices,
  isActive,
  type SettingsData,
  type Rerun,
} from "../pipeline";
import { useAttention } from "../../shared-ui/tasks/task-hooks";
import { TaskPanel } from "../../shared-ui/tasks/task-board";
import type { EditorProps, BoardTools } from "../../shared-ui/tasks/board-tools";
import { ThreadForm } from "./thread-form";
import { BoardDecision } from "./documents";
import { TaskCard } from "./task-card";
import { RouteEditor, missingField } from "./route-editor";
import { op, hasTask, expand, type Recipe, type Template, validateRoute } from "../routes";
import { useLaunchContext } from "./launch-context";

export function Launch({
  profile,
  rerun,
  preset,
  threadId,
  row,
  work,
  done,
  cancel,
}: Omit<EditorProps, "register"> & { profile: SettingsData; preset?: Template; rerun?: Rerun }) {
  const { threads } = experimental_useSidebarThreads();
  const rpc = useRpc<typeof rpcContract>();
  const [thread, setThread] = useState(threadId ?? "");
  const [role, setRole] = useState<boolean | undefined>(rerun ? true : undefined);
  const [author, setAuthor] = useState("new");
  const { mode } = profile;
  const [route, edit] = useState<Recipe>();
  const [notes, note] = useState(rerun?.notes ?? "");
  const [points, stops] = useState<string[]>([]);

  const base = useMemo(
    () => (preset ? expand(preset, catalog(profile)) : configuredMode(profile, mode)),
    [preset, profile, mode],
  );

  const defaultStop = mode === "task" && profile.stop !== "local" ? profile.stop : "";
  const [end, setEnd] = useState(rerun?.endAt ?? defaultStop);
  const stop = mode === "task" && (end === "research" || end === "spec" || end === "plan") ? end : "local";
  const endAt = stop === "local" && end ? end : undefined;
  const [startAt, setStartAt] = useState(rerun?.startAt ?? "");
  const recipe = route ?? base;
  const stages = recipe.stages;
  const choices = startChoices(recipe, "local");
  const start = startAt ? choices.findIndex((s) => s.id === startAt) : 0;
  const stopIndex = end ? stages.findIndex((s) => s.id === end) : stages.length - 1;
  const invalidStart = start < 0;
  const invalidRange = invalidStart || stopIndex < start;
  const remaining = invalidRange ? [] : stages.slice(start, stopIndex + 1);
  const [expanded, setExpanded] = useState(!!rerun);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = threads.find((t) => t.id === thread);
  const available = threads.filter((t) => !t.isArchived && !t.isHidden);
  const parent = available.find(
    (t) => t.id === selected?.parentThreadId && t.projectId === selected.projectId,
  );
  const task = hasTask(recipe);
  const setup = remaining.some((s) => op(s.id) === "setup");
  const authorId = !task || role !== false ? thread : author;
  const context = useLaunchContext(
    { row, work, threadId: thread },
    selected?.projectId,
    authorId,
    selected?.displayTitle ?? "",
    resetOverrides,
    rerun && {
      key: rerun.key,
      goal: rerun.goal,
      criteria: rerun.criteria.join("\n"),
      sources: rerun.sources.join("\n"),
      decisions: rerun.decisions,
      coordinator: rerun.coordinator,
      companion: "",
    },
  );
  const asAuthor = task && (role ?? !!(parent || context.tree));
  const companion = context.field(
    "companion",
    work ? (work.project === selected?.projectId ? work.root : "") : row ? "" : profile.companion,
  );
  function resetOverrides() {
    setStartAt("");
    setEnd(defaultStop);
    stops([]);
    edit(undefined);
    note("");
  }
  const option = (t: (typeof threads)[number]) => (
    <option key={t.id} value={t.id}>
      {t.displayTitle}
    </option>
  );
  const options = available
    .filter((t) => !row || (t.projectId === row.projectId && row.ids.includes(t.id)))
    .map(option);
  const participants = available
    .filter((t) => t.projectId === selected?.projectId && t.id !== thread)
    .map(option);
  const goal = context.field("goal", context.goal);
  const criteria = context.field("criteria", context.criteria);
  const coordinator = asAuthor ? context.field("coordinator", parent?.id).value : thread;
  const lines = (value: string) =>
    value
      .split("\n")
      .map((x) => x.trim())
      .filter(Boolean);
  const input: import("../pipeline").Launch = {
    mode,
    modeId: preset?.id,
    route: startAt || endAt || rerun ? recipe : route,
    endAt,
    startAt: startAt || undefined,
    notes: notes || undefined,
    breakpoints: points.length ? points.filter((id) => remaining.some((s) => s.id === id)) : undefined,
    key: context.key.trim(),
    goal: goal.value.trim(),
    criteria: lines(criteria.value),
    sources: lines(context.field("sources", context.sources).value),
    scope: context.field("scope").value.trim() || undefined,
    decisions: context.field("decisions").value.trim() || undefined,
    baseline: context.field("baseline", context.baseline).value.trim() || undefined,
    companion: setup ? companion.value.trim() : undefined,
    worktree: context.checked ? (context.tree ?? undefined) : undefined,
    stop,
    authorThread: task ? (asAuthor ? thread : author) : undefined,
  };
  const coordinatorThread = available.find(
    (t) => t.id === coordinator && t.projectId === selected?.projectId,
  );
  const quick =
    !!selected &&
    !selected.isArchived &&
    !selected.isHidden &&
    context.keys.length === 1 &&
    context.keys[0] === input.key &&
    !!input.goal &&
    context.checked &&
    !context.mismatch &&
    (!task || (asAuthor && input.criteria.length > 0 && !!coordinatorThread));
  const compact = quick && !expanded;
  return (
    <form
      className="pc-card pc-stack pc-launch"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || context.loading || invalidRange) return;
        setBusy(true);
        try {
          if (route) {
            const invalid = route.stages.findIndex((s) => missingField(s));
            if (invalid >= 0)
              throw Error("Шаг " + (invalid + 1) + " · заполните " + missingField(route.stages[invalid]));
            validateRoute(route);
          }
          const request = launchSchema.parse(input);
          const origin =
            context.task && work
              ? { scope: work.scope, taskId: context.task.id }
              : row?.pin?.threadId === thread
                ? { threadId: thread }
                : undefined;

          const run = await rpc.call("launch", {
            coordinator,
            request: jsonData(request),
            ...(origin && { origin }),
          });
          done(run.id);
        } catch (e) {
          setError(String(e));
        } finally {
          setBusy(false);
        }
      }}
    >
      <div className="pc-flex pc-launch-head">
        <h3>{rerun ? "Повтор · " + base.name : "Новый запуск"}</h3>
        <span className="pc-sub">Без коммитов в сервис и публикации</span>
      </div>
      {rerun && (
        <p className="pc-sub">
          Используется текущая версия режима. Проверьте шаги, вводные и ограничения. Согласования и разрешения
          прошлого запуска не действуют.
        </p>
      )}
      {quick && (
        <div className="pc-flex">
          <strong>{input.key}</strong>
          <button
            type="button"
            className="tp-end pc-outline"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Свернуть" : "Изменить данные"}
          </button>
        </div>
      )}
      {compact ? (
        <div className="tp-checkout">
          <strong>{input.goal}</strong>
          <div title={input.worktree?.path}>{input.worktree?.branch}</div>
          {!!input.criteria.length && <div className="tp-criteria">{input.criteria.join("\n")}</div>}
          <small>
            Автор · {selected?.displayTitle}
            {task && " · Координатор " + coordinatorThread?.displayTitle}
          </small>
        </div>
      ) : (
        <div className="pc-stack" onChange={() => setExpanded(true)}>
          <div className="pc-flex pc-fields">
            <label>
              {task && !asAuthor ? "Координатор" : "Тред автора"}
              <select
                name="thread"
                required
                value={thread}
                onChange={(e) => {
                  setThread(e.target.value);
                  setAuthor("new");
                  setRole(undefined);
                  if (rerun) context.changeAuthor();
                  else context.reset();
                }}
              >
                <option value="">Выберите тред</option>
                {thread && !threads.some((t) => t.id === thread) && <option value={thread}>{thread}</option>}
                {options}
              </select>
            </label>
            <label>
              Задача
              <input
                required
                name="key"
                value={context.key}
                onChange={(e) => context.selectKey(e.target.value)}
                placeholder="Ключ задачи или ветка"
              />
            </label>
          </div>
          {context.keys.length > 1 && (
            <div className="pc-flex">
              <span className="pc-sub">Задачи треда</span>
              {context.keys.map((k) => (
                <button
                  type="button"
                  className="pc-outline"
                  aria-pressed={context.key === k}
                  key={k}
                  onClick={() => context.selectKey(k)}
                >
                  {k}
                </button>
              ))}
            </div>
          )}
          {context.loading && <span className="pc-sub">Проверяю ворктри автора…</span>}
          {context.tree && (
            <div className="tp-checkout">
              <label className="tp-check">
                <input
                  type="checkbox"
                  disabled={!context.tree.branch}
                  checked={context.checked}
                  onChange={(e) => context.setReuse(e.target.checked)}
                />
                Использовать ворктри автора
              </label>
              <strong>{context.tree.branch ?? "Detached HEAD"}</strong>
              <div className="pc-sub">{context.tree.path}</div>
              {!context.tree.branch && (
                <span className="pc-sub">Ветка не выбрана. Проверьте окружение автора.</span>
              )}
              {context.mismatch && (
                <span role="alert">Ключ в ветке отличается от задачи. Проверьте выбор.</span>
              )}
            </div>
          )}
          {context.unavailable && (
            <span className="pc-sub">Workspace Tools недоступен. Автор проверит окружение при запуске.</span>
          )}
          <label>
            Цель
            <input required {...goal} placeholder="Цель и ожидаемый результат" />
          </label>
          {task && (
            <label>
              Критерии приёмки
              <textarea required {...criteria} placeholder="Критерии приёмки, по одному на строку" />
            </label>
          )}
          {task && (
            <div className="pc-flex pc-fields">
              <label>
                Роль текущего треда
                <select
                  value={asAuthor ? "author" : "coordinator"}
                  onChange={(e) => {
                    setRole(e.target.value === "author");
                    context.changeAuthor();
                  }}
                >
                  <option value="coordinator">Координатор</option>
                  <option value="author">Автор</option>
                </select>
              </label>
              {!asAuthor && (
                <label>
                  Автор
                  <select
                    name="author"
                    value={author}
                    onChange={(e) => {
                      setAuthor(e.target.value);
                      setRole(false);
                      context.changeAuthor();
                    }}
                  >
                    <option value="new">Создать отдельный тред автора</option>
                    {participants}
                  </select>
                </label>
              )}
              {asAuthor && (
                <label>
                  Отдельный координатор
                  <select required {...context.field("coordinator", parent?.id)}>
                    <option value="">Выбрать тред…</option>
                    {participants}
                  </select>
                </label>
              )}
            </div>
          )}
        </div>
      )}
      <details className="pc-advanced" open={rerun ? true : undefined}>
        <summary>
          Только для этого запуска · этапов {invalidRange ? "—" : remaining.length}
          {start > 0 && " · с шага «" + stages[start].title + "»"}
          {end && !invalidRange && " · по «" + stages[stopIndex].title + "»"}
          {route || points.length || notes ? " · изменено" : ""}
        </summary>
        <div className="pc-stack">
          <div className="pc-flex pc-fields">
            {(stages.length > 1 || invalidStart) && (
              <label>
                Начать с шага
                <select
                  value={invalidStart ? "invalid" : start ? startAt : ""}
                  onChange={(e) => setStartAt(e.target.value)}
                >
                  {invalidStart && (
                    <option value="invalid" disabled>
                      Выберите шаг
                    </option>
                  )}
                  {choices.map((s, i) => (
                    <option key={s.id} value={i ? s.id : ""}>
                      {i + 1}. {s.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(stages.length > 1 || !!end) && (
              <label>
                Закончить после
                <select
                  value={end && stopIndex < 0 ? "invalid" : end}
                  onChange={(e) => setEnd(e.target.value)}
                >
                  <option value="">До конца сценария</option>
                  {end && stopIndex < 0 && (
                    <option value="invalid" disabled>
                      Выберите шаг
                    </option>
                  )}
                  {stages.map((s, i) => (
                    <option key={s.id} value={s.id} disabled={i < start}>
                      {i + 1}. {s.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {start > 0 && (
            <small>
              Предыдущие шаги не выполнятся и не попадут в прогресс.
              {stages.slice(0, start).some((s) => op(s.id) === "setup") &&
                " Подготовка окружения и регистрация Work пропущены."}
            </small>
          )}
          {choices.length < stages.length && task && stop === "local" && (
            <small>Для работы с готовым планом выберите MR Cycle.</small>
          )}
          <p className="pc-sub">Изменения поручений и паузы действуют только в этом запуске.</p>
          <label>
            Закреплённые вводные
            <textarea maxLength={4000} value={notes} onChange={(e) => note(e.target.value)} />
          </label>
          {stop !== "local" && !invalidRange && (
            <small>Затем можно продолжить по отдельному поручению.</small>
          )}
          <RouteEditor
            key={startAt}
            locked={Math.max(0, start)}
            launch={{ ...input, route: recipe }}
            value={recipe}
            change={edit}
            endAt={end || undefined}
            stops={input.breakpoints}
            setStops={stops}
          />
          <button type="button" onClick={resetOverrides}>
            Сбросить разовые изменения
          </button>
        </div>
      </details>
      <details className="pc-advanced" open={rerun ? true : undefined}>
        <summary>Дополнительные параметры</summary>
        <div className="pc-stack">
          {!task && (
            <textarea
              {...context.field("criteria", context.criteria)}
              placeholder="Критерии приёмки, по одному на строку"
            />
          )}
          <textarea
            {...context.field("sources", context.sources)}
            placeholder="План, спецификация и другие источники, по одному на строку"
          />
          <input {...context.field("baseline", context.baseline)} placeholder="Базовая ветка / SHA" />
          {setup && (
            <input
              aria-label="Корень Companion"
              {...companion}
              placeholder="Путь к каноническому Companion, если используется"
            />
          )}
          <textarea {...context.field("decisions")} placeholder="Согласованные решения и открытые вопросы" />
          {rerun?.previousScope && (
            <p className="pc-sub">Прежние границы работ (для справки) · {rerun.previousScope}</p>
          )}
          <textarea
            maxLength={2000}
            {...context.field("scope")}
            placeholder="Область работ, разрешения и запреты"
          />
        </div>
      </details>
      {setup && !companion.value.trim() && (
        <small>
          Регистрация Work отключена. Чтобы включить её, укажите корень Companion в дополнительных параметрах.
        </small>
      )}
      {setup && companion.value.trim() && (
        <p className="pc-sub">
          При старте автор сохранит реестр и документы задачи локальным коммитом в main Companion. Чтобы
          отключить Companion для этого запуска, очистите путь в дополнительных параметрах.
        </p>
      )}
      <p className="pc-sub">
        {!task && base.base === "custom"
          ? "Выполняются только поручения этого режима."
          : !task
            ? "Запуск по согласованному плану."
            : "План требует отдельного согласования."}{" "}
        При совпадении ключа откроется текущая задача.
      </p>
      {invalidRange && (
        <div role="alert">Проверьте начало и конец диапазона в разделе «Только для этого запуска».</div>
      )}
      {error && <div role="alert">{error}</div>}
      <div className="pc-flex">
        <button disabled={busy || context.loading || invalidRange} className="pc-primary">
          {task && !asAuthor && author === "new" ? "Создать автора и запустить" : "Запустить или открыть"}
        </button>
        <button type="button" onClick={cancel}>
          Отмена
        </button>
      </div>
    </form>
  );
}

function Editor(props: EditorProps & { profile?: SettingsData }) {
  const { profile, threadId, row, work } = props;
  const [choice, setMode] = useState<string>();
  const mode =
    choice ?? props.mode ?? (threadId ? (profile?.defaultId ?? profile?.mode ?? "task") : "thread");
  const presets = profile ? otherModes(profile) : [];
  const preset = presets.find((x) => x.id === mode);
  const missing = profile && mode !== "thread" && mode !== "cycle" && mode !== "task" && !preset;
  return (
    <div className="pc pc-stack">
      <label>
        Режим
        <select value={mode} onChange={(e) => setMode(e.target.value)}>
          {missing && (
            <option value={mode} disabled>
              Режим удалён
            </option>
          )}
          {!threadId && <option value="thread">Просто тред</option>}
          <option value="task">Task Pipeline</option>
          <option value="cycle">MR Cycle</option>
          {presets.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      {mode === "thread" ? (
        <ThreadForm {...props} />
      ) : missing ? (
        <p role="alert">Режим удалён. Выберите другой.</p>
      ) : profile ? (
        <Launch
          key={mode}
          {...props}
          preset={preset}
          profile={{
            ...profile,
            mode: mode === "task" || preset?.base === "task" ? "task" : "cycle",
          }}
        />
      ) : (
        <p>Загружаю профиль…</p>
      )}
      {work && !row && <button onClick={props.register}>Зарегистрировать в Companion…</button>}
    </div>
  );
}

export function useFeed() {
  const config = { contract: rpcContract, input: null };
  const query = experimental_useRpcQuery({ ...config, method: "runs" });
  const pins = experimental_useRpcQuery({ ...config, method: "pins" });
  return {
    cards: query.data ?? [],
    runs: (query.data ?? []).map((r) => ({ ...r, step: op(r.step), continuable: !!nextStops(r).length })),
    pins: pins.data ?? [],
    error: (query.error || pins.error)?.message,
    refresh: () => Promise.all([query.refetch(), pins.refetch()]),
  };
}

export function useBoardBadge() {
  return useAttention(useFeed());
}

function RepeatLaunch({ id, profile }: { id: string; profile?: SettingsData }) {
  const nav = useBbNavigate();
  const { data, error } = experimental_useRpcQuery({
    contract: rpcContract,
    method: "rerunDraft",
    input: { id },
  });
  const cancel = () => nav.toPluginPanel("pipeline", { subPath: "run/" + id, replace: true });
  const mode = profile && data && catalog(profile).find((m) => m.id === data.modeId);
  if (error || (profile && data && !mode))
    return (
      <div className="pc pc-stack">
        <p role="alert">{error?.message ?? "Режим удалён. Выберите другой в новом запуске."}</p>
        <button onClick={cancel}>Назад</button>
      </div>
    );
  if (!profile || !mode || !data) return <p>Загружаю вводные…</p>;
  return (
    <div className="pc pc-stack">
      <Launch
        key={id}
        rerun={data}
        preset={mode}
        threadId={data.author}
        profile={{ ...profile, mode: mode.base === "task" ? "task" : "cycle", stop: data.stop }}
        cancel={cancel}
        done={(run) => nav.toPluginPanel("pipeline", { subPath: "run/" + run, replace: true })}
      />
    </div>
  );
}

export function Board({ subPath }: { subPath: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const feed = useFeed();
  const profile = experimental_useRpcQuery({ contract: rpcContract, input: null, method: "profile" });
  const [drafts] = useState(() => new Map<string, string>());
  if (subPath.startsWith("rerun/"))
    return profile.error ? (
      <p role="alert">{profile.error.message}</p>
    ) : (
      <RepeatLaunch id={subPath.slice(6)} profile={profile.data} />
    );
  const runs = feed.cards;
  const completed = runs.filter((r) => !isActive(r));
  const queue = runs.filter((r) => isActive(r) && r.kind === "review").sort(reviewOrder);
  let waiting = 0;
  const tools: BoardTools = {
    ...feed,
    queue: new Map(
      queue.map((r) => {
        const state = r.paused ? "Пауза" : r.pending ? "На ревью" : "№ " + ++waiting + " в очереди";
        return [r.id, [state, r.label, "раунд " + r.round].join(" · ")];
      }),
    ),
    historyCount: completed.length,
    history: (query) => {
      const shown = completed.filter((r) =>
        [r.request.key, r.request.goal, r.label, r.lastSummary].join(" ").toLowerCase().includes(query),
      );
      return (
        <div className="pc pc-stack">
          {!shown.length && <p>{query ? "Нет запусков по запросу" : "Нет завершённых запусков"}</p>}
          {shown.map((run) => (
            <TaskCard key={run.id} run={run} />
          ))}
        </div>
      );
    },
    error: feed.error || profile.error?.message,
    change: (id, action) => rpc.call("change", { id, action }),
    remove: (threadId) => rpc.call("pin", { action: "remove", threadId }),
    editor: (props) => (
      <Editor key={JSON.stringify([props.threadId, props.mode])} {...props} profile={profile.data} />
    ),
    decision: (id, open) => {
      const run = runs.find((r) => r.id === id);
      if (!run) return null;
      return run.decision && !run.decision.file ? (
        <button className="tp-decision" onClick={open}>
          Открыть результат
        </button>
      ) : (
        <BoardDecision key={run.id + ":" + run.updated} run={run} />
      );
    },
    card: (id) => {
      const run = runs.find((r) => r.id === id);
      return run ? <TaskCard key={run.id} run={run} drafts={drafts} expanded /> : null;
    },
  };
  return <TaskPanel subPath={subPath} tools={tools} />;
}
