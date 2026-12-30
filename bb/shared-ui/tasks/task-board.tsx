import * as Tooltip from "@radix-ui/react-tooltip";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Focus,
  History,
  Settings2,
  MessageSquareCheck,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  experimental_useRpcMutation as useMutation,
  experimental_copyToClipboard,
  useBbContext,
  useBbNavigate,
  useSdk,
  useSidebarSplitLayout,
} from "@get-bb/plugin-sdk/app";
import { work } from "../../companion/board/contract";
import { sources } from "./task-integrations";
import { useBoard, useLive, type BoardModel, type Row } from "./task-hooks";
import { rowAt } from "./board-feed";
import { useTaskSolo } from "./use-solo";
import { useFavorites } from "./preferences";
import { pinnedKey, taskSections } from "./task-board-model";
import type { BoardData } from "../../companion/board/task-contract";
import { ToolButton } from "./tool-button";
import { boardPanel, type BoardTools } from "./board-tools";
import { TaskRow, type Detail } from "./task-row";
import { TaskAddForm, type AddSeed } from "./task-add-form";
import "./task-board.css";
const tabs = ["Все", "Ждут тебя", "К закрытию", "Запуски", "Очередь ревью", "История"];
const empty: BoardData = {
  project: "",
  root: "",
  scope: "pipeline",
  tasks: [],
  threads: [],
  bindings: {},
  projects: [],
  account: "",
  closing: [],
  results: [],
  resultThread: "",
};
type CloseNotice = {
  thread?: string;
  state: "sending" | "sent" | "queued" | "idle" | "error";
  error?: string;
};

type View = {
  filter: number;
  query: string;
  collapsed: string[];
  expanded?: string;
  top?: string;
  offset?: number;
};
const views = new Map<string, View>();
const toggle = (list: string[], key: string) =>
  list.includes(key) ? list.filter(x => x !== key) : [...list, key];

export function TaskContext({ threadId, panel = "tasks" }: { threadId: string; panel?: string }) {
  const { data, rows: live } = useLive();
  const nav = useBbNavigate();
  if (!data) return null;
  const rows = live.filter(r => r.related.some(thread => thread.id === threadId)).map(r => r.task);
  return rows.length ? (
    <div className="cb-context">
      {rows.map(t => (
        <button key={t.id} onClick={() => nav.toPluginPanel(panel, { subPath: data.scope + "/" + t.id })}>
          <b>
            {t.key} · {t.title}
          </b>
          {t.next && <small>{t.next}</small>}
        </button>
      ))}
    </div>
  ) : null;
}

export function TaskPanel({ subPath, tools }: { subPath: string; tools?: BoardTools }) {
  const model = useBoard(tools);
  if (!model.data && !tools)
    return (
      <div className="cb-empty">
        {model.query.error?.message || "Читаю задачи…"}
        {model.query.error && <button onClick={() => void model.query.refetch()}>Повторить</button>}
      </div>
    );
  return (
    <Tooltip.Provider delayDuration={260}>
      <Board
        key={model.data?.scope ?? empty.scope}
        tools={tools}
        model={model}
        data={model.data ?? empty}
        subPath={subPath}
      />
    </Tooltip.Provider>
  );
}

