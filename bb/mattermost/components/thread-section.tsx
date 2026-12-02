import { watchTitle } from "../contract";
import { useState } from "react";
import { OpenSource } from "./open-source";
import { WatchAction } from "./watch-action";
import { WatchEditor } from "./watch-editor";
import { experimental_Icon as Icon, experimental_InfoSection as InfoSection, useRealtime, useSettings } from "@get-bb/plugin-sdk/app";
import { PauseWatch } from "./pause-watch";
import { watchProblem, WatchMarker } from "./status";
import { useSubscriptions } from "../hooks/use-subscriptions";
import { WatchProgress } from "./watch-progress";
import { ThreadPreview } from "./thread-preview";

let previewRevision = 0;
const plural = new Intl.PluralRules("ru");
const subscriptions = { one: "подписка", few: "подписки", many: "подписок", other: "подписки",
  zero: "подписок", two: "подписки" };

function ThreadSubscriptions({ threadId, info }: { threadId: string; info?: boolean }) {
  const [editId, setEditId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [revision, setRevision] = useState(() => ++previewRevision);
  useRealtime("connection-changed", () => setRevision(++previewRevision));
  const query = useSubscriptions();
  if (!query.data) return null;
  const { watches, colors } = query.data;
  const rows = watches.filter(w => w.chat === threadId);
  if (!rows.length) return null;
  const canCollapse = rows.some(w => expanded.has(w.id));
  const links = <div className="mm-ui mm-context" aria-label="Подписки Mattermost этого треда">
    {info && <header className="mm-reader-header">
      <button type="button" aria-expanded={!collapsed} onClick={() => setCollapsed(value => !value)}>
        <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} className="mm-action-glyph" aria-hidden />
        {rows.length} {subscriptions[plural.select(rows.length)]}
      </button>
      {!collapsed && <button type="button" title="Свернуть все подписки" aria-label="Свернуть все подписки"
        aria-disabled={!canCollapse} onClick={() => {
          if (canCollapse) setExpanded(new Set());
        }}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
          strokeLinejoin="round" className="mm-action-glyph" aria-hidden="true">
          <path d="M3 5h8M3 12h8M3 19h8m4-14 3 3 3-3m-6 14 3-3 3 3" />
        </svg>
      </button>}
    </header>}
    {!collapsed && rows.map(w => {
      const title = watchTitle(w);
      const open = expanded.has(w.id);
      const accent = info ? w.accent : null;
      const issue = w.paused ? "Наблюдение завершено" : watchProblem(w) || (!w.schedule ? "Без расписания" : "");
      return <div key={w.id} className={info ? "mm-context-item mm-watch-accent" : "mm-context-item"}
        style={{ borderInlineStartColor: accent ?? undefined }} data-suspended={!!w.suspended && !w.paused}>
        <div className="mm-context-title">
          {info && <button type="button" aria-expanded={open} aria-label={(open ? "Свернуть: " : "Показать переписку: ") + title}
            title={open ? "Свернуть переписку" : "Показать переписку"} onClick={() => setExpanded(active => {
              const next = new Set(active);
              if (next.has(w.id)) next.delete(w.id);
              else next.add(w.id);
              return next;
            })}>
            <Icon name={open ? "ChevronDown" : "ChevronRight"} className="mm-action-glyph" aria-hidden />
          </button>}
          <span aria-label={w.kind === "channel" ? "Канал" : "Ветка"}>{w.kind === "channel" ? "#" : "↳"}</span>
          <WatchAction className="mm-context-name" watch={w} onEdit={() => setEditId(w.id)}>{title}</WatchAction>
          <PauseWatch watch={w} name={title || w.url} />
          <OpenSource watch={w} />
        </div>
        <div className={info && !open ? "mm-context-meta mm-context-compact" : "mm-context-meta"}>
          <WatchMarker watch={w} colors={colors} />
          <WatchProgress watch={w} />
        </div>
        {info && open && <ThreadPreview key={w.url + revision} watch={w} revision={revision} />}
        {issue && (!w.suspended || w.paused) && <small>{issue}</small>}
        {editId === w.id && !w.paused && <WatchEditor watch={w} close={() => setEditId(null)} />}
      </div>;
    })}
  </div>;
  return info ? <InfoSection label="Mattermost">{links}</InfoSection> : links;
}

export function ThreadSection({ threadId, info }: { threadId: string; info?: boolean }) {
  const settings = useSettings();
  if (settings.isLoading || settings.values?.showThreadSubscriptions === false) return null;
  return <ThreadSubscriptions key={threadId} threadId={threadId} info={info} />;
}
