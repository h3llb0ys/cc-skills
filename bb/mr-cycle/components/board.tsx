import { useState } from "react";
import { experimental_useRpcQuery, experimental_useSidebarThreads, useRpc } from "@get-bb/plugin-sdk/app";
import { rpcContract } from "../contract";
import {
  catalog,
  otherModes,
  configuredMode,
  jsonData,
  launchSchema,
  nextStops,
  isActive,
  isDocument,
  reviewOrder,
  type SettingsData,
  type Role,
} from "../pipeline";
import { useAttention } from "../../shared-ui/tasks/task-hooks";
import { TaskPanel } from "../../shared-ui/tasks/task-board";
import type { EditorProps, BoardTools } from "../../shared-ui/tasks/board-tools";
import { ThreadForm } from "./thread-form";
import { TaskCard } from "./task-card";
import { RouteEditor } from "./route-editor";
import { op, hasTask, expand, type Recipe, type Template, validateRoute } from "../routes";
import { useLaunchContext } from "./launch-context";
import { Stop, Model } from "./settings";

export function Launch({
  profile,
  preset,
  threadId,
  row,
  work,
  done,
  cancel,
}: Omit<EditorProps, "register"> & { profile: SettingsData; preset?: Template }) {
  const { threads } = experimental_useSidebarThreads();
  const rpc = useRpc<typeof rpcContract>();
  const [thread, setThread] = useState(threadId ?? "");
  const [role, setRole] = useState<boolean>();
  const [author, setAuthor] = useState("new");
  const { mode } = profile;
  const [route, edit] = useState<Recipe>();
  const [notes, note] = useState("");
  const [points, stops] = useState<string[]>([]);
  const [models, setModels] = useState<Partial<Record<"author" | "reviewer" | "coordinator", Role>>>({});
  const base = preset ? expand(preset, catalog(profile)) : configuredMode(profile, mode);

  const [stop, setStop] = useState(profile.stop);
  const stages = (route ?? base).stages;
  const queuedReview = stages.some((s) => s.role === "reviewer" || isDocument(s.id));
  const stopIndex = mode === "task" ? stages.findIndex((s) => s.id === stop) : -1;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selected = threads.find((t) => t.id === thread);
  const available = threads.filter((t) => !t.isArchived && !t.isHidden);
  const parent = available.find(
    (t) => t.id === selected?.parentThreadId && t.projectId === selected.projectId,
  );
  const task = hasTask(base);
  const authorId = !task || role !== false ? thread : author;
  const context = useLaunchContext(
    { row, work, threadId: thread },
    selected?.projectId,
    authorId,
    selected?.displayTitle ?? "",
    resetOverrides,
  );
  const asAuthor = task && (role ?? !!(parent || context.tree));
  const companion = context.field(
    "companion",
    context.task && work ? work.root : row ? "" : profile.companion,
  );
  function resetOverrides() {
    stops([]);
    edit(undefined);
    note("");
    setModels({});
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
  return (
    <form
      className="pc-card pc-stack pc-launch"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy || context.loading) return;
        const form = new FormData(e.currentTarget);
        const field = (k: string) => String(form.get(k) ?? "").trim();
        const lines = (k: string) =>
          field(k)
            .split("\n")
            .map((x) => x.trim())
            .filter(Boolean);
        setBusy(true);
        try {
          if (route) validateRoute(route);
          const request = launchSchema.parse({
            ...(preset && { modeId: preset.id }),
            ...(route && { route }),
            ...(notes && { notes }),
            ...(points.length && { breakpoints: points }),
            ...(Object.keys(models).length && { ...models, replaceRoles: true }),
            mode,
            key: field("key"),
            goal: field("goal"),
            criteria: lines("criteria"),
            sources: lines("sources"),
            scope: field("scope") || undefined,
            decisions: field("decisions") || undefined,
            baseline: field("baseline") || undefined,
            companion: task ? companion.value.trim() : undefined,
            worktree: context.checked ? context.tree : undefined,
            stop,
            authorThread: task && asAuthor ? thread : field("author") || undefined,
            reviewerThread: field("reviewer") || undefined,
          });
          const origin =
            context.task && work
              ? { scope: work.scope, taskId: context.task.id }
              : row?.pin?.threadId === thread
                ? { threadId: thread }
                : undefined;
          const coordinator = task && asAuthor ? field("coordinator") : thread;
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
        <h3>Новый запуск</h3>
        <span className="pc-sub">Без коммитов в сервис и публикации</span>
      </div>
      <div className="pc-flex pc-fields">
        {mode === "task" && (
          <label>
            Точка остановки
            <Stop value={stop} change={setStop} />
          </label>
        )}
      </div>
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
              context.reset();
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
          {context.mismatch && <span role="alert">Ключ в ветке отличается от задачи. Проверьте выбор.</span>}
        </div>
      )}
      {context.unavailable && (
        <span className="pc-sub">Workspace Tools недоступен. Автор проверит окружение при запуске.</span>
      )}
      <label>
        Цель
        <input required {...context.field("goal", context.goal)} placeholder="Цель и ожидаемый результат" />
      </label>
      {task && (
        <label>
          Критерии приёмки
          <textarea
            required
            {...context.field("criteria", context.criteria)}
            placeholder="Критерии приёмки, по одному на строку"
          />
        </label>
      )}
      {task && (
        <div className="pc-stack">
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
      <details className="pc-advanced">
        <summary>
          Только для этого запуска · этапов{" "}
          {stopIndex < 0 ? stages.length : stopIndex + 1 + " из " + stages.length}
          {route || points.length || notes || Object.values(models).some(Boolean) ? " · изменено" : ""}
        </summary>
        <div className="pc-stack">
          <p className="pc-sub">
            Настройки режима сохранятся. Можно изменить поручения и назначить паузу перед любым будущим
            этапом.
          </p>
          <label>
            Закреплённые вводные
            <textarea maxLength={4000} value={notes} onChange={(e) => note(e.target.value)} />
          </label>
          {stopIndex >= 0 && (
            <p className="pc-sub">
              После этапа «{stages[stopIndex].title}» запуск остановится. Поздние шаги сохранятся для
              продолжения.
            </p>
          )}
          <RouteEditor value={route ?? base} change={edit} stops={points} setStops={stops} />
          <details className="pc-advanced">
            <summary>Модели и усилие</summary>
            {(["author", "reviewer", "coordinator"] as const).map((role, i) => (
              <Model
                key={role}
                title={["Автор", "Ревьюер", "Координатор"][i]}
                role={models[role] ?? profile[role]}
                update={(v) => setModels({ ...models, [role]: v })}
              />
            ))}
          </details>
          <button type="button" onClick={resetOverrides}>
            Сбросить разовые изменения
          </button>
        </div>
      </details>
      <details className="pc-advanced">
        <summary>Дополнительные параметры</summary>
        <div className="pc-stack">
          <div className="pc-flex pc-fields">
            {task && !asAuthor && (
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
            {queuedReview && (
              <label>
                Общий ревьюер
                <select key={thread} name="reviewer">
                  <option value="">Переиспользовать выделенный или создать</option>
                  {participants}
                </select>
              </label>
            )}
          </div>
          {queuedReview && <p className="pc-sub">Для документов и этапов с исполнителем «Ревьюер».</p>}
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
          {task && (
            <input
              aria-label="Корень Companion"
              {...companion}
              placeholder="Путь к каноническому Companion, если используется"
            />
          )}
          <textarea {...context.field("decisions")} placeholder="Согласованные решения и открытые вопросы" />
          <textarea {...context.field("scope")} placeholder="Область работ, разрешения и запреты" />
        </div>
      </details>
      {task && companion.value.trim() && (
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
      {error && <div role="alert">{error}</div>}
      <div className="pc-flex">
        <button disabled={busy || context.loading} className="pc-primary">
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
  return (
    <div className="pc pc-stack">
      <div className="cb-modes tp-modes">
        {!threadId && (
          <button aria-pressed={mode === "thread"} onClick={() => setMode("thread")}>
            Просто тред
          </button>
        )}
        <button aria-pressed={mode === "task"} onClick={() => setMode("task")}>
          Task Pipeline
        </button>
        <button aria-pressed={mode === "cycle"} onClick={() => setMode("cycle")}>
          MR Cycle
        </button>
        {!!presets.length && (
          <select aria-label="Свой режим" value={preset?.id ?? ""} onChange={(e) => setMode(e.target.value)}>
            <option value="" disabled>
              Другие режимы…
            </option>
            {presets.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        )}
      </div>
      {mode === "thread" ? (
        <ThreadForm {...props} />
      ) : profile && mode !== "cycle" && mode !== "task" && !preset ? (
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

export function Board({ subPath }: { subPath: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const feed = useFeed();
  const profile = experimental_useRpcQuery({ contract: rpcContract, input: null, method: "profile" });
  const [drafts] = useState(() => new Map<string, string>());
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
    card: (id) => {
      const run = runs.find((r) => r.id === id);
      return run ? <TaskCard key={run.id} run={run} drafts={drafts} expanded /> : null;
    },
  };
  return <TaskPanel subPath={subPath} tools={tools} />;
}
