import {
  BookOpen,
  Play,
  Pause,
  Pin,
  PinOff,
  GitBranch,
  MessageSquareCheck,
  ChevronDown,
  ChevronUp,
  X,
  ClipboardList,
  Copy,
  CornerDownRight,
  Ellipsis,
  EllipsisVertical,
  FileClock,
  FileSearch,
  FileText,
  Focus,
  FolderOpen,
  GitMerge,
  GitPullRequest,
  Link2Off,
  MessageSquarePlus,
  MessageSquare,
  NotebookPen,
  RefreshCw,
  type LucideIcon,
} from "lucide-react";
import { experimental_ThreadActionsMenu as ThreadMenu, UrlLink } from "@get-bb/plugin-sdk/app";
import type { BoardTools } from "./board-tools";
import { PanelWidth } from "./preferences";
import { ToolButton } from "./tool-button";
import { pipelineStatus } from "./pipeline-status";
import { mrUrl, type Badge } from "./task-board-model";
import { hasWork } from "../../companion/board/task-contract";
import type { BoardModel, Row, Thread } from "./task-hooks";

const documentIcons: Record<string, LucideIcon> = {
  "TASK.md": ClipboardList,
  "REVIEW.md": FileSearch,
  "CURRENT_STATE.md": FileClock,
  "README.md": BookOpen,
  "NOTES.md": NotebookPen,
};

function LinkBadge({ badge: b }: { badge: Badge }) {
  return (
    <UrlLink className={"cb-link " + b.kind} style={{ color: b.color }} href={b.url} title={b.hint}>
      {b.kind === "jira" ? (
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <path
            fill="currentColor"
            d="M7.8 1H15v7.3h-2.5a4.7 4.7 0 0 0-4.7-4.7zM4.4 4.5h7v7h-2.5a4.5 4.5 0 0 0-4.5-4.5zM1 8h7v7H5.5A4.5 4.5 0 0 0 1 10.5z"
          />
        </svg>
      ) : b.done ? (
        <GitMerge aria-hidden="true" />
      ) : (
        <GitPullRequest aria-hidden="true" />
      )}
      <span>
        {b.text}
        {b.stale && " · ?"}
      </span>
    </UrlLink>
  );
}

function ActionMenu({ thread }: { thread: Thread }) {
  const target = {
    ...thread,
    environment: thread.environment?.id ? { id: thread.environment.id, path: thread.environment.path } : null,
  };
  return (
    <ThreadMenu
      thread={target}
      trigger={props => (
        <button {...props} data-thread-actions aria-label="Действия треда" title="Действия треда">
          <Ellipsis size={16} aria-hidden="true" />
        </button>
      )}
    />
  );
}

function More({ links }: { links: Badge[] }) {
  return (
    <details
      className="cb-more"
      onToggle={e => {
        if (e.currentTarget.open)
          e.currentTarget.querySelector(".cb-popup")?.scrollIntoView({ block: "nearest" });
      }}
      onBlur={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
      }}
      onKeyDown={e => {
        if (e.key === "Escape") e.currentTarget.open = false;
      }}
    >
      <summary aria-label="Остальные ссылки" title="Остальные ссылки">
        +{links.length}
      </summary>
      <div className="cb-popup">
        {links.map(b => (
          <LinkBadge key={b.url} badge={b} />
        ))}
      </div>
    </details>
  );
}

function Cluster({ row }: { row: Row }) {
  const hasJira = row.links.some(b => b.kind === "jira");
  const count = hasJira && row.links.some(b => b.kind === "mr") ? 2 : 1;
  const more = row.links.slice(count);
  const ws = row.workspaces.find(w => w.id === row.run?.author) ?? row.workspaces[0];
  return (
    <span className="cb-cluster">
      {!hasJira && row.task.key && <code>{row.task.key}</code>}
      {row.links.slice(0, count).map(b => (
        <LinkBadge key={b.url} badge={b} />
      ))}
      {!!more.length && <More links={more} />}
      {ws?.branch && (
        <span
          className="cb-branch"
          title={(ws.saved ? "Ветка при привязке · " : "") + ws.branch + " · " + ws.path}
        >
          <GitBranch size={12} />
          {ws.branch}
        </span>
      )}
    </span>
  );
}

function stageTone(stage: string) {
  if (stage.includes("Ревью")) return "purple";
  if (stage.includes("Готов")) return "green";
  if (stage.includes("Соглас")) return "amber";
  return "blue";
}

