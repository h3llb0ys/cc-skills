import {
  BookOpen,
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
import { ToolButton } from "./tool-button";
import { mrUrl, type Badge } from "./task-board-model";
import { hasWork } from "./task-contract";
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
      {b.text}
      {b.stale && " · ?"}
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
        if (e.currentTarget.open) e.currentTarget.querySelector(".cb-popup")?.scrollIntoView({ block: "nearest" });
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
  return (
    <span className="cb-cluster">
      {!hasJira && <code>{row.task.key}</code>}
      {row.links.slice(0, count).map(b => (
        <LinkBadge key={b.url} badge={b} />
      ))}
      {!!more.length && <More links={more} />}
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
    <i className="cb-ring" style={{ background: `conic-gradient(currentColor ${percent}%, var(--cb-hover) 0)` }} />
  );
}

type RowProps = {
  model: BoardModel;
  row: Row;
  lifted: boolean;
  expanded: boolean;
  selected: boolean;
  closing: boolean;
  current: boolean;
  focused: boolean;
  parentVisible: boolean;
  busy: boolean;
  menu?: string;
  setMenu(id?: string): void;
  solo?: () => void;
  toggleSelected(): void;
  expand(): void;
  open(id: string): void;
  showParent(id: string): void;
  bind(id: string): void;
  addChild(id: string): void;
  detach(thread: string, id: string): void;
  copy(text: string): void;
  folder(thread: string): void;
  preview(id: string, file: string): void;
};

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
  const { task: t, live, ticket } = row;
  const stage = row.stage || (ticket?.status && ticket.status + (ticket.stale ? " · ?" : ""));
  const stageHint = row.run?.label
    ? [row.run.paused && "Пауза", row.run.position, row.run.label].filter(Boolean).join(" · ")
    : row.stage || ticket?.hint;
  const { id } = t;
  const reason = live.reason === t.title ? live.label : live.reason;
  const next =
    t.problem ||
    (lifted && reason) ||
    t.next ||
    t.summary.replace(/\[([^\]]+)\]\(https:\/\/[^)]+\)/g, "$1") ||
    "Открыть сведения";
  const soloLabel = focused ? "Выйти из Solo" : "Solo · Треды задачи и все сабтреды";
  const primary = model.threads.find(t => t.id === live.primary);
  const threadName = row.related.find(t => t.id === live.primary)?.displayTitle ?? live.primary;
  const threadHint = threadName ? "Открыть тред рядом · " + threadName : "Привязать тред";
  const threadLabel = [live.label, threadHint, live.count > 1 ? "Тредов · " + live.count : ""]
    .filter(Boolean)
    .join(" · ");
  const selectionLabel = row.blocked || (selected ? "Снять выбор" : "Выбрать для закрытия");
  const disabled = !!row.blocked || closing || busy;
  return (
    <article
      data-task={id}
      className={
        "cb-row" +
        (parentVisible ? " child" : "") +
        (expanded ? " expanded" : "") +
        (current ? " current" : "") +
        (focused ? " focused" : "")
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
        title={selectionLabel}
        disabled={disabled}
        checked={selected}
        onChange={toggleSelected}
      />
      <div className="cb-text">
        <div className="cb-line">
          <button className="cb-title" aria-expanded={expanded} onClick={expand} title={t.title}>
            {t.title === t.key ? "Сведения о задаче" : t.title}
          </button>
          {lifted && <small className="cb-project">{t.project}</small>}
        </div>
        <div className="cb-line cb-sub">
          {lifted && <small className="cb-project">{t.project} · </small>}
          {t.parent && !parentVisible && (
            <button onClick={() => showParent(t.parent)}>
              <CornerDownRight size={13} /> {t.parent.split("/")[1]}
            </button>
          )}
          <span className="cb-next" title={next}>
            {next}
          </span>
        </div>
      </div>
      <Cluster row={row} />
      {stage && (
        <button
          title={stageHint}
          aria-label={stageHint}
          style={row.stage ? undefined : { color: ticket?.color }}
          className="cb-stage"
          data-tone={stageTone(row.run?.label || stage)}
          onClick={() => (row.progress ? open(row.progress) : expand())}
        >
          {row.progress && <Progress stage={stage} />}
          {stage}
        </button>
      )}
      <div className="cb-actions">
        {closing ? (
          <RefreshCw size={15} role="status" aria-label="Закрывается…" />
        ) : (
          <ToolButton
            icon={live.primary ? MessageSquare : MessageSquarePlus}
            className={"cb-status " + (live.reason ? "wait" : live.running ? "running" : "")}
            label={threadLabel}
            onClick={() => (live.primary ? open(live.primary) : bind(id))}
          >
            {live.count > 1 && <small>{live.count}</small>}
          </ToolButton>
        )}
        <ToolButton
          data-task-menu
          icon={EllipsisVertical}
          label={"Действия · " + t.key}
          aria-expanded={menu === id}
          onClick={() => setMenu(menu === id ? undefined : id)}
        />
      </div>
      {menu === id && (
        <div className="cb-actions-menu cb-popup">
          <strong>{t.key}</strong>
          {primary && (
            <>
              <button onClick={() => open(primary.id)}>Открыть тред рядом</button>
              <ActionMenu thread={primary} />
            </>
          )}
          {!row.temporary && <>
            <button onClick={() => bind(id)}>Привязать тред…</button>
            <button disabled={busy || closing || !!t.problem || !!model.data?.adding}
              onClick={() => props.addChild(id)}><CornerDownRight size={15} />Добавить подзадачу</button>
          </>}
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
          <button onClick={() => copy(t.key)}>Скопировать ключ</button>
          {!row.temporary && <button disabled={disabled} onClick={toggleSelected}>{selectionLabel}</button>}
        </div>
      )}
      {expanded && <TaskDetails {...props} soloLabel={soloLabel} />}
    </article>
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
      <p>{t.summary}</p>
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
              {w.saved ? "Ветка при привязке worktree" : "Ветка"} · {w.branch} <Copy size={13} aria-hidden="true" />
            </button>
          )}
          {model.canOpen && !w.saved && (
            <ToolButton icon={FolderOpen} label="Открыть папку" onClick={() => folder(w.id)} />
          )}
        </div>
      ))}
      {row.blocked && <div className="wait">{row.blocked}</div>}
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
          <ToolButton className="cb-attach" icon={MessageSquarePlus} label="Привязать тред" onClick={() => bind(id)} />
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
              <ToolButton icon={Link2Off} label="Отвязать тред от задачи" onClick={() => detach(thread.id, id)} />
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
          row.temporary ? (
            <button key={key} onClick={() => open(key)}>{row.source.get(key) || key}</button>
          ) : (
            <button key={key} onClick={() => detach(key, id)}>Отвязать недоступный тред · {key}</button>
          )
        ))}
    </div>
  );
}
function activityLabel(t: Row["related"][number]) {
  if (t.isArchived) return "Архив";
  if (t.hasPendingInteraction) return "Ждёт ответа";
  if (t.status === "error" || t.queuedWork === "failed") return "Ошибка";
  return hasWork(t) ? "Работает" : "Свободен";
}
