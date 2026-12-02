import { experimental_useRpcMutation, experimental_useRpcQuery } from "@get-bb/plugin-sdk/app";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { contract, type PreviewPage, type PreviewPost, type Watch } from "../contract";
import { usePreferredLink } from "./open-source";

function comparePosts(a: PreviewPost, b: PreviewPost) {
  return Date.parse(a.time) - Date.parse(b.time) || a.id.localeCompare(b.id);
}

const postTime = new Intl.DateTimeFormat("ru", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function Message({ post, original, open, onToggle }: {
  post: PreviewPost; original?: boolean; open?: boolean; onToggle?(): void;
}) {
  const { link, loading } = usePreferredLink(post.url);
  const emoji = Object.entries(post.reactions);
  return <article className="mm-reader-post" data-original={original}>
    <header><strong>{post.author}</strong>
      {loading ? <time dateTime={post.time}>{postTime.format(new Date(post.time))}</time> :
        <a {...link} title="Открыть сообщение"><time dateTime={post.time}>{postTime.format(new Date(post.time))}</time></a>}
      {post.edited && <small>Изменено</small>}
    </header>
    <div className="mm-reader-text">{post.message}</div>
    {post.files.map(file => <small key={file.id} className="mm-reader-file">📎 {file.name || "Вложение"}</small>)}
    {emoji.length > 0 && <div className="mm-reader-reactions">{emoji.map(([name, count]) =>
      <small key={name}>:{name}: {count}</small>)}</div>}
    {onToggle && (open || !!post.replies) && <button type="button" aria-expanded={open} onClick={onToggle}>Ответы · {post.replies ?? 0}</button>}
  </article>;
}

export function ThreadPreview({ watch, root, revision }: { watch: Watch; root?: string; revision: number }) {
  const input = { id: watch.id, chat: watch.chat, ...(root ? { root } : {}), revision };
  const latest = experimental_useRpcQuery({ contract, method: "preview", input });
  const older = experimental_useRpcMutation({ contract, method: "preview" });
  const [history, setHistory] = useState<PreviewPage & { posts: PreviewPost[] }>();
  const [displayed, setDisplayed] = useState(latest.data);
  const [openRoot, setOpenRoot] = useState<string>();
  const [pinned, setPinned] = useState(true);
  const scroll = useRef<HTMLDivElement>(null);
  const prepend = useRef<number | null>(null);
  const current = latest.data;
  const busy = older.isPending || latest.isFetching;
  const channel = watch.kind === "channel" && !root;
  const refresh = useRef(latest.refetch);
  refresh.current = latest.refetch;
  useEffect(() => {
    if (older.isPending) return;
    const timer = window.setInterval(() => { if (!document.hidden) void refresh.current(); }, 60_000);
    return () => window.clearInterval(timer);
  }, [older.isPending]);

  const last = displayed?.posts.at(-1);
  const newCount = current !== displayed && last ? current?.posts.filter(post => comparePosts(post, last) > 0).length ?? 0 : 0;

  useLayoutEffect(() => {
    if (!current || current === displayed || older.isPending || (!pinned && newCount)) return;
    if ((!current.before && !current.channel_cursor)
        || (newCount > 0 && current.posts[0]?.id !== displayed?.posts[0]?.id)) {
      setHistory(undefined);
    }
    setDisplayed(current);
  }, [current, displayed, older.isPending, pinned, newCount]);

  // Channel pages can overlap when Mattermost batches posts with the same timestamp.
  const first = displayed?.posts[0];
  const byId = new Map((history?.posts ?? []).filter(post => first && (channel
    ? Date.parse(post.time) <= Date.parse(first.time)
    : comparePosts(post, first) < 0)).map(post => [post.id, post]));
  for (const post of displayed?.posts ?? []) byId.set(post.id, post);
  const posts = [...byId.values()].sort(comparePosts);
  const page = history ?? displayed;

  useLayoutEffect(() => {
    const view = scroll.current;
    if (!view) return;
    if (prepend.current !== null) {
      view.scrollTop = view.scrollHeight - prepend.current;
      prepend.current = null;
    } else if (pinned) {
      view.scrollTop = view.scrollHeight;
    }
  }, [displayed, history, pinned]);

  async function loadOlder(page: PreviewPage) {
    try {
      const next = await older.mutate({ ...input, before: page.before, channel_cursor: page.channel_cursor });
      const view = scroll.current;
      if (view) prepend.current = view.scrollHeight - view.scrollTop;
      const visible = new Set(displayed?.posts.map(post => post.id));
      const earlier = next.posts.filter(post => !visible.has(post.id));
      setHistory(existing => ({ posts: [...earlier, ...(existing?.posts ?? [])],
        before: next.before, channel_cursor: next.channel_cursor }));
    } catch {
      // The RPC hook retains the error and allows retry with the same cursor.
    }
  }

  if (!current && !latest.error) return <p className="mm-reader">Загрузка переписки…</p>;
  return <div className="mm-reader">
    {latest.error && <p role="alert">{displayed && "Не удалось обновить переписку. "}{latest.error.message}{" "}
      <button type="button" disabled={busy} onClick={() => void latest.refetch()}>Повторить</button>
    </p>}
    {!root && displayed?.root && <Message post={displayed.root} original />}
    {(page?.before || page?.channel_cursor) && <button type="button" disabled={busy} onClick={() => void loadOlder(page)}>
      {older.isPending ? "Загружаем…" : "Загрузить предыдущие"}
    </button>}
    {older.error && <small role="alert">{older.error.message}</small>}
    <div ref={scroll} className="mm-reader-scroll" tabIndex={posts.length ? 0 : undefined}
      onScroll={event => {
        const view = event.currentTarget;
        setPinned(view.scrollHeight - view.scrollTop - view.clientHeight < 12);
      }}>
      {displayed && !posts.length && <small>{channel ? "В канале пока нет сообщений" : "В ветке пока нет ответов"}</small>}
      {posts.map(post => <div key={post.id}>
        <Message post={post} open={openRoot === post.id}
          onToggle={channel ? () => setOpenRoot(openRoot === post.id ? undefined : post.id) : undefined} />
        {openRoot === post.id && <ThreadPreview key={post.id} watch={watch} root={post.id} revision={revision} />}
      </div>)}
    </div>
    {newCount > 0 && <button type="button" onClick={() => setPinned(true)}>↓ Новые сообщения · {newCount}</button>}
  </div>;
}