function Progress({ stage }: { stage: string }) {
  const match = /^(\d+)\/([1-9]\d*)$/.exec(stage);
  if (!match) return null;
  const percent = (100 * Number(match[1])) / Number(match[2]);
  return (
    <i className="cb-track">
      <i style={{ width: percent + "%" }} />
    </i>
  );
}

export type Detail = "task" | "run" | "launch";

type RowProps = {
  model: BoardModel;
  row: Row;
  lifted: boolean;
  expanded: boolean;
  selected: boolean;
  closing: boolean;
  closeNotice?: import("react").ReactNode;
  current: boolean;
  focused: boolean;
  parentVisible: boolean;
  busy: boolean;
  menu?: string;
  setMenu(id?: string): void;
  solo?: () => void;
  toggleSelected(): void;
  close(): void;
  tools?: BoardTools;
  detail: Detail;
  queueLabel?: string;
  favorite: boolean;
  toggleFavorite(): void;
  previous?: () => void;
  next?: () => void;
  change(id: string, action: "pause" | "resume"): void;
  register(row: Row): void;
  remove(id: string): void;
  done(id: string): void;
  expand(mode?: Detail): void;
  open(id: string): void;
  showParent(id: string): void;
  bind(id: string): void;
  addChild(id: string): void;
  detach(thread: string, id: string): void;
  copy(text: string): void;
  folder(thread: string): void;
  preview(id: string, file: string): void;
};

function runStatus(run: NonNullable<Row["run"]>) {
  if (run.pending?.missingReport && !run.pending.submitted) return "Проверить";
  if (run.error) return "Ошибка";
  if (run.issue) return "Вопрос";
  if (pipelineStatus(run).approval) return "Ждёт решения";
  if (run.warning) return "Внимание";
  if (run.paused) return "Пауза";
  return run.step === "0" ? "Код" : run.label;
}

function rowStage({ row, tools, expand, open }: RowProps) {
  const { conflict, run, ready, last, stage, ticket, live, progress } = row;
  const task = () => expand("task");
  const showRun = () => expand("run");
  if (conflict) return { label: "Привязка", hint: conflict, tone: "red", click: task };
  if (run && tools)
    return {
      label: [runStatus(run), run.position].filter(Boolean).join(" ") || stage,
      hint: [run.paused && "Пауза", run.position, run.label].filter(Boolean).join(" · "),
      tone:
        run.error || (run.pending?.missingReport && !run.pending.submitted) || live.label === "Ошибка"
          ? "red"
          : live.reason
            ? "amber"
            : stageTone(run.label || stage),
      click: showRun,
    };
  if (live.label === "Ждёт ответа" || live.label === "Ошибка") {
    const error = live.label === "Ошибка";
    return {
      label: error ? "Ошибка" : "Ответить",
      hint: live.reason,
      tone: error ? "red" : "amber",
      click: () => (live.primary ? open(live.primary) : task()),
    };
  }
  const click = tools && last ? showRun : task;
  if (last?.continuable) return { label: "Продолжить", tone: "amber", click };
  if (ready) return { label: "К закрытию", tone: "green", click };
  if (last)
    return { label: last.stopped ? "Остановлен" : "Завершён", tone: last.stopped ? "blue" : "green", click };
  if (stage)
    return { label: stage, tone: stageTone(stage), click: () => (progress ? open(progress) : task()) };
  return {
    label: ticket?.status && ticket.status + (ticket.stale ? " · ?" : ""),
    hint: ticket?.hint,
    color: ticket?.color,
    tone: "blue",
    click: task,
  };
}