function Board({
  model,
  data,
  subPath,
  tools,
}: {
  tools?: BoardTools;
  model: BoardModel;
  data: BoardData;
  subPath: string;
}) {
  const { scope } = data;
  const viewKey = tools ? "pipeline/" + scope : scope;
  const panel = tools ? boardPanel.id : "tasks";
  const [detail, setDetail] = useState<Detail>("task");
  const [editor, edit] = useState(false);
  const launch = tools && /^(new|task|cycle)\/(thr_[^/]+)$/.exec(subPath);
  const launchThread = launch?.[2] ?? "";
  const mode = launch?.[1];
  const { rows } = model;
  const { favorite, toggleFavorite } = useFavorites(scope);
  const nav = useBbNavigate();
  const getPreview = useMutation({ ...work, method: "tasks_preview" });
  const { threadId: activeThread } = useBbContext();
  const sdk = useSdk();
  const change = useMutation({ ...work, method: "tasks_action" });
  const layout = useSidebarSplitLayout();
  const chat = layout?.panes.find(p => p.isFocused)?.threadId ?? activeThread;
  const [notices, setNotices] = useState<Record<string, CloseNotice>>({});
  const chats = model.sidebar.threads;
  useEffect(() => {
    const updates: Record<string, CloseNotice> = {};
    let refresh = false;
    for (const [id, notice] of Object.entries(notices)) {
      if (notice.state !== "sent" && notice.state !== "queued") continue;
      const t = chats.find(t => t.id === notice.thread);
      if (!t) continue;
      if (notice.state === "queued" && t.queuedWork === "waiting") continue;
      if (t.status === "error" || (notice.state === "queued" && t.queuedWork === "failed")) {
        updates[id] = { ...notice, state: "error", error: "Ошибка в чате. Проверь поручение перед повтором." };
      } else if (t.status === "idle") {
        updates[id] = { ...notice, state: "idle" };
        refresh = true;
      } else if (notice.state === "queued") {
        updates[id] = { ...notice, state: "sent" };
      }
    }
    if (Object.keys(updates).length) setNotices(prev => ({ ...prev, ...updates }));
    if (refresh) void model.query.refetch();
  }, [chats]);
  function closing(id: string) {
    const state = notices[id]?.state;
    return data.closing.includes(id) || state === "sent" || state === "queued";
  }
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<View>(() => views.get(viewKey) ?? { filter: 0, query: "", collapsed: [] });
  const update = (patch: Partial<View>) => setView(prev => ({ ...prev, ...patch }));
  const [searching, setSearching] = useState(!!view.query);
  const [selected, select] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [hiddenResults, hideResults] = useState<string[]>([]);
  const [recent, setRecent] = useState<string>();
  const [menu, setMenu] = useState<string>();
  const [adding, setAdding] = useState<AddSeed>();
  function showAdd(seed: AddSeed) {
    setMenu(undefined);
    edit(false);
    update({ expanded: undefined });
    setAdding(seed);
    if (!seed.taskId) list.current?.scrollTo(0, 0);
  }
  const fromThread = subPath.startsWith("add/") ? subPath.slice(4) : "";
  useLayoutEffect(() => {
    setMenu(undefined);
    setAdding(fromThread ? { threadId: fromThread } : undefined);
    edit(!!launchThread);
    if (launchThread || fromThread) update({ expanded: undefined });
  }, [subPath]);
  function hideAdd() {
    setAdding(undefined);
    edit(false);
    if (fromThread || launchThread) nav.toPluginPanel(panel, { replace: true });
  }
  useLayoutEffect(() => {
    list.current?.querySelector(".cb-actions-menu")?.scrollIntoView({ block: "nearest" });
    if (menu === "solo") list.current?.querySelector<HTMLButtonElement>(".cb-solo-picker button")?.focus();
  }, [menu]);
  const { available: soloAvailable, focused, taskOwner, canFocus, toggle: focus, stop } = useTaskSolo(model);
  const openFolder = useMutation({ pluginId: "open-in-workspace", contract: sources, method: "open" });
  const expanded = rowAt(rows, view.expanded);
  const soloLabel = focused?.temporary
    ? focused.task.key || focused.task.title
    : (focused?.task.id ?? taskOwner?.slice(scope.length + 1));
  const soloOptions = menu === "solo" ? rows.filter(canFocus) : [];
  const history = !!tools && view.filter === 5;
  const attention = rows.filter(r => r.live.reason);
  const signals = attention.flatMap(r => r.live.signals);
  const previous = useRef(signals);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (!view.collapsed.includes("") || !signals.length) setFresh(false);
    else if (signals.some(id => !previous.current.includes(id))) setFresh(true);
    previous.current = signals;
  }, [view.collapsed.includes(""), signals.join("|")]);
  let target = subPath;
  try {
    target = decodeURIComponent(subPath);
  } catch {
    // Invalid panel URLs should still show the board.
  }
  const threadId = target.startsWith("thread/") ? target.slice(7) : "";
  const fromRun = target.startsWith("run/");
  const peek = threadId
    ? (rowAt(rows, "thread:" + threadId) ?? rows.find(r => r.ids.includes(threadId)))
    : fromRun
      ? rowAt(rows, "pipeline:" + target.slice(4))
      : target.startsWith(scope + "/")
        ? rowAt(rows, target.slice(scope.length + 1))
        : undefined;
  useLayoutEffect(() => {
    if (expanded && expanded.task.id !== view.expanded)
      update({
        expanded: expanded.task.id,
        collapsed: view.collapsed.filter(key => key !== expanded.task.project),
      });
  }, [expanded?.task.id]);
  const query = view.query.trim().toLowerCase();
  const running = rows.filter(r => r.run);
  const byRun = new Map(running.map(r => [r.run!.id, r]));
  const queue = Array.from(tools?.queue.keys() ?? []).flatMap(id => byRun.get(id) ?? []);
  const lists = [rows, attention, rows.filter(r => r.ready), running, queue];
  useEffect(() => {
    if (view.filter === 4 && !queue.length) update({ filter: 3 });
  }, [view.filter, queue.length]);
  useEffect(() => {
    if (!peek) return;
    setDetail(fromRun ? "run" : "task");
    setSearching(false);
    update({ filter: 0, query: "", collapsed: [], expanded: peek.task.id });
  }, [target, !!peek]);
  const visible = (lists[view.filter] ?? []).filter(r => r.search.includes(query));
  const sections =
    view.filter === 4 && visible.length
      ? new Map([["Очередь ревью", visible]])
      : taskSections(visible, !view.filter && !query, view.filter === 0 ? favorite : undefined);
  function show(row: Row, mode: Detail) {
    hideAdd();
    const id = row.task.id;
    setDetail(mode);
    update({ expanded: detail === mode && expanded === row ? undefined : id });
  }
  function done(id: string, kind: "thread" | "run" = "run") {
    edit(false);
    nav.toPluginPanel(panel, { subPath: kind + "/" + id, replace: true });
  }
  const launchRow = launchThread ? rows.filter(r => r.ids.includes(launchThread)) : [];
  const selectedRow = launchRow.length === 1 ? launchRow[0] : undefined;
  const register = (row: Row) =>
    showAdd({
      threadId: row.launchThread,
      title: row.task.key || row.ticket?.text || row.task.title,
    });
  const foldable = [...sections.keys()];
  const collapsed = (key: string) => view.collapsed.includes(key);
  const expandAll = foldable.length > 0 && foldable.every(collapsed);
  const foldLabel = expandAll ? "Развернуть все" : "Свернуть все";
  function toggleProjects() {
    const hidden = view.collapsed.filter(p => !foldable.includes(p));
    update({ collapsed: expandAll ? hidden : hidden.concat(foldable) });
  }
  const ordered = [...sections].flatMap(([key, group]) => (collapsed(key) ? [] : group));
  const candidates = ordered.filter(r => !r.blocked && !closing(r.task.id));
  const cursor = expanded ? ordered.indexOf(expanded) : -1;
  function step(delta: number) {
    const next = ordered[cursor + delta];
    if (!next || cursor < 0) return;
    setDetail(next.run || next.last ? "run" : "task");
    update({ expanded: next.task.id });
    list.current?.focus({ preventScroll: true });
  }
  const chosen = candidates.filter(r => selected.includes(r.task.id));
  const waiting = attention.find(r => r.live.primary !== recent);
  const canAdvance = recent && !attention.some(r => r.live.primary === recent) && waiting;
  const open = (id: string) => {
    if (attention.some(r => r.live.primary === id)) setRecent(id);
    nav.toThread(id, { split: true });
  };
  async function act(fn: () => Promise<unknown>) {
    if (busy) return;
    setMessage("");
    setBusy(true);
    try {
      await fn();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  function copy(text: string) {
    void act(async () => {
      if (!(await experimental_copyToClipboard({ text })))
        throw Error("Не удалось скопировать в буфер обмена");
    });
  }
  function preview(id: string, file: string) {
    void act(async () => {
      const environmentId = model.workThreads.find(
        t => !t.isArchived && t.environment?.path === data.root && t.environment.id,
      )?.environment?.id;
      const path = "Work/" + id + "/" + file;
      if (
        environmentId &&
        nav.experimental_openFilePreview({
          target: { kind: "workspace", environmentId, path },
          location: null,
        })
      )
        return;
      const host = await getPreview.mutate({ scope, id, file });
      if (!host || !nav.experimental_openFilePreview({ target: { kind: "host", ...host }, location: null }))
        setMessage("Открой в Companion · " + path);
    });
  }
  function closeTasks(tasks: Row[], thread = chat) {
    setMenu(undefined);
    const ids = tasks.map(row => row.task.id);
    function notify(state: CloseNotice["state"], error?: string) {
      const notice = { thread: thread ?? undefined, state, error };
      setNotices(prev => ({ ...prev, ...Object.fromEntries(ids.map(id => [id, notice])) }));
    }
    if (!thread && tasks.length === 1) {
      const row = tasks[0];
      const author = (row.run ?? row.last)?.author;
      if (author && !row.conflict && row.ids.includes(author) &&
          row.related.some(t => t.id === author && !t.isArchived && !t.isHidden)) thread = author;
    }
    if (!thread) return notify("error", "Открой чат для закрытия задачи.");
    const text = [
      `Закрой в Companion (${data.root}) ${ids.length === 1 ? "задачу" : "задачи"} ${ids.join(", ")}.`,
      "Обнови документы Work и реестр. Закоммить только эти изменения в локальный main Companion по его правилам.",
      "Без push, изменений сервисов, Jira и GitLab. Сообщи результат и SHA коммита.",
    ].join(" ");
    void act(async () => {
      notify("sending");
      try {
        const { delivery } = await sdk.threads.send({
          threadId: thread,
          mode: "queue-if-active",
          input: [{ type: "text", mentions: [], text }],
        });
        notify(delivery);
        select(prev => prev.filter(id => !ids.includes(id)));
      } catch (error) {
        notify("error", error instanceof Error ? error.message : String(error));
      }
    });
  }
  function closeNotice(row: Row) {
    const notice = notices[row.task.id];
    if (!notice) return null;
    const { state, thread, error } = notice;
    const target = thread ?? chat ?? row.launchThread;
    const recipient = chats.find(t => t.id === target);
    const title = recipient?.displayTitle || target;
    const label = {
      sending: "Отправляю…",
      queued: "В очереди чата",
      sent: recipient?.status === "active" ? "Закрывается…" : "Отправлено в чат",
      idle: "Чат завершил ход. Проверь результат.",
      error,
    }[state];
    return (
      <div className="cb-notice cb-close" role={error ? "alert" : "status"}>
        <span>{label}</span>
        {thread && <button title={thread} onClick={() => open(thread)}>{title}</button>}
        {error && target && (
          <button disabled={busy || !!row.blocked || closing(row.task.id)} onClick={() => closeTasks([row], target)}>
            {thread ? "Повторить" : "Отправить в " + title}
          </button>
        )}
        {state !== "sending" && (
          <ToolButton icon={X} label="Скрыть статус закрытия" onClick={() => setNotices(prev => {
            const next = { ...prev };
            delete next[row.task.id];
            return next;
          })} />
        )}
      </div>
    );
  }
  const folder = (threadId: string) => void act(() => openFolder.mutate({ threadId, application: "finder" }));
  function soloTask(row: Row) {
    setMenu(undefined);
    void act(() => focus(row));
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && list.current?.contains(e.target as Node)) {
        if ((e.target as Element).closest(".cb-solo-picker"))
          list.current.querySelector<HTMLButtonElement>(".cb-solo-toggle")?.focus();
        setMenu(undefined);
      }
      if (
        e.key === "/" &&
        (e.target === document.body || list.current?.contains(e.target as Node)) &&
        !e.metaKey &&
        !e.ctrlKey &&
        !(e.target as Element)?.closest("dialog,input,textarea,select,[contenteditable=true]")
      ) {
        e.preventDefault();
        setSearching(true);
        requestAnimationFrame(() => search.current?.focus());
      }
    }
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
    };
  }, []);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const id = views.get(viewKey)?.top;
    const target = Array.from(el.querySelectorAll<HTMLElement>("[data-task]")).find(
      node => node.dataset.task === id,
    );
    if (target) el.scrollTop = target.offsetTop - (views.get(viewKey)?.offset ?? 0);
  }, [viewKey]);
  function remember() {
    const el = list.current;
    if (!el || subPath) return;
    const first = Array.from(el.querySelectorAll<HTMLElement>("[data-task]")).find(
      n => n.offsetTop + n.offsetHeight > el.scrollTop,
    );
    views.set(viewKey, {
      ...view,
      top: first?.dataset.task,
      offset: first ? first.offsetTop - el.scrollTop : 0,
    });
  }
  useLayoutEffect(remember, [view, subPath]);
  useEffect(() => {
    select(prev => prev.filter(id => candidates.some(r => r.task.id === id)));
  }, [view.filter, view.query, view.collapsed, candidates.map(r => r.task.id).join("|")]);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    if (editor || adding) el.scrollTop = 0;
    else if (expanded) {
      const row = Array.from(el.querySelectorAll<HTMLElement>("[data-task]")).find(
        n => n.dataset.task === expanded.task.id,
      );
      row?.scrollIntoView?.({ block: "nearest" });
    }
  }, [editor, adding, expanded?.task.id, detail]);
  const actions = {
    model,
    tools,
    detail,
    register,
    previous: cursor > 0 ? () => step(-1) : undefined,
    next: cursor >= 0 && cursor < ordered.length - 1 ? () => step(1) : undefined,
    change: (id: string, action: "pause" | "resume") => void act(() => tools!.change(id, action)),
    remove: (thread: string) => void act(() => tools!.remove(thread)),
    done,
    menu,
    setMenu,
    busy,
    open,
    folder,
    copy,
    preview,
    bind: (taskId: string) => showAdd({ taskId }),
    addChild: (parentId: string) => showAdd({ parentId }),
    detach: (threadId: string, id: string) =>
      void act(() => change.mutate({ action: "detach", threadId, scope, id })),
    showParent: (id: string) => nav.toPluginPanel(panel, { subPath: scope + "/" + id }),
  };
  const status = data.results.join("\n");
  return (
    <div
      ref={list}
      className={"cb-board" + (chosen.length ? " selecting" : "")}
      tabIndex={0}
      onScroll={remember}
      onKeyDown={e => {
        if (
          cursor < 0 ||
          e.altKey ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey ||
          e.defaultPrevented ||
          !e.currentTarget.contains(e.target as Node) ||
          (e.target as Element).closest(
            "dialog,input,textarea,select,summary,[contenteditable=true],.cb-popup,.pc-launch",
          )
        )
          return;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          step(e.key === "ArrowDown" ? 1 : -1);
        }
      }}
      onClick={e => {
        // Native thread submenus render in a portal but bubble through this React tree.
        if (!e.currentTarget.contains(e.target as Node)) return;
        if (!(e.target as Element).closest("[data-task-menu], [data-thread-actions], .cb-solo-toggle"))
          setMenu(undefined);
      }}
    >
      <header
        className="cb-head"
        onBlur={e => {
          if (menu === "solo" && !e.currentTarget.contains(e.relatedTarget)) setMenu(undefined);
        }}
      >
        <strong>
          <MessageSquareCheck size={19} aria-hidden="true" />
          {tools ? boardPanel.title : "Companion"}
        </strong>
        <div className="cb-tools" role="group" aria-label="Действия с задачами">
          <ToolButton
            icon={searching ? X : Search}
            label={searching ? "Закрыть поиск" : "Поиск по задачам · /"}
            aria-expanded={searching}
            onClick={() => {
              setSearching(!searching);
              if (searching) update({ query: "" });
              else requestAnimationFrame(() => search.current?.focus());
            }}
          />
          {soloAvailable && (
            <ToolButton
              icon={Focus}
              className="cb-solo-toggle"
              label={taskOwner ? "Выйти из Solo · " + soloLabel : "Solo · Выбрать задачу"}
              aria-pressed={!!taskOwner}
              aria-expanded={menu === "solo"}
              disabled={busy}
              onClick={() => (taskOwner ? void act(stop) : setMenu(menu === "solo" ? undefined : "solo"))}
            />
          )}
          <ToolButton
            icon={expandAll ? ChevronsUpDown : ChevronsDownUp}
            label={foldLabel + " проекты"}
            disabled={!foldable.length}
            onClick={toggleProjects}
          />
          {tools && nav.experimental_toSettings && (
            <ToolButton
              icon={Settings2}
              label="Настройки Task Pipeline"
              onClick={() => nav.experimental_toSettings?.()}
            />
          )}
          <ToolButton
            icon={RefreshCw}
            label="Обновить задачи, Task Pipeline, Jira и MR"
            aria-busy={model.refreshing}
            disabled={busy || model.refreshing}
            onClick={() => void act(model.refresh)}
          />
          <ToolButton
            icon={Plus}
            label="Добавить задачу"
            className="cb-add-toggle"
            aria-expanded={!!adding || editor}
            disabled={busy || (!tools && (!!data.adding || !!data.closing.length))}
            onClick={() =>
              adding || editor
                ? hideAdd()
                : tools
                  ? (update({ expanded: undefined }), edit(true))
                  : showAdd({})
            }
          />
        </div>
        {menu === "solo" && soloAvailable && !taskOwner && (
          <div className="cb-popup cb-solo-picker" role="group" aria-label="Выбрать задачу для Solo">
            <strong>Solo · Задача и сабтреды</strong>
            {!soloOptions.length && <p>Нет задач с доступными незакреплёнными тредами.</p>}
            {soloOptions.map(row => (
              <button key={row.task.id} onClick={() => soloTask(row)}>
                <code>{row.task.key}</code>
                <span>{row.task.title}</span>
              </button>
            ))}
          </div>
        )}
      </header>
      <div className="cb-layout">
        {tools && editor && (
          <aside className="cb-add">
            {tools.editor({
              mode: mode === "task" || mode === "cycle" ? mode : undefined,
              threadId: launchThread || undefined,
              row: selectedRow,
              work: model.data,
              done,
              cancel: hideAdd,
              register: () => showAdd({ threadId: launchThread || undefined }),
            })}
          </aside>
        )}
        {adding && model.data && (
          <TaskAddForm
            key={JSON.stringify(adding)}
            seed={adding}
            data={data}
            model={model}
            cancel={hideAdd}
            done={() => {
              hideAdd();
              hideResults([]);
              update({ filter: 0, query: "", collapsed: [] });
              setSearching(false);
            }}
          />
        )}
        <div className="cb-list">
          {searching && (
            <input
              className="cb-search"
              ref={search}
              type="search"
              aria-label="Поиск по задачам"
              value={view.query}
              onChange={e => update({ query: e.target.value })}
              placeholder="Ключ, !MR, название, шаг, ветка или тред…"
            />
          )}
          {tools && model.query.error && (model.query.data || fromThread) && (
            <div role="alert" className="cb-notice">
              Не удалось прочитать Work. {model.query.error.message}
            </div>
          )}
          {tools?.error && (
            <div role="alert" className="cb-notice">
              {tools.error}
            </div>
          )}
          <nav>
            {[0, 1, 3, 2, ...(tools && queue.length ? [4] : [])].map(i => (
              <button key={i} aria-pressed={view.filter === i} onClick={() => update({ filter: i })}>
                {tabs[i]}
                <small>{lists[i].length}</small>
              </button>
            ))}
            {tools && (
              <ToolButton
                icon={History}
                label={"История запусков · " + tools.historyCount}
                aria-pressed={history}
                onClick={() => update({ filter: history ? 0 : 5 })}
              />
            )}
          </nav>
          {taskOwner && (
            <div className="cb-notice focus">
              <Focus size={15} /> Solo · {soloLabel}
              <ToolButton icon={X} label="Снять фокус" onClick={() => void act(stop)} />
            </div>
          )}
          {subPath && !fromThread && !launchThread && (
            <div className="cb-notice">
              {peek
                ? (fromRun ? "Запуск · " : "Переход из треда · ") + (peek.task.key || peek.task.title)
                : "Задача закрыта или недоступна"}
              <button onClick={() => nav.toPluginPanel(panel)}>Вернуться</button>
            </div>
          )}
          {message && (
            <div role="alert" className="cb-notice">
              {message}
              <ToolButton icon={X} label="Скрыть сообщение" onClick={() => setMessage("")} />
            </div>
          )}
          {data.adding && (
            <div className="cb-notice" role="status">
              Регистрирую · {data.adding.id}
              <ToolButton
                icon={MessageSquareText}
                label="Открыть тред регистрации"
                onClick={() => open(data.adding!.threadId)}
              />
            </div>
          )}
          {status && !hiddenResults.includes(status) && (
            <div className="cb-notice" role="status">
              {status}
              <ToolButton
                icon={MessageSquareText}
                label="Открыть тред с результатом"
                onClick={() => open(data.resultThread)}
              />
              <ToolButton
                icon={X}
                label="Скрыть результат"
                onClick={() => hideResults([...hiddenResults, status])}
              />
            </div>
          )}
          {canAdvance && (
            <button className="cb-notice" onClick={() => open(waiting.live.primary!)}>
              Дальше · {waiting.task.key} →
            </button>
          )}
          {history && tools.history(query)}
          {[...sections].map(([key, group]) => (
            <section key={key} className={key ? "cb-group" : "cb-att"}>
              <button
                className="cb-toggle"
                aria-expanded={!collapsed(key)}
                onClick={() => update({ collapsed: toggle(view.collapsed, key) })}
              >
                {collapsed(key) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                {key === pinnedKey ? "Закреплено" : key || "Ждут тебя"}
                <small className={!key && fresh ? "fresh" : ""}>{group.length}</small>
                {!key && fresh && "Есть новый вопрос"}
              </button>
              {!collapsed(key) &&
                group.map(row => {
                  const { id, parent } = row.task;
                  return (
                    <TaskRow
                      key={id}
                      {...actions}
                      row={row}
                      favorite={favorite(row)}
                      toggleFavorite={() => toggleFavorite(row)}
                      lifted={!key || key === pinnedKey}
                      selected={chosen.includes(row)}
                      expanded={row === expanded}
                      closing={closing(id)}
                      closeNotice={closeNotice(row)}
                      current={!!layout?.panes.some(p => row.related.some(x => x.id === p.threadId))}
                      parentVisible={group.some(r => r.task.id === parent)}
                      focused={focused === row}
                      solo={canFocus(row) ? () => soloTask(row) : undefined}
                      toggleSelected={() => select(toggle(selected, id))}
                      close={() => closeTasks([row])}
                      queueLabel={view.filter === 4 && row.run ? tools?.queue.get(row.run.id) : undefined}
                      expand={(mode = "task") => show(row, mode)}
                    />
                  );
                })}
            </section>
          ))}
          {!history && !visible.length && (
            <div className="cb-empty">{rows.length ? "Нет задач по фильтру" : "Нет открытых задач"}</div>
          )}
          {chosen.length > 0 && (
            <footer>
              <span>Выбрано · {chosen.length}</span>
              <button disabled={busy} onClick={() => select([])}>Снять</button>
              <button
                className="cb-primary"
                disabled={busy}
                title="Отправить в текущий чат поручение о закрытии и локальном коммите в main Companion"
                onClick={() => closeTasks(chosen)}
              >
                Закрыть в Companion
              </button>
            </footer>
          )}
        </div>
      </div>
    </div>
  );
}
