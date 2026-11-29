import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  definePluginApp,
  experimental_useSidebarThreads,
  useBbContext,
  useBbNavigate,
  useComposers,
  useSdk,
  type PluginMessageActionContext,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import {
  buildFallbackThreadHref,
  buildMessageLink,
  tryCompleteDelivery,
  type ForwardMode,
  type PendingDelivery,
  type RetryState,
} from "./forward";
import { buildThreadTree, getThreadRowsFromTree } from "./thread-tree";
import "./app.css";

const actionTitle = "Переслать в чат…";
const rootPageSize = 30;
type Source = Pick<PluginMessageActionContext, "message" | "selectedText">;
type SourceRequest = { source: Source; retry?: RetryState };
type Destination = PendingDelivery<Source>;

let sourceState: SourceRequest | null = null;
const listeners = new Set<() => void>();

function showSource(next: SourceRequest | null) {
  sourceState = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function DeliveryWatcher({
  destination,
  onClear,
}: {
  destination: Destination;
  onClear: (target: Destination) => void;
}) {
  const { threadId: activeThreadId } = useBbContext();
  const composers = useComposers();
  const consumed = useRef(false);

  useEffect(() => {
    if (consumed.current) return;
    if (activeThreadId !== destination.threadId) return;
    const hasComposer = composers.some(
      ({ scope }) => scope.kind === "thread" && scope.threadId === destination.threadId,
    );
    if (!hasComposer) return;

    consumed.current = true;
    onClear(destination);
    const outcome = tryCompleteDelivery(destination, activeThreadId, composers);
    if (outcome === "insert-failed") {
      const error = "Не удалось заполнить поле ввода выбранного чата";
      toast.error(error);
      if (sourceState !== null) return;
      showSource({
        source: destination.source,
        retry: {
          threadId: destination.threadId,
          content: destination.content,
          mode: destination.mode,
          error,
        },
      });
    }
  }, [activeThreadId, composers, destination, onClear]);

  return null;
}

function MessageForward() {
  const requestState = useSyncExternalStore(subscribe, () => sourceState);
  const navigate = useBbNavigate();
  const [destination, setDestination] = useState<Destination | null>(null);
  const pending = useRef<Destination | null>(null);

  useEffect(() => {
    if (requestState && !requestState.retry && pending.current) {
      pending.current = null;
      setDestination(null);
    }
  }, [requestState]);

  useEffect(() => {
    if (!destination) return;
    const timeout = window.setTimeout(() => {
      if (pending.current !== destination) return;
      pending.current = null;
      setDestination(null);
      const error = "Не удалось открыть черновик выбранного чата";
      toast.error(error);
      if (sourceState !== null) return;
      showSource({
        source: destination.source,
        retry: {
          threadId: destination.threadId,
          content: destination.content,
          mode: destination.mode,
          error,
        },
      });
    }, 8_000);
    return () => window.clearTimeout(timeout);
  }, [destination]);

  function clearDestination(target: Destination) {
    if (pending.current === target) pending.current = null;
    setDestination(current => (current === target ? null : current));
  }

  function addToDraft(threadId: string, content: string, mode: ForwardMode, originSource: Source) {
    if (pending.current) return;
    const next: Destination = { threadId, content, mode, source: originSource };
    pending.current = next;
    showSource(null);
    setDestination(next);
    navigate.toThread(threadId);
  }

  const picker = requestState ? (
    <ThreadPicker
      key={JSON.stringify([
        requestState.source.message.threadId,
        requestState.source.message.id,
        requestState.source.selectedText,
        requestState.retry?.threadId ?? null,
        requestState.retry?.error ?? null,
      ])}
      request={requestState.source}
      retry={requestState.retry}
      busy={destination !== null}
      onChoose={(threadId, content, mode) => addToDraft(threadId, content, mode, requestState.source)}
    />
  ) : null;

  return (
    <>
      {destination && <DeliveryWatcher destination={destination} onClear={clearDestination} />}
      {picker}
    </>
  );
}

function useSourceHref(threadId: string, sidebarHref: string | undefined, linkable: boolean, sidebarLoading: boolean) {
  const sdk = useSdk();
  const [resolvedHref, setResolvedHref] = useState<string | null>();

  useEffect(() => {
    if (!linkable || sidebarHref || sidebarLoading) return;

    // Archived sources don't appear in the active sidebar.
    const controller = new AbortController();
    sdk.threads.get({ threadId, signal: controller.signal })
      .then(thread => {
        if (controller.signal.aborted) return;
        setResolvedHref(buildFallbackThreadHref(threadId, thread.projectId));
      })
      .catch(() => {
        if (!controller.signal.aborted) setResolvedHref(null);
      });

    return () => controller.abort();
  }, [linkable, sdk, sidebarHref, sidebarLoading, threadId]);

  return sidebarHref ?? resolvedHref;
}

function ThreadPicker({ request, retry, busy, onChoose }: {
  request: Source;
  retry?: RetryState;
  busy: boolean;
  onChoose: (threadId: string, content: string, mode: ForwardMode) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [rootLimit, setRootLimit] = useState(rootPageSize);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const { projects, status, threads } = experimental_useSidebarThreads();
  const sourceThread = threads.find(thread => thread.id === request.message.threadId);
  const sequence = request.message.experimental_messageSeq;
  // BB's optimistic user messages use sequence zero until they are recorded.
  const linkable = Number.isSafeInteger(sequence) && sequence > 0;
  const [mode, setMode] = useState<ForwardMode>(retry?.mode ?? (linkable ? "link" : "text"));
  const href = useSourceHref(request.message.threadId, sourceThread?.href, linkable, status === "loading");
  const linkHref = buildMessageLink(href, sequence, window.location.origin);
  const text = request.selectedText ?? request.message.text;
  const content = mode === "link"
    ? (linkHref ?? (retry?.mode === "link" ? retry.content : ""))
    : text;
  const search = query.trim().toLowerCase();
  const tree = useMemo(() => buildThreadTree(threads, projects), [threads, projects]);
  const { rows, hasMore } = getThreadRowsFromTree(tree, {
    sourceId: request.message.threadId,
    search,
    expanded,
    rootLimit,
  });

  function toggleChildren(threadId: string) {
    setExpanded(current => {
      const next = new Set(current);
      if (next.has(threadId)) next.delete(threadId);
      else next.add(threadId);
      return next;
    });
  }

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    searchInput.current?.focus();
    return () => element?.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="message-forward-picker"
      aria-label="Переслать в чат"
      onCancel={event => {
        event.preventDefault();
        showSource(null);
      }}
      onClick={event => {
        if (event.currentTarget === event.target) showSource(null);
      }}
    >
      <section>
        <header>
          <h2>Переслать в чат</h2>
          <button type="button" aria-label="Закрыть" onClick={() => showSource(null)}>×</button>
        </header>
        {retry && (
          <div className="message-forward-retry" role="alert">
            <span>{retry.error}</span>
            <button
              type="button"
              disabled={busy}
              onClick={() => onChoose(retry.threadId, retry.content, retry.mode)}
            >
              Повторить
            </button>
          </div>
        )}
        <div className="message-forward-form">
          <input
            ref={searchInput}
            type="search"
            aria-label="Поиск чата или проекта"
            placeholder="Поиск чата или проекта"
            value={query}
            onChange={event => {
              setQuery(event.target.value);
              setRootLimit(rootPageSize);
            }}
          />
          <div className="message-forward-modes" role="group" aria-label="Что добавить в черновик">
            <button
              type="button"
              disabled={!linkHref && retry?.mode !== "link"}
              aria-pressed={mode === "link"}
              onClick={() => setMode("link")}
            >
              Ссылка
            </button>
            <button type="button" disabled={!text.trim()} aria-pressed={mode === "text"} onClick={() => setMode("text")}>Текст</button>
          </div>
        </div>
        {mode === "link" && !linkHref && retry?.mode !== "link" && (
          <p role="status">
            {href === undefined ? "Загружаю ссылку…" : "Ссылка недоступна. Можно выбрать текст."}
          </p>
        )}
        <ul className="message-forward-targets">
          {rows.map((row, index) => {
            const { thread, rootProjectId, rootProjectName, otherProjectName, depth, hasChildren } = row;
            const isSource = thread.id === request.message.threadId;
            const isExpanded = expanded.has(thread.id);
            const title = thread.displayTitle + " · " + (otherProjectName ?? rootProjectName);
            return (
              <Fragment key={thread.id}>
                {rows[index - 1]?.rootProjectId !== rootProjectId && (
                  <li className="message-forward-project">{rootProjectName}</li>
                )}
                <li className="message-forward-row">
                  {depth > 0 && (
                    <span
                      aria-hidden="true"
                      className="message-forward-branch"
                      style={{ width: depth * 22 }}
                    />
                  )}
                  {hasChildren && !search ? (
                    <button
                      type="button"
                      className="message-forward-toggle"
                      aria-label={(isExpanded ? "Свернуть: " : "Развернуть: ") + thread.displayTitle}
                      aria-expanded={isExpanded}
                      onClick={() => toggleChildren(thread.id)}
                    >
                      <span aria-hidden="true">{isExpanded ? "▾" : "▸"}</span>
                    </button>
                  ) : <span className="message-forward-toggle" />}
                  <button
                    type="button"
                    className="message-forward-target"
                    title={thread.displayTitle}
                    aria-label={title}
                    disabled={isSource || busy || !content.trim()}
                    onClick={() => onChoose(thread.id, content, mode)}
                  >
                    <span>{thread.displayTitle}</span>
                    {otherProjectName && <small>{otherProjectName}</small>}
                  </button>
                </li>
              </Fragment>
            );
          })}
          {hasMore && (
            <li>
              <button type="button" onClick={() => setRootLimit(current => current + rootPageSize)}>
                Показать ещё
              </button>
            </li>
          )}
        </ul>
        {rows.length === 0 && (
          <p role="status">
            {status === "loading" ? "Загружаю чаты…" : status === "error" ? "Не удалось загрузить чаты" : "Чаты не найдены"}
          </p>
        )}
      </section>
    </dialog>
  );
}

export default definePluginApp(app => {
  app.slots.messageAction({
    id: "forward-message",
    title: actionTitle,
    icon: "ArrowTurnBackward",
    run: ({ message, selectedText }) => showSource({ source: { message, selectedText } }),
  });
  app.slots.experimental_appOverlay({ id: "message-forward", component: MessageForward });
});
