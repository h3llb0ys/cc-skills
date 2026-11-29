import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { experimental_Icon as Icon, experimental_useRpcQuery, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { contract, defaults, labels, type BoardCard, type Signal } from "../contract";
import { useSubscriptions, useWatchRefresh } from "../hooks/use-subscriptions";
import { useAsyncAction } from "../hooks/use-async-action";
import { checkTime } from "../time";
import { Marker, type Colors } from "./status";
import { SubscriptionList } from "./subscriptions";
import { WatchEditor } from "./watch-editor";
import { OpenSource, sourceBase, usePreferredLink } from "./open-source";
import { ConnectionSettings } from "./connection-settings";
import { ReplyDraft } from "./reply-draft";

function Card({ item, handled, refresh }: { item: BoardCard; handled: boolean; refresh(): Promise<unknown> }) {
  const rpc = useRpc<typeof contract>();
  const [expanded, setExpanded] = useState(false);
  const marking = useAsyncAction(async () => {
    await rpc.call("setHandled", { id: item.id, revision: item.revision, handled: !handled });
    await refresh();
  });
  const [reply, setReply] = useState(false);
  const [edit, setEdit] = useState<string | null>(null);
  const [error, setError] = useState("");
  async function read() {
    if (item.opened) return;
    try { await rpc.call("readCard", { id: item.id, revision: item.revision }); setError(""); }
    catch (err) { setError(String(err)); }
  }
  const { link, loading } = usePreferredLink(item.url, read);
  return <article className="mm-board-card">
    <div className="mm-board-title">
      <button type="button" className="mm-icon" aria-expanded={expanded} aria-label={expanded ? "Свернуть подробности" : "Раскрыть подробности"}
        onClick={() => setExpanded(!expanded)}><Icon name={expanded ? "ChevronDown" : "ChevronRight"} aria-hidden /></button>
      {loading ? <span>{item.headline}</span> : <a className={item.opened ? "" : "mm-unread"} {...link}>{item.headline}</a>}
      <time dateTime={new Date(item.updated * 1000).toISOString()}>{checkTime.format(item.updated * 1000)}</time>
      <button type="button" className="mm-icon" disabled={marking.busy} title={handled ? "Вернуть во входящие" : "Отметить разобранным"}
        aria-label={handled ? "Вернуть во входящие" : "Отметить разобранным"}
        onClick={() => void marking.run()}><Icon name={handled ? "Undo2" : "Check"} aria-hidden /></button>
    </div>
    <div className="mm-board-detail" hidden={!expanded}>
      {<p>{item.body || item.headline}</p>}
      <div className="mm-board-meta"><small>{item.author && item.author + " · "}{item.source}</small><div className="mm-actions">
        {item.draft && <button aria-expanded={reply} onClick={() => { setReply(!reply); void read(); }}>
          <Icon name="Reply" aria-hidden /> {reply ? "Свернуть черновик" : "Показать черновик"}</button>}
        <OpenSource watch={{ url: item.url, title: item.headline }} onOpen={read} />
      </div></div>
      {item.draft && reply && <ReplyDraft url={item.url} text={edit ?? item.draft} update={setEdit} />}
    </div>
    {(error || marking.error) && <small role="alert">{error || marking.error}</small>}
  </article>;
}

const firstPage = { answer: 0, attention: 0, resolved: 0 };
export function Board({ colors, subscriptions, chat }: { colors: Colors; subscriptions?: number; chat?: string }) {
  const [offsets, setOffsets] = useState(firstPage);
  const [handled, setHandled] = useState(false);
  const query = experimental_useRpcQuery({ contract, method: "board",
    input: { ...offsets, ...(chat && { chat }), ...(handled && { handled }) } });
  useWatchRefresh(query.refetch);
  const [showResolved, setShowResolved] = useState(false);
  const data = query.data;
  useEffect(() => {
    if (!data) return;
    setOffsets(prev => {
      let changed = false;
      const next = { ...prev };
      for (const status of Object.keys(labels) as Signal[]) {
        if (prev[status] > 0 && prev[status] >= data[status].total) {
          next[status] = 0;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [data]);
  if (query.error) return <p role="alert">Не удалось загрузить входящие. <button onClick={() => void query.refetch()}>Повторить</button></p>;
  if (!data) return <p>Загрузка…</p>;
  const empty = Object.values(data).every(group => !group.total);
  return <><nav className="mm-tabs" aria-label="Состояние входящих">
    <button aria-pressed={!handled} onClick={() => { setHandled(false); setOffsets(firstPage); }}>Активные</button>
    <button aria-pressed={handled} onClick={() => { setHandled(true); setOffsets(firstPage); }}>Разобранные</button>
  </nav>
  {empty && <p>{handled ? "Разобранных вопросов пока нет." : subscriptions === 0
    ? "Подписок пока нет. Открой вкладку «Подписки» и нажми «+»."
    : "Пока нет вопросов, требующих внимания."}</p>}
  {(Object.keys(labels) as Signal[]).map(status => {
    const { total, rows } = data[status];
    if (!total && !offsets[status]) return null;
    const heading = <><Marker status={status} colors={colors} /> <small>{total}</small></>;
    const collapsed = status === "resolved" && !showResolved;
    function page(offset: number) { setOffsets(prev => ({ ...prev, [status]: Math.max(0, offset) })); }
    return <section className="mm-board-section" key={status} aria-label={labels[status]}>
      <h3>{status === "resolved" ? <button aria-expanded={showResolved} onClick={() => setShowResolved(!showResolved)}>
        <Icon name={showResolved ? "ChevronDown" : "ChevronRight"} aria-hidden /> {heading}</button> : heading}</h3>
      {!collapsed && <>{rows.map(item => <Card key={`${item.id}:${item.chat}`} item={item} handled={handled} refresh={query.refetch} />)}
        <div className="mm-actions">
          {offsets[status] > 0 && <button onClick={() => page(offsets[status] - 30)}>← Новее</button>}
          {rows.length > 0 && offsets[status] + rows.length < total && <button onClick={() => page(offsets[status] + rows.length)}>Ранее →</button>}
        </div></>}
    </section>;
  })}</>;
}

export function MattermostPanel({ subPath }: { subPath: string }) {
  const nav = useBbNavigate();
  const watches = useSubscriptions();
  const currentPath = useRef<string | null>(subPath);
  useLayoutEffect(() => {
    currentPath.current = subPath;
    return () => { currentPath.current = null; };
  }, [subPath]);
  const grouped = subPath === "threads";
  const editId = /^edit\/([a-f0-9]{20})$/.exec(subPath)?.[1];
  const editing = editId ? watches.data?.watches.find(w => w.id === editId) : undefined;
  const list = subPath === "list" || !!editId;
  const inbox = !list && !grouped;
  const last = Math.max(0, ...(watches.data?.watches ?? []).map(w => w.last_checked_at ?? 0));
  const affected = new Map<string, { server: string; issue: "server" | "configuration" | "expired"; ids: string[] }>();
  for (const watch of watches.data?.watches ?? []) {
    if (watch.paused || watch.suspended) continue;
    const issue = watch.connection_issue ??
      (watch.source_problem?.startsWith("Сессия Mattermost истекла.") ? "expired" : null);
    const server = sourceBase(watch.url);
    if (!issue || !server) continue;
    const key = issue + ":" + server;
    const group = affected.get(key) ?? { server, issue, ids: [] };
    group.ids.push(watch.id);
    affected.set(key, group);
  }
  const connectionProblems = [...affected.values()].filter(({ ids }) => ids.length > 1);
  const { data: connection } = experimental_useRpcQuery({
    contract, method: "sourceServer", input: null, enabled: connectionProblems.length > 0,
  });
  const affectedIds = new Set(connectionProblems.flatMap(({ ids }) => ids));
  const issueLabels = { expired: "Сессия истекла", server: "Подключён другой сервер",
    configuration: "Ошибка настройки подключения" };
  return <section className="mm-ui mm-panel mm-board">
    <header><h2>Mattermost</h2>{last > 0 && <small>Проверено {checkTime.format(last * 1000)}</small>}</header>
    <nav className="mm-tabs" aria-label="Mattermost">
      <button aria-pressed={inbox} onClick={() => nav.toPluginPanel("subscriptions")}>Входящие</button>
      <button aria-pressed={list} onClick={() => nav.toPluginPanel("subscriptions", { subPath: "list" })}>
        Подписки{watches.data && " · " + watches.data.watches.length}</button>
      <button aria-pressed={grouped} onClick={() => nav.toPluginPanel("subscriptions", { subPath: "threads" })}>По тредам BB</button>
    </nav>
    {connectionProblems.map(({ server, issue, ids }) => {
      const repair = connection === server || (connection === "" && issue === "configuration");
      return <details key={issue + ":" + server} className="mm-connection-problem">
        <summary title={server}>{issueLabels[issue]} · подписок: {ids.length}{repair && " · Настроить подключение"}</summary>
        {repair ? <ConnectionSettings expectedUrl={server} /> :
          <small>Сервер подписок: {server}. Проверь адрес в настройках подключения.</small>}
      </details>;
    })}
    {inbox ? <Board colors={watches.data?.colors ?? defaults} subscriptions={watches.data?.watches.length} />
      : editId ? (editing && !editing.paused
        ? <WatchEditor key={editId} watch={editing} close={() => {
            if (currentPath.current === subPath) nav.toPluginPanel("subscriptions", { subPath: "list" });
          }} />
        : <p>{watches.error ? "Не удалось загрузить подписку" : watches.isLoading ? "Загрузка…" : "Подписка недоступна для редактирования"}</p>)
      : <SubscriptionList query={watches} grouped={grouped} sharedProblems={affectedIds} />}
  </section>;
}
