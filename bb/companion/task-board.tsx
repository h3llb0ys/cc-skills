import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import {
  experimental_ThreadActionsMenu as ThreadMenu,
  experimental_useRpcMutation as useMutation,
  experimental_useRpcQuery as useQuery,
  experimental_useThreadActions as useActions,
  UrlLink,
  experimental_copyToClipboard,
  useBbNavigate,
  useRpc,
  useSidebarSplitLayout,
} from "@get-bb/plugin-sdk/app";
import { ThreadPicker } from "../shared-ui/thread-picker";
import { contract } from "./contract";
import { sources } from "./task-integrations";
import { useBoard, useLive } from "./task-hooks";
import { mrUrl, soloRoots, type Badge } from "./task-board-model";
import type { BoardData, BoardAction } from "./task-contract";
import "./task-board.css";

type Model = ReturnType<typeof useBoard>;
type Row = Model["rows"][number];
type Thread = Model["threads"][number];
const tabs = ["Все", "Активные", "К закрытию"];
type View = {
  filter: number;
  query: string;
  collapsed: string[];
  expanded: string[];
  folded: boolean;
  top?: string;
  offset?: number;
};
const views = new Map<string, View>();
const toggle = (list: string[], key: string) => (list.includes(key) ? list.filter(x => x !== key) : [...list, key]);

const toolbarIcons = {
  search: "M17.5 10.5a7 7 0 1 1-14 0 7 7 0 1 1 14 0M16 16l5 5",
  close: "M6 6l12 12M6 18 18 6",
  account: "M6 3.5h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-8l-7 4v-15a3 3 0 0 1 3-3ZM8.5 10.5 11 13l5-5",
  expand: "m6 8 6-5 6 5M6 16l6 5 6-5",
  collapse: "m6 4 6 5 6-5M6 20l6-5 6 5",
  refresh: "M20.5 4v6H15M3.5 20v-6H9M4.2 9a8.3 8.3 0 0 1 14-3l2.3 4M19.8 15a8.3 8.3 0 0 1-14 3l-2.3-4",
};

type ToolProps = ComponentProps<"button"> & { icon: keyof typeof toolbarIcons; label: string };
function ToolButton({ icon, label, ...props }: ToolProps) {
  return (
    <button aria-label={label} title={label} {...props}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d={toolbarIcons[icon]} />
      </svg>
      <span>{label}</span>
    </button>
  );
}

function badgeLabel(b: Badge) {
  const state = b.kind === "mr" && b.status ? " · " + b.status : "";
  return b.text + state + (b.stale ? " · ?" : "");
}

function LinkBadge({ badge: b }: { badge: Badge }) {
  return (
    <UrlLink className={"cb-link " + b.kind} style={{ color: b.color }} href={b.url} title={b.hint}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        {b.kind === "jira" ? (
          <path
            fill="currentColor"
            d="M7.8 1H15v7.3h-2.5a4.7 4.7 0 0 0-4.7-4.7zM4.4 4.5h7v7h-2.5a4.5 4.5 0 0 0-4.5-4.5zM1 8h7v7H5.5A4.5 4.5 0 0 0 1 10.5z"
          />
        ) : (
          <g fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="4" cy="3" r="1.7" />
            <circle cx="4" cy="13" r="1.7" />
            <circle cx="12" cy="13" r="1.7" />
            <path d="M4 5v6M12 11V7q0-4-4-4M10 1 8 3l2 2" />
          </g>
        )}
      </svg>
      {badgeLabel(b)}
    </UrlLink>
  );
}

function ActionMenu({ thread }: { thread: Thread }) {
  const target = {
    ...thread,
    environment: thread.environment?.id ? { id: thread.environment.id, path: thread.environment.path } : null,
  };
  const action = useActions(target, { keys: ["subthreads/new-subthread"] })[0]?.action;
  return (
    <>
      {action && <button onClick={() => void action.run()}>+ Сабтред</button>}
      <ThreadMenu
        thread={target}
        trigger={props => (
          <button {...props} data-thread-actions aria-label="Действия треда">
            •••
          </button>
        )}
      />
    </>
  );
}