export function TaskRow(props: RowProps) {
  const {
    row,
    lifted,
    expanded,
    selected,
    closing,
    current,
    focused,
    parentVisible,
    busy,
    menu,
    setMenu,
    solo,
    toggleSelected,
    expand,
    open,
    showParent,
    bind,
    copy,
    folder,
    model,
  } = props;
  const { task: t, live } = row;
  const { tools } = props;
  const run = row.run;
  const status = rowStage(props);
  const stage = status.label;
  const editor = tools && !run && !row.last?.continuable && !!row.launchThread;
  const allowRegistration =
    !!tools &&
    row.temporary &&
    row.projectId === model.data?.project &&
    !!row.launchThread &&
    !(run?.profile.mode === "task" && run.step === "setup");
  const runId = run?.id || row.last?.id;
  const detail =
    props.detail === "launch" && editor ? "launch" : props.detail !== "task" && runId ? "run" : "task";
  const tab = (mode: Detail, label: string) => (
    <button aria-pressed={detail === mode} onClick={() => detail !== mode && expand(mode)}>
      {label}
    </button>
  );
  const { id } = t;
  const attention = live.reason && !live.approval && live.reason !== t.title ? live.reason : "";
  const summary = t.summary.replace(/\[([^\]]+)\]\(https:\/\/[^)]+\)/g, "$1");
  const next =
    [t.problem, row.conflict, attention, t.next, summary].find(
      text =>
        text &&
        text !== t.title &&
        text !== run?.label &&
        text !== stage &&
        !(live.approval && text === live.reason),
    ) || "";
  const quick =
    tools &&
    run &&
    !run.error &&
    !run.issue &&
    !run.warning &&
    !run.needsRepeat &&
    !run.afterAnswer &&
    !run.pending?.missingReport &&
    !pipelineStatus(run).approval &&
    !row.conflict;
  const change = () => run && props.change(run.id, run.paused ? "resume" : "pause");
  const pinLabel = props.favorite ? "Открепить" : "Закрепить наверху";
  const soloLabel = focused ? "Выйти из Solo" : "Solo · Треды задачи и все сабтреды";
  const primary = model.threads.find(t => t.id === live.primary);
  const threadName = row.related.find(t => t.id === live.primary)?.displayTitle ?? live.primary;
  const threadHint =
    !threadName && row.temporary
      ? "Тред недоступен"
      : threadName
        ? "Открыть тред рядом · " + threadName
        : "Привязать тред";
  const threadLabel = [live.label, threadHint, live.count > 1 ? "Тредов · " + live.count : ""]
    .filter(Boolean)
    .join(" · ");
  const selectionLabel = row.blocked || (selected ? "Снять выбор" : "Выбрать для закрытия");
  const disabled = !!row.blocked || closing || busy;
  return (
    <>
      <article
        data-task={id}
        className={
          "cb-row" +
          (parentVisible ? " child" : "") +
          (expanded ? " expanded" : "") +
          (current || expanded ? " current" : "") +
          (focused ? " focused" : "")
        }
        onContextMenu={e => {
          if (!(e.target as Element).closest("a,input")) {
            e.preventDefault();
            setMenu(id);
          }
        }}
      >
        <span className="cb-marker">
          {props.favorite ? (
            <Pin size={14} aria-label="Закреплено" />
          ) : (
            !row.temporary && <MessageSquareCheck size={14} aria-label="Companion" />
          )}
          {!row.temporary && (
            <input
              type="checkbox"
              aria-label={"Выбрать " + t.key}
              title={selectionLabel}
              disabled={disabled}
              checked={selected}
              onChange={toggleSelected}
            />
          )}
        </span>
        <div className="cb-text">
          <div className="cb-line">
            {props.queueLabel && <small>{props.queueLabel}</small>}
            <button
              className="cb-title"
              onClick={() => (live.primary ? open(live.primary) : expand())}
              title={live.primary ? threadHint : t.title}
            >
              {t.title}
            </button>
            {lifted && <small className="cb-project">{t.project}</small>}
          </div>
          <div className="cb-line cb-sub">
            {t.parent && !parentVisible && (
              <button onClick={() => showParent(t.parent)}>
                <CornerDownRight size={13} /> {t.parent.split("/")[1]}
              </button>
            )}
            <Cluster row={row} />
            <span className="cb-next" title={next}>
              {next}
            </span>
          </div>
        </div>
        <div className="cb-state">
          <div className="cb-quick">
            {quick && (
              <ToolButton
                label={run.paused ? "Продолжить" : "Пауза после текущего хода"}
                icon={run.paused ? Play : Pause}
                disabled={busy}
                onClick={change}
              />
            )}
            {editor && <ToolButton label="Запустить из треда" icon={Play} onClick={() => expand("launch")} />}
            {solo && (
              <ToolButton
                label={soloLabel}
                icon={Focus}
                aria-pressed={focused}
                disabled={busy}
                onClick={solo}
              />
            )}
            <ToolButton
              icon={props.favorite ? PinOff : Pin}
              label={pinLabel}
              onClick={props.toggleFavorite}
            />
          </div>
          {stage && (
            <button
              title={status.hint || stage}
              aria-label={stage}
              style={status.color ? { color: status.color } : undefined}
              className="cb-stage"
              data-tone={status.tone}
              onClick={status.click}
            >
              {stage}
              {row.progress && <Progress stage={run?.position || row.stage} />}
            </button>
          )}
        </div>
        <div className="cb-actions">
          {closing ? (
            <RefreshCw size={15} role="status" aria-label="Закрывается…" />
          ) : (
              live.primary
                ? live.count > 1 || live.running || (run && live.label === "Ждёт ответа")
                : !row.temporary
            ) ? (
            <ToolButton
              icon={live.primary ? MessageSquare : MessageSquarePlus}
              className={"cb-status " + (live.reason ? "wait" : live.running ? "running" : "")}
              label={threadLabel}
              onClick={() => (live.primary ? open(live.primary) : bind(id))}
            >
              {live.count > 1 && <small>{live.count}</small>}
            </ToolButton>
          ) : null}
          <ToolButton
            className="cb-chevron"
            icon={expanded ? ChevronUp : ChevronDown}
            label={expanded ? "Свернуть" : "Детали · " + t.title}
            aria-expanded={expanded}
            onClick={() => expand(expanded ? props.detail : "task")}
          />
          <ToolButton
            data-task-menu
            icon={EllipsisVertical}
            label={"Действия · " + (t.key || t.title)}
            aria-expanded={menu === id}
            onClick={() => setMenu(menu === id ? undefined : id)}
          />
        </div>
        {!expanded && !closing && !row.conflict && live.approval && run && tools?.decision?.(run.id, () => expand("run"))}
        {props.closeNotice}
        {menu === id && (
          <div className="cb-actions-menu cb-popup">
            <strong>{t.key || t.title}</strong>
            <button onClick={() => expand("task")}>Детали задачи</button>
            {editor && <button onClick={() => expand("launch")}>Запустить из треда…</button>}
            {quick && (
              <button disabled={busy} onClick={change}>
                {run.paused ? "Продолжить" : "Пауза после текущего хода"}
              </button>
            )}
            <button onClick={props.toggleFavorite}>{pinLabel}</button>
            {primary && (
              <>
                <button onClick={() => open(primary.id)}>Открыть тред рядом</button>
                <ActionMenu thread={primary} />
              </>
            )}
            {!row.temporary && (
              <>
                <button onClick={() => bind(id)}>Привязать тред…</button>
                <button
                  disabled={busy || closing || !!t.problem || !!model.data?.adding}
                  onClick={() => props.addChild(id)}
                >
                  <CornerDownRight size={15} />
                  Добавить подзадачу
                </button>
              </>
            )}
            {solo && (
              <button onClick={solo}>
                <Focus size={15} />
                {soloLabel}
              </button>
            )}
            {row.workspaces
              .filter(w => model.canOpen && !w.saved)
              .map(w => (
                <button key={w.id} onClick={() => folder(w.id)}>
                  Открыть папку · {w.path}
                </button>
              ))}
            {allowRegistration && <button onClick={() => props.register(row)}>Вести в Companion</button>}
            {row.pin && !run && (
              <button onClick={() => props.remove(row.pin!.threadId)}>Убрать тред с доски</button>
            )}
            {t.key && <button onClick={() => copy(t.key)}>Скопировать ключ</button>}
            {!row.temporary && (
              <button
                disabled={disabled}
                title={row.blocked || "Отправить в текущий чат поручение о закрытии и локальном коммите в main Companion"}
                onClick={props.close}
              >
                Закрыть в Companion
              </button>
            )}
          </div>
        )}
      </article>
      {expanded && (
        <aside className="cb-inspector">
          <div className="cb-inside">
            <PanelWidth />
            <div className="cb-line cb-inspector-head">
              <Cluster row={row} />
              <small>{t.project}</small>
              <div className="cb-actions">
                <ToolButton
                  icon={ChevronUp}
                  label="Предыдущая задача · ↑"
                  disabled={!props.previous}
                  onClick={props.previous}
                />
                <ToolButton
                  icon={ChevronDown}
                  label="Следующая задача · ↓"
                  disabled={!props.next}
                  onClick={props.next}
                />
                <ToolButton icon={X} label="Свернуть панель" onClick={() => expand(props.detail)} />
              </div>
            </div>
            <strong className="cb-inspector-title">{t.title}</strong>
            {tools && (runId || editor) && (
              <div className="cb-modes">
                {tab("task", "Задача")}
                {runId && tab("run", editor ? "Итог" : "Запуск")}
                {editor && tab("launch", "Запустить")}
              </div>
            )}
            {tools && detail === "launch" ? (
              tools.editor({
                row,
                threadId: row.launchThread,
                work: model.data,
                done: props.done,
                cancel: () => expand("launch"),
                register: () => props.register(row),
              })
            ) : tools && runId && detail === "run" ? (
              tools.card(runId)
            ) : (
              <>
                <TaskDetails {...props} soloLabel={soloLabel} />
                {allowRegistration && <button onClick={() => props.register(row)}>Вести в Companion</button>}
              </>
            )}
          </div>
        </aside>
      )}
    </>
  );
}

