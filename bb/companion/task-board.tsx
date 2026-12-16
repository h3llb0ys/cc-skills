import * as Tooltip from "@radix-ui/react-tooltip";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Focus,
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
  experimental_useRpcQuery as useQuery,
  experimental_copyToClipboard,
  useBbNavigate,
  useRpc,
  useSidebarSplitLayout,
} from "@get-bb/plugin-sdk/app";
import { contract } from "./contract";
import { sources } from "./task-integrations";
import { useBoard, useLive, type BoardModel, type Row } from "./task-hooks";
import { pipelineId, soloRoots, taskSections } from "./task-board-model";
import type { BoardData, CloseRequest } from "./task-contract";
import { ToolButton } from "./tool-button";
import { TaskRow } from "./task-row";
import { CloseBar } from "./task-close-bar";
import { TaskAddForm, type AddSeed } from "./task-add-form";
import "./task-board.css";
const tabs = ["Все", "Активные", "К закрытию"];
type View = {
  filter: number;
  query: string;
  collapsed: string[];
  expanded: string[];
  top?: string;
  offset?: number;
};
const views = new Map<string, View>();
const toggle = (list: string[], key: string) => (list.includes(key) ? list.filter(x => x !== key) : [...list, key]);

export function TaskContext({ threadId }: { threadId: string }) {
  const { data, rows: live } = useLive();
  const nav = useBbNavigate();
  if (!data) return null;
  const rows = live.filter(r => r.related.some(thread => thread.id === threadId)).map(r => r.task);
  return rows.length ? (
    <div className="cb-context">
      {rows.map(t => (
        <button key={t.id} onClick={() => nav.toPluginPanel("tasks", { subPath: data.scope + "/" + t.id })}>
          <b>
            {t.key} · {t.title}
          </b>
          {t.next && <small>{t.next}</small>}
        </button>
      ))}
    </div>
  ) : null;
}

export function TaskPanel({ subPath }: { subPath: string }) {
  const model = useBoard();
  if (!model.data)
    return (
      <div className="cb-empty">
        {model.query.error?.message || "Читаю задачи…"}
        {model.query.error && <button onClick={() => void model.query.refetch()}>Повторить</button>}
      </div>
    );
  return (
    <Tooltip.Provider delayDuration={260}>
      <Board key={model.data.scope} model={model} data={model.data} subPath={subPath} />
    </Tooltip.Provider>
  );
}