function More({ children, label }: { children: ReactNode; label: string }) {
  return (
    <details
      className="cb-more"
      onToggle={e => {
        if (e.currentTarget.open) e.currentTarget.querySelector(".cb-popup")?.scrollIntoView({ block: "nearest" });
      }}
      onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}
      onKeyDown={e => {
        if (e.key === "Escape") e.currentTarget.open = false;
      }}
    >
      <summary aria-label="Все ссылки и рабочие каталоги">{label}</summary>
      <div className="cb-popup">{children}</div>
    </details>
  );
}

function Cluster({
  row,
  folder,
  colors,
  copy,
}: {
  row: Row;
  copy: (text: string) => void;
  folder?: (id: string) => void;
  colors: Model["colors"];
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [limit, setLimit] = useState(1);
  const labels = row.links.map(badgeLabel);
  useLayoutEffect(() => {
    const node = ref.current?.closest(".cb-line");
    if (!node) return;
    const measure = document.createElement("canvas").getContext("2d");
    if (!measure) return;
    measure.font = "550 11px " + getComputedStyle(node).fontFamily;
    // Icon, padding, and both gaps, capped at the CSS badge width.
    const widths = labels.map(text => Math.min(130, Math.ceil(measure.measureText(text).width) + 26) + 3);
    const obs = new ResizeObserver(([e]) => {
      let space = e.contentRect.width - 90;
      let shown = 0;
      for (const width of widths) {
        const overflow = shown + 1 < widths.length || row.workspaces.length;
        if (space < width + (overflow ? 32 : 0)) break;
        space -= width;
        shown++;
      }
      setLimit(shown);
    });
    obs.observe(node);
    return () => obs.disconnect();
  }, [labels.join("|"), row.workspaces.length]);
  const count = row.links.length === 1 ? 1 : limit;
  const more = Math.max(0, row.links.length - count);
  return (
    <span className="cb-cluster" ref={ref}>
      {row.links.slice(0, count).map(b => (
        <LinkBadge key={b.url} badge={b} />
      ))}
      {(more > 0 || row.workspaces.length > 0) && (
        <More label={more ? "+" + more : "···"}>
          {row.links.slice(count).map(b => (
            <LinkBadge key={b.url} badge={b} />
          ))}
          {row.workspaces.map(w => (
            <div key={w.id} className="cb-work">
              <b>{row.related.find(t => t.id === w.id)?.displayTitle}</b>
              <button
                style={{ color: colors?.worktree ?? undefined }}
                onClick={() => copy(w.path)}
                title="Скопировать путь"
              >
                {w.path} ⧉
              </button>
              {w.branch && (
                <button
                  style={{ color: colors?.branch ?? undefined }}
                  title="Скопировать ветку"
                  onClick={() => copy(w.branch)}
                >
                  {w.saved ? "Ветка при привязке worktree" : "Ветка"} · {w.branch} ⧉
                </button>
              )}
              {folder && !w.saved && <button onClick={() => folder(w.id)}>Открыть папку ↗</button>}
            </div>
          ))}
        </More>
      )}
    </span>
  );
}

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
  return <Board key={model.data.scope} model={model} data={model.data} subPath={subPath} />;
}