function TaskDetails({
  model,
  row,
  open,
  copy,
  folder,
  preview,
  bind,
  detach,
  focused,
  solo,
  soloLabel,
}: RowProps & { soloLabel: string }) {
  const { task: t, links, roots } = row;
  const { id } = t;
  return (
    <div className="cb-detail">
      {t.updated && <small>Обновлено {t.updated}</small>}
      {t.summary !== t.title && <p>{t.summary}</p>}
      <small>
        {links
          .filter(b => b.status)
          .map(b => b.hint)
          .join(" · ")}
      </small>
      {row.workspaces.map(w => (
        <div key={w.id} className="cb-work">
          {row.workspaces.length > 1 && <small>{row.related.find(t => t.id === w.id)?.displayTitle}</small>}
          <button
            style={{ color: model.colors?.worktree ?? undefined }}
            onClick={() => copy(w.path)}
            title="Скопировать путь"
          >
            {w.path} <Copy size={13} aria-hidden="true" />
          </button>
          {w.branch && (
            <button
              style={{ color: model.colors?.branch ?? undefined }}
              title="Скопировать ветку"
              onClick={() => copy(w.branch)}
            >
              {w.saved ? "Ветка при привязке worktree" : "Ветка"} · {w.branch}{" "}
              <Copy size={13} aria-hidden="true" />
            </button>
          )}
          {model.canOpen && !w.saved && (
            <ToolButton icon={FolderOpen} label="Открыть папку" onClick={() => folder(w.id)} />
          )}
        </div>
      ))}
      {row.conflict && <div className="wait">{row.conflict}</div>}
      {!row.temporary && row.blocked && <div className="wait">{row.blocked}</div>}
      <div className="cb-tools cb-docs" role="group" aria-label={"Документы и треды · " + t.key}>
        {t.docs.map(doc => (
          <ToolButton
            key={doc}
            icon={documentIcons[doc] ?? FileText}
            label={"Открыть рядом · " + doc}
            onClick={() => preview(id, doc)}
          />
        ))}
        {!row.temporary && (
          <ToolButton
            className="cb-attach"
            icon={MessageSquarePlus}
            label="Привязать тред"
            onClick={() => bind(id)}
          />
        )}
        {solo && <ToolButton icon={Focus} label={soloLabel} aria-pressed={focused} onClick={solo} />}
      </div>
      {row.related.map(thread => {
        const source = model.threads.find(item => item.id === thread.id);
        const root = roots.includes(thread.id);
        const reason = root && row.source.get(thread.id);
        return (
          <div className="cb-thread" key={thread.id}>
            <button onClick={() => open(thread.id)}>
              {!root && <CornerDownRight size={14} aria-hidden="true" />}
              {thread.displayTitle}
            </button>
            <small>
              {activityLabel(thread)}
              {reason && " · " + reason}
            </small>
            {source && <ActionMenu thread={source} />}
            {root && !row.temporary && (
              <ToolButton
                icon={Link2Off}
                label="Отвязать тред от задачи"
                onClick={() => detach(thread.id, id)}
              />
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
        .map(key =>
          row.temporary ? (
            <button key={key} onClick={() => open(key)}>
              {row.source.get(key) || key}
            </button>
          ) : (
            <button key={key} onClick={() => detach(key, id)}>
              Отвязать недоступный тред · {key}
            </button>
          ),
        )}
    </div>
  );
}
function activityLabel(t: Row["related"][number]) {
  if (t.isArchived) return "Архив";
  if (t.hasPendingInteraction) return "Ждёт ответа";
  if (t.status === "error" || t.queuedWork === "failed") return "Ошибка";
  return hasWork(t) ? "Работает" : "Свободен";
}