function Board({ model, data, subPath }: { model: BoardModel; data: BoardData; subPath: string }) {
  const { scope, project } = data;
  const { threads, rows, sidebar } = model;
  const nav = useBbNavigate();
  const rpc = useRpc<typeof contract>();
  const layout = useSidebarSplitLayout();
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<View>(
    () => views.get(scope) ?? { filter: 0, query: "", collapsed: [], expanded: [] },
  );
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
    setAdding(seed);
    if (!seed.taskId) list.current?.scrollTo(0, 0);
  }
  const fromThread = subPath.startsWith("add/") ? subPath.slice(4) : "";
  useEffect(() => {
    if (fromThread) showAdd({ threadId: fromThread });
    else setAdding(current => current?.threadId ? undefined : current);
  }, [fromThread]);
  function hideAdd() {
    setAdding(undefined);
    if (fromThread) nav.toPluginPanel("tasks");
  }
  useLayoutEffect(() => {
    list.current?.querySelector(".cb-actions-menu")?.scrollIntoView({ block: "nearest" });
    if (menu === "solo") list.current?.querySelector<HTMLButtonElement>(".cb-solo-picker button")?.focus();
  }, [menu]);
  const soloOpts = { pluginId: "sidebar-solo", contract: sources };
  const solo = useQuery({ ...soloOpts, method: "getState", input: null });
  const focus = useMutation({ ...soloOpts, method: "setSolo" });
  const exit = useMutation({ ...soloOpts, method: "stopSolo" });
  const openFolder = useMutation({ pluginId: "open-in-workspace", contract: sources, method: "open" });
  const owner = solo.data?.treeOwner;
  // A deep link or Solo may have been opened before the Work entry arrived.
  const rowAt = (path?: string) => rows.find(r =>
    path === scope + "/" + r.task.id || (r.run && path === scope + "/" + pipelineId(r.run)));
  const taskOwner = owner?.startsWith(scope + "/") ? owner : undefined;
  const focused = rowAt(taskOwner);
  const soloLabel = focused?.temporary ? focused.task.key : focused?.task.id ?? taskOwner?.slice(scope.length + 1);
  const soloAvailable = solo.data?.treeOwner !== undefined && (!solo.data.active || !!taskOwner);
  const focusable = new Map(
    soloAvailable ? soloRoots([...new Set(rows.flatMap(r => r.ids))], threads).map(t => [t.id, t]) : [],
  );
  const canFocus = (row: Row) => row.ids.some(id => focusable.has(id));
  const soloOptions = menu === "solo" ? rows.filter(canFocus) : [];
  const attention = rows.filter(r => r.live.reason);
  const signals = attention.flatMap(r => r.live.signals);
  const previous = useRef(signals);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (!view.collapsed.includes("") || !signals.length) setFresh(false);
    else if (signals.some(id => !previous.current.includes(id))) setFresh(true);
    previous.current = signals;
  }, [view.collapsed.includes(""), signals.join("|")]);
  let targetPath = subPath;
  try {
    targetPath = decodeURIComponent(subPath);
  } catch {
    // Invalid panel URLs should still show the board.
  }
  const peek = rowAt(targetPath);
  const query = view.query.trim().toLowerCase();
  const active = (r: Row) => r.live.running || (r.run && !r.run.paused);
  const counts = [rows.length, rows.filter(active).length, rows.filter(r => r.ready).length];
  const visible = rows.filter(
    r =>
      r === peek ||
      ((view.filter === 0 || (view.filter === 1 ? active(r) : r.ready)) && r.search.includes(query)),
  );
  const sections = taskSections(visible, !view.filter && !query);
  const foldable = [...sections.keys()].filter(key => !peek || !sections.get(key)?.includes(peek));
  const collapsed = (key: string) => foldable.includes(key) && view.collapsed.includes(key);
  const expandAll = foldable.length > 0 && foldable.every(collapsed);
  const foldLabel = expandAll ? "Развернуть все" : "Свернуть все";
  function toggleProjects() {
    const hidden = view.collapsed.filter(p => !foldable.includes(p));
    update({ collapsed: expandAll ? hidden : hidden.concat(foldable) });
  }
  const candidates = [...sections].flatMap(([key, group]) =>
    collapsed(key) ? [] : group.filter(r => !r.blocked && !data.closing.includes(r.task.id)),
  );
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
      if (!(await experimental_copyToClipboard({ text }))) throw Error("Не удалось скопировать в буфер обмена");
    });
  }
  function preview(id: string, file: string) {
    void act(async () => {
      const environmentId = threads.find(
        t => !t.isArchived && t.environment?.path === data.root && t.environment.id,
      )?.environment?.id;
      const path = "Work/" + id + "/" + file;
      if (
        environmentId &&
        nav.experimental_openFilePreview({ target: { kind: "workspace", environmentId, path }, location: null })
      )
        return;
      const host = await rpc.call("tasks_preview", { scope, id, file });
      if (!host || !nav.experimental_openFilePreview({ target: { kind: "host", ...host }, location: null }))
        setMessage("Открой в Companion · " + path);
    });
  }
  function closeSelected(request: CloseRequest) {
    void act(async () => {
      await rpc.call("tasks_close", request);
      select([]);
      hideResults([]);
    });
  }
  const folder = (threadId: string) => void act(() => openFolder.mutate({ threadId, application: "finder" }));
  function soloTask(row: Row) {
    setMenu(undefined);
    void act(async () => {
      if (focused === row && taskOwner) return exit.mutate({ treeOwner: taskOwner });
      if (solo.data?.treeOwner === undefined) throw Error("Нужен Sidebar Solo с поддержкой дерева задач");
      const eligibleRoots = row.ids.flatMap(id => focusable.get(id) ?? []);
      if (!eligibleRoots.length) throw Error("Нет доступных тредов для Solo. Закреплённые треды всегда видны.");
      const groups = eligibleRoots.flatMap(({ root: thread }) => {
        const mode = solo.data?.organizationMode;
        if (mode === "project")
          return [sidebar.projects.find(p => p.id === project)?.isPersonal ? "threads" : "project:" + project];
        if (mode === "machine") return ["machine:" + (thread.host?.id || "no-machine")];
        return [thread.sectionId ? "section:" + thread.sectionId : "threads"];
      });
      return focus.mutate({
        treeOwner: scope + "/" + row.task.id,
        ...(taskOwner ? { previousTreeOwner: taskOwner } : {}),
        threadIds: eligibleRoots.map(t => t.id),
        keepGroups: [...new Set(groups)],
      });
    });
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
    const id = peek?.task.id || views.get(scope)?.top;
    const target = Array.from(el.querySelectorAll<HTMLElement>("[data-task]")).find(
      node => node.dataset.task === id,
    );
    if (target) el.scrollTop = target.offsetTop - (peek ? 60 : (views.get(scope)?.offset ?? 0));
  }, [subPath, scope, peek?.task.id]);
  function remember() {
    const el = list.current;
    if (!el || subPath) return;
    const first = Array.from(el.querySelectorAll<HTMLElement>("[data-task]")).find(
      n => n.offsetTop + n.offsetHeight > el.scrollTop,
    );
    views.set(scope, { ...view, top: first?.dataset.task, offset: first ? first.offsetTop - el.scrollTop : 0 });
  }
  useLayoutEffect(remember, [view, subPath]);
  useEffect(() => {
    select(prev => prev.filter(id => candidates.some(r => r.task.id === id)));
  }, [view.filter, view.query, view.collapsed, candidates.map(r => r.task.id).join("|")]);
  const actions = {
    model,
    menu,
    setMenu,
    busy,
    open,
    folder,
    copy,
    preview,
    bind: (taskId: string) => showAdd({ taskId }),
    addChild: (parentId: string) => showAdd({ parentId }),
    detach: (threadId: string, id: string) => void act(() => rpc.call("tasks_action", { action: "detach", threadId, scope, id })),
    showParent: (id: string) => nav.toPluginPanel("tasks", { subPath: scope + "/" + id }),
  };
  const status = data.results.join("\n");
  const retry = data.retry;
  return (
    <div
      ref={list}
      className="cb-board"
      tabIndex={0}
      onScroll={remember}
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
          Companion
        </strong>
        <div className="cb-tools" role="group" aria-label="Действия с задачами">
          <ToolButton icon={Plus} label="Добавить задачу" className="cb-add-toggle"
            aria-expanded={!!adding} disabled={busy || !!data.adding || !!data.closing.length}
            onClick={() => adding ? hideAdd() : showAdd({})} />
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
              onClick={() =>
                taskOwner
                  ? void act(() => exit.mutate({ treeOwner: taskOwner }))
                  : setMenu(menu === "solo" ? undefined : "solo")
              }
            />
          )}
          <ToolButton
            icon={expandAll ? ChevronsUpDown : ChevronsDownUp}
            label={foldLabel + " проекты"}
            disabled={!foldable.length}
            onClick={toggleProjects}
          />
          <ToolButton
            icon={RefreshCw}
            label="Обновить задачи, Task Pipeline, Jira и MR"
            aria-busy={model.refreshing}
            disabled={busy || model.refreshing}
            onClick={() => void act(model.refresh)}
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
        {adding && (
          <TaskAddForm key={JSON.stringify(adding)} seed={adding} data={data} model={model}
            cancel={hideAdd} done={() => {
              hideAdd();
              hideResults([]);
              update({ filter: 0, query: "", collapsed: [] });
              setSearching(false);
            }} />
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
          <nav>
            {tabs.map((tab, i) => (
              <button key={tab} aria-pressed={view.filter === i} onClick={() => update({ filter: i })}>
                {tab}
                <small>{counts[i]}</small>
              </button>
            ))}
          </nav>
          {taskOwner && (
            <div className="cb-notice focus">
              <Focus size={15} /> Solo · {soloLabel}
              <ToolButton
                icon={X}
                label="Снять фокус"
                onClick={() => void act(() => exit.mutate({ treeOwner: taskOwner }))}
              />
            </div>
          )}
          {subPath && !fromThread && (
            <div className="cb-notice">
              {peek ? "Переход из треда · " + peek.task.key : "Задача закрыта или недоступна"}
              <button onClick={() => nav.toPluginPanel("tasks")}>Вернуться</button>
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
              <ToolButton icon={MessageSquareText} label="Открыть тред регистрации" onClick={() => open(data.adding!.threadId)} />
            </div>
          )}
          {status && !hiddenResults.includes(status) && (
            <div className="cb-notice" role="status">
              {status}
              {!!retry?.length && !chosen.length && (
                <button
                  disabled={busy}
                  title="Восстановить выбор и проверить адресата перед отправкой"
                  onClick={() => {
                    update({ filter: 0, query: "", collapsed: [] });
                    select(retry.map(item => item.id));
                  }}
                >
                  Выбрать повторно
                </button>
              )}
              <ToolButton
                icon={MessageSquareText}
                label="Открыть тред с результатом"
                onClick={() => open(data.resultThread)}
              />
              <ToolButton icon={X} label="Скрыть результат" onClick={() => hideResults([...hiddenResults, status])} />
            </div>
          )}
          {canAdvance && (
            <button className="cb-notice" onClick={() => open(waiting.live.primary!)}>
              Дальше · {waiting.task.key} →
            </button>
          )}
          {[...sections].map(([key, group]) => (
            <section key={key} className={key ? "cb-group" : "cb-att"}>
              <button
                className="cb-toggle"
                aria-expanded={!collapsed(key)}
                onClick={() => update({ collapsed: toggle(view.collapsed, key) })}
              >
                {collapsed(key) ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                {key || "Ждут тебя"}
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
                      lifted={!key}
                      selected={chosen.includes(row)}
                      expanded={view.expanded.includes(id)}
                      closing={data.closing.includes(id)}
                      current={peek === row || !!layout?.panes.some(p => row.related.some(x => x.id === p.threadId))}
                      parentVisible={group.some(r => r.task.id === parent)}
                      focused={focused === row}
                      solo={focused === row || canFocus(row) ? () => soloTask(row) : undefined}
                      toggleSelected={() => select(toggle(selected, id))}
                      expand={() => update({ expanded: toggle(view.expanded, id) })}
                    />
                  );
                })}
            </section>
          ))}
          {!visible.length && (
            <div className="cb-empty">{rows.length ? "Нет задач по фильтру" : "Нет открытых задач"}</div>
          )}
          {chosen.length > 0 && (
            <CloseBar
              key={JSON.stringify(chosen.map(r => r.task.id).sort())}
              data={data}
              model={model}
              chosen={chosen}
              busy={busy || !!data.adding}
              clear={() => select([])}
              close={closeSelected}
            />
          )}
        </div>
      </div>
    </div>
  );
}