function Board({ model, data, subPath }: { model: Model; data: BoardData; subPath: string }) {
  const { scope, project } = data;
  const { threads, rows, sidebar } = model;
  const nav = useBbNavigate();
  const rpc = useRpc<typeof contract>();
  const layout = useSidebarSplitLayout();
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<View>(
    () => views.get(scope) ?? { filter: 0, query: "", collapsed: [], expanded: [], folded: false },
  );
  const update = (patch: Partial<View>) => setView(prev => ({ ...prev, ...patch }));
  const [searching, setSearching] = useState(!!view.query);
  const [picker, setPicker] = useState<string>();
  const [selected, select] = useState<string[]>([]);
  const [confirm, setConfirm] = useState<{ id: string; version: string }[]>();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [hiddenResults, hideResults] = useState<string[]>([]);
  const [recent, setRecent] = useState<string>();
  const [menu, setMenu] = useState<string>();
  useLayoutEffect(() => {
    list.current?.querySelector(".cb-actions-menu")?.scrollIntoView({ block: "nearest" });
  }, [menu]);
  const soloOpts = { pluginId: "sidebar-solo", contract: sources };
  const solo = useQuery({ ...soloOpts, method: "getState", input: null });
  const focus = useMutation({ ...soloOpts, method: "setSolo" });
  const exit = useMutation({ ...soloOpts, method: "stopSolo" });
  const openFolder = useMutation({ pluginId: "open-in-workspace", contract: sources, method: "open" });
  const owner = solo.data?.treeOwner;
  const focused = rows.find(r => scope + "/" + r.task.id === owner);
  const attention = rows.filter(r => r.live.reason);
  const signals = attention.flatMap(r => r.live.signals);
  const previous = useRef(signals);
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    if (!view.folded || !signals.length) setFresh(false);
    else if (signals.some(id => !previous.current.includes(id))) setFresh(true);
    previous.current = signals;
  }, [view.folded, signals.join("|")]);
  const peek = rows.find(
    r =>
      scope + "/" + r.task.id ===
      subPath
        .split("/")
        .map(s => {
          try {
            return decodeURIComponent(s);
          } catch {
            return "";
          }
        })
        .join("/"),
  );
  const counts = [rows.length, rows.filter(r => r.live.running).length, rows.filter(r => r.ready).length];
  const visible = rows.filter(
    r =>
      r === peek ||
      ((view.filter === 0 || (view.filter === 1 ? r.live.running : r.ready)) &&
        r.search.includes(view.query.trim().toLowerCase())),
  );
  const projects = [...new Set(visible.map(r => r.task.project))];
  const collapsed = (p: string) => view.collapsed.includes(p) && p !== peek?.task.project;
  const foldable = projects.filter(p => p !== peek?.task.project);
  const expandAll = foldable.length > 0 && foldable.every(collapsed);
  const foldLabel = expandAll ? "Развернуть все" : "Свернуть все";
  function toggleProjects() {
    const hidden = view.collapsed.filter(p => !foldable.includes(p));
    update({ collapsed: expandAll ? hidden : hidden.concat(foldable) });
  }
  const candidates = visible.filter(
    r => !collapsed(r.task.project) && !r.blocked && !data.closing.includes(r.task.id),
  );
  const chosen = candidates.filter(r => selected.includes(r.task.id));
  const account = threads.find(t => t.id === data.account);
  const eligible = (t: Thread) => t.environment?.path === data.root && !t.isArchived;
  const unavailable =
    !account ||
    !eligible(account) ||
    account.status !== "idle" ||
    account.queuedWork !== "none" ||
    account.hasPendingInteraction;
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
  function change(action: BoardAction["action"], threadId: string, id?: string) {
    void act(async () => {
      await rpc.call("tasks_action", { action, threadId, id, scope });
      if (action === "account") await model.query.refetch();
      else setConfirm(undefined);
      setPicker(undefined);
    });
  }
  const folder = (threadId: string) => void act(() => openFolder.mutate({ threadId, application: "finder" }));
  function soloTask(row: Row) {
    void act(async () => {
      if (focused === row) return exit.mutate({ treeOwner: scope + "/" + row.task.id });
      if (solo.data?.treeOwner === undefined) throw Error("Нужен Sidebar Solo с поддержкой дерева задач");
      const eligibleRoots = soloRoots(row.ids, threads);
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
        previousTreeOwner: owner?.startsWith(scope + "/") ? owner : undefined,
        threadIds: eligibleRoots.map(t => t.id),
        keepGroups: [...new Set(groups)],
      });
    });
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && list.current?.contains(e.target as Node)) {
        setMenu(undefined);
        setConfirm(undefined);
      }
      if (
        e.key === "/" &&
        (e.target === document.body || list.current?.contains(e.target as Node)) &&
        !picker &&
        !confirm &&
        !e.metaKey &&
        !e.ctrlKey &&
        !(e.target as Element)?.closest("input,textarea,[contenteditable=true]")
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
  }, [picker, confirm, scope, threads.map(t => t.id).join("|")]);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const id = peek?.task.id || views.get(scope)?.top;
    const target = Array.from(el.querySelectorAll<HTMLElement>("[data-task]")).find(
      node => node.dataset.task === id,
    );
    if (target) el.scrollTop = target.offsetTop - (peek ? 60 : (views.get(scope)?.offset ?? 0));
  }, [subPath, scope]);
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
    setConfirm(undefined);
  }, [view.filter, view.query, view.collapsed, candidates.map(r => r.task.id).join("|")]);
  function confirmRows(items: Row[]) {
    setMenu(undefined);
    select(items.map(r => r.task.id));
    if (!account || !eligible(account)) setPicker("account");
    setConfirm(items.map(r => ({ id: r.task.id, version: r.task.version })));
  }
  function renderRow(row: Row) {
    const { task: t, live, roots, links, ticket } = row;
    const stage = row.stage || (ticket?.status && ticket.status + (ticket.stale ? " · ?" : ""));
    const { id } = t;
    const expanded = view.expanded.includes(id);
    const closing = data.closing.includes(id);
    const current = layout?.panes.some(p => row.related.some(x => x.id === p.threadId));
    const cluster = (
      <Cluster row={row} colors={model.colors} folder={model.canOpen ? folder : undefined} copy={copy} />
    );
    const expand = () => update({ expanded: toggle(view.expanded, id) });
    const primary = threads.find(t => t.id === live.primary);
    const target =
      account && eligible(account) ? account : threads.find(item => eligible(item) && item.environment?.id);
    const label = closing ? "Закрывается…" : live.approval ? "Ждёт тебя" : live.label;
    return (
      <article
        data-task={id}
        key={id}
        className={
          "cb-row" +
          (t.parent ? " child" : "") +
          (expanded ? " expanded" : "") +
          (current || peek === row ? " current" : "") +
          (focused === row ? " focused" : "")
        }
        onContextMenu={e => {
          if (!(e.target as Element).closest("a,input")) {
            e.preventDefault();
            setMenu(id);
          }
        }}
      >
        <input
          type="checkbox"
          aria-label={"Выбрать " + t.key}
          title={row.blocked || "Выбрать для закрытия"}
          disabled={!!row.blocked || closing || busy}
          checked={chosen.includes(row)}
          onChange={() => select(toggle(selected, id))}
        />
        <div className="cb-text">
          <div className="cb-line">
            {links.length === 1 && cluster}
            {!links.some(b => b.kind === "jira") && <code>{t.key}</code>}
            <button className="cb-title" aria-expanded={expanded} onClick={expand} title={t.title}>
              {t.title === t.key ? "Сведения о задаче" : t.title}
            </button>
          </div>
          <div className="cb-line cb-sub">
            {links.length !== 1 && cluster}
            {t.parent && !visible.some(r => r.task.id === t.parent) && (
              <button onClick={() => nav.toPluginPanel("tasks", { subPath: scope + "/" + t.parent })}>
                ↳ {t.parent.split("/")[1]}
              </button>
            )}
            <span title={t.next || t.summary} className={t.next ? "" : "preview"}>
              {t.problem || t.next || t.summary || "Открыть сведения"}
            </span>
          </div>
        </div>
        <div className="cb-actions">
          {stage && (
            <button
              title={row.stage ? stage : ticket?.hint}
              style={row.stage ? undefined : { color: ticket?.color }}
              className="cb-stage"
              data-tone={
                /Ревью/.test(stage)
                  ? "purple"
                  : /Готов/.test(stage)
                    ? "green"
                    : /Соглас/.test(stage)
                      ? "amber"
                      : "blue"
              }
              onClick={() => (row.progress ? open(row.progress) : expand())}
            >
              {row.progress && /^\d+\/\d+$/.test(stage) && (
                <i
                  className="cb-ring"
                  style={{
                    background:
                      "conic-gradient(currentColor " +
                      (100 * Number(stage.split("/")[0])) / Number(stage.split("/")[1]) +
                      "%, var(--cb-hover) 0)",
                  }}
                />
              )}
              {stage}
            </button>
          )}
          <button
            className={"cb-status " + (live.reason ? "wait" : live.running ? "running" : "")}
            disabled={closing}
            title={row.related.map(t => t.displayTitle + " · " + activityLabel(t)).join("\n")}
            onClick={() => (live.primary ? open(live.primary) : setPicker(id))}
          >
            {label}
            {live.count > 1 ? " · " + live.count : ""}
          </button>
          <button
            className="cb-solo"
            aria-pressed={focused === row}
            title="Сфокусироваться со всеми сабтредами"
            disabled={!live.count}
            onClick={() => soloTask(row)}
          >
            ◎
          </button>
          <button aria-label={"Действия " + t.key} onClick={() => setMenu(menu === id ? undefined : id)}>
            ⋮
          </button>
        </div>
        {menu === id && (
          <div className="cb-actions-menu cb-popup">
            <strong>{t.key}</strong>
            {primary && (
              <>
                <button onClick={() => open(primary.id)}>Открыть тред ↗</button>
                <ActionMenu thread={primary} />
              </>
            )}
            <button onClick={() => setPicker(id)}>Привязать тред…</button>
            {live.count > 0 && (
              <button onClick={() => soloTask(row)}>
                {focused === row ? "Выйти из фокуса" : "Сфокусироваться"}
              </button>
            )}
            {row.workspaces
              .filter(w => model.canOpen && !w.saved)
              .map(w => (
                <button key={w.id} onClick={() => folder(w.id)}>
                  Открыть папку · {w.path}
                </button>
              ))}
            <button onClick={() => copy(t.key)}>Скопировать ключ</button>
            <button disabled={!!row.blocked || closing} onClick={() => confirmRows([row])}>
              {row.blocked || "Закрыть в Companion"}
            </button>
          </div>
        )}
        {expanded && (
          <div className="cb-detail">
            {t.updated && <small>Обновлено {t.updated}</small>}
            <p>{t.summary}</p>
            {links
              .filter(b => b.status)
              .map(b => (
                <div className="cb-thread" key={b.url}>
                  <LinkBadge badge={b} />
                  <small>{b.hint}</small>
                </div>
              ))}
            {row.blocked && <div className="wait">{row.blocked}</div>}
            <div className="cb-tools">
              {t.docs.map(doc => (
                <button
                  key={doc}
                  onClick={() =>
                    void act(async () => {
                      const environmentId = target?.environment?.id;
                      const path = "Work/" + id + "/" + doc;
                      if (
                        environmentId &&
                        nav.experimental_openFilePreview({
                          target: { kind: "workspace", environmentId, path },
                          location: null,
                        })
                      )
                        return;
                      const host = await rpc.call("tasks_preview", { scope, id, file: doc });
                      if (
                        !host ||
                        !nav.experimental_openFilePreview({ target: { kind: "host", ...host }, location: null })
                      )
                        setMessage("Открой в Companion · " + path);
                    })
                  }
                >
                  {doc} ↗
                </button>
              ))}
              <button onClick={() => setPicker(id)}>+ Тред</button>
            </div>
            {row.related.map(thread => {
              const source = threads.find(item => item.id === thread.id);
              const root = roots.includes(thread.id);
              const reason = root && row.source.get(thread.id);
              return (
                <div className="cb-thread" key={thread.id}>
                  <button onClick={() => open(thread.id)}>
                    {root ? "" : "↳ "}
                    {thread.displayTitle} ↗
                  </button>
                  <small>
                    {activityLabel(thread)}
                    {reason && " · " + reason}
                  </small>
                  {source && <ActionMenu thread={source} />}
                  {root && (
                    <button onClick={() => change("detach", thread.id, id)}>Отвязать</button>
                  )}
                  {(model.snapshots?.[thread.id]?.links ?? [])
                    .filter(m => mrUrl(m) && !links.some(b => b.url === mrUrl(m)))
                    .map(m => (
                      <UrlLink href={mrUrl(m)} key={mrUrl(m)}>
                        !{m.iid}
                      </UrlLink>
                    ))}
                </div>
              );
            })}
            {roots
              .filter(key => !row.related.some(t => t.id === key))
              .map(key => (
                <button key={key} onClick={() => change("detach", key, id)}>
                  Отвязать недоступный тред · {key}
                </button>
              ))}
          </div>
        )}
      </article>
    );
  }
  const picking = rows.find(r => r.task.id === picker);
  const status = data.results.join("\n");
  return (
    <div
      ref={list}
      className="cb-board"
      tabIndex={0}
      onScroll={remember}
      onClick={e => {
        // Native thread submenus render in a portal but bubble through this React tree.
        if (!e.currentTarget.contains(e.target as Node)) return;
        if (!(e.target as Element).closest(".cb-actions button:last-child, [data-thread-actions]"))
          setMenu(undefined);
      }}
    >
      <header className="cb-head">
        <strong>Companion</strong>
        <div className="cb-tools" role="group" aria-label="Действия с задачами">
          <ToolButton
            icon={searching ? "close" : "search"}
            label={searching ? "Закрыть поиск" : "Поиск"}
            aria-expanded={searching}
            title={searching ? "Закрыть поиск" : "Поиск по задачам · /"}
            onClick={() => {
              setSearching(!searching);
              if (searching) update({ query: "" });
              else requestAnimationFrame(() => search.current?.focus());
            }}
          />
          <ToolButton
            icon="account"
            label="Тред для закрытия"
            className="cb-account"
            aria-label="Выбрать тред для закрытия задач"
            aria-haspopup="dialog"
            title={account ? "Сменить тред · " + account.displayTitle : "Выбрать тред для закрытия задач"}
            onClick={() => setPicker("account")}
          />
          <ToolButton
            icon={expandAll ? "expand" : "collapse"}
            label={foldLabel}
            className="cb-fold"
            aria-label={foldLabel + " проекты"}
            title={foldLabel + " проекты"}
            disabled={!foldable.length}
            onClick={toggleProjects}
          />
          <ToolButton
            icon="refresh"
            label="Обновить"
            aria-busy={model.refreshing}
            title="Обновить задачи, Jira и MR"
            disabled={busy || model.refreshing}
            onClick={() => void act(model.refresh)}
          />
        </div>
      </header>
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
      {owner?.startsWith(scope + "/") && (
        <div className="cb-notice focus">
          ◎ Solo · {owner.slice(scope.length + 1)}
          <button onClick={() => void act(() => exit.mutate({ treeOwner: owner }))}>Выйти</button>
        </div>
      )}
      {subPath && (
        <div className="cb-notice">
          {peek ? "Переход из треда · " + peek.task.key : "Задача закрыта или недоступна"}
          <button onClick={() => nav.toPluginPanel("tasks")}>Вернуться</button>
        </div>
      )}
      {message && (
        <div role="alert" className="cb-notice">
          {message}
          <button onClick={() => setMessage("")}>×</button>
        </div>
      )}
      {status && !hiddenResults.includes(status) && (
        <div className="cb-notice" role="status">
          {status}
          <button onClick={() => open(data.resultThread)}>В тред ↗</button>
          <button onClick={() => hideResults([...hiddenResults, status])}>×</button>
        </div>
      )}
      {canAdvance && (
        <button className="cb-notice" onClick={() => open(waiting.live.primary!)}>
          Дальше · {waiting.task.key} →
        </button>
      )}
      {!view.filter && !view.query.trim() && attention.length > 0 && (
        <section className="cb-att">
          <button
            className="cb-toggle"
            aria-expanded={!view.folded}
            onClick={() => update({ folded: !view.folded })}
          >
            {view.folded ? "›" : "⌄"}　Ждут тебя <small className={fresh ? "fresh" : ""}>{attention.length}</small>
            {fresh ? "Есть новый вопрос" : ""}
          </button>
          {!view.folded &&
            attention.map(r => (
              <div className="cb-alert" key={r.task.id}>
                <div>
                  <code>{r.task.key}</code> <b>{r.task.title}</b>
                  <span>{r.live.reason === r.task.title ? "Вопрос в треде" : r.live.reason}</span>
                </div>
                <button onClick={() => open(r.live.primary!)}>
                  {r.live.approval ? "Согласовать" : r.live.label === "Ошибка" ? "Открыть" : "Ответить"} →
                </button>
              </div>
            ))}
        </section>
      )}
      {projects.map(p => (
        <section key={p} className="cb-group">
          <button
            className="cb-toggle"
            aria-expanded={!collapsed(p)}
            onClick={() => update({ collapsed: toggle(view.collapsed, p) })}
          >
            {collapsed(p) ? "›" : "⌄"}　{p}
            <small>{visible.filter(r => r.task.project === p).length}</small>
          </button>
          {!collapsed(p) && visible.filter(r => r.task.project === p).map(renderRow)}
        </section>
      ))}
      {!visible.length && (
        <div className="cb-empty">{rows.length ? "Нет задач по фильтру" : "Нет открытых задач"}</div>
      )}
      {chosen.length > 0 && (
        <footer>
          <span>Выбрано · {chosen.length}</span>
          <button
            onClick={() => {
              select([]);
              setConfirm(undefined);
            }}
          >
            Снять
          </button>
          <button onClick={() => setPicker("account")}>{account?.displayTitle || "Тред для закрытия…"}</button>
          <button
            className="cb-primary"
            disabled={busy || !!data.closing.length}
            onClick={() => confirmRows(chosen)}
          >
            Закрыть…
          </button>
        </footer>
      )}
      {confirm && !picker && (
        <Confirm close={() => setConfirm(undefined)}>
          <strong>Закрыть в Companion?</strong>
          <p>{confirm.map(t => t.id).join(", ")}</p>
          <button
            onClick={() => {
              setConfirm(undefined);
              open(data.account);
            }}
          >
            {account?.displayTitle || data.account} ↗
          </button>
          <button onClick={() => setPicker("account")}>Сменить тред</button>
          {unavailable && <p>Тред занят или недоступен</p>}
          <div className="cb-tools">
            <button onClick={() => setConfirm(undefined)}>Отмена</button>
            <button
              className="cb-primary"
              disabled={busy || unavailable || !!data.closing.length}
              onClick={() =>
                void act(async () => {
                  setConfirm(undefined);
                  await rpc.call("tasks_close", { scope, threadId: data.account, items: confirm });
                  select([]);
                  hideResults([]);
                })
              }
            >
              Закрыть · {confirm.length}
            </button>
          </div>
        </Confirm>
      )}
      {picker && (
        <ThreadPicker
          title={picking ? "Привязать тред · " + picking.task.key : "Тред для закрытия задач"}
          threads={threads}
          projects={sidebar.projects}
          status={sidebar.status}
          disabled={busy}
          eligible={t =>
            picking ? !picking.roots.includes(t.id) : threads.some(th => th.id === t.id && eligible(th))
          }
          selectedId={picking ? undefined : data.account}
          onClose={() => {
            setPicker(undefined);
            if (!account || !eligible(account)) setConfirm(undefined);
          }}
          onChoose={id => change(picking ? "bind" : "account", id, picking?.task.id)}
          beforeSearch={
            picking ? (
              <div className="cb-context">
                {threads
                  .filter(
                    t => picking.source.has(t.id) && !picking.roots.includes(t.id) && !t.isArchived && !t.isHidden,
                  )
                  .map(t => (
                    <button key={t.id} onClick={() => change("bind", t.id, picking.task.id)}>
                      {picking.source.get(t.id)} · {t.displayTitle}
                    </button>
                  ))}
                <button
                  onClick={() =>
                    nav.toCompose({
                      projectId: project,
                      initialPrompt: "Продолжи задачу " + picking.task.id + " в Companion.",
                      focusPrompt: true,
                    })
                  }
                >
                  + Новый тред
                </button>
              </div>
            ) : (
              <small>Тред с рабочим каталогом {data.root}</small>
            )
          }
        />
      )}
    </div>
  );
}

function Confirm({ children, close }: { children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} onCancel={close} className="cb-confirm">
      {children}
    </dialog>
  );
}
function activityLabel(t: Row["related"][number]) {
  return t.isArchived
    ? "Архив"
    : t.hasPendingInteraction
      ? "Ждёт ответа"
      : t.status === "error" || t.queuedWork === "failed"
        ? "Ошибка"
        : t.status === "active"
          ? "Работает"
          : "Свободен";
}
