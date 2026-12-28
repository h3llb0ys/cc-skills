import { useEffect, useRef, useState, useSyncExternalStore } from "react";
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
import { ThreadPicker } from "../shared-ui/thread-picker";
import { ColorPalette } from "../shared-ui/color-palette";
import "../shared-ui/color-palette.css";
import { menuColor, menuCss } from "./menu";
import "./app.css";

const actionTitle = "Переслать в чат…";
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

const colorKey = "message-forward.selection-color";

function subscribeColor(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener(colorKey, refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener(colorKey, refresh);
  };
}

function useMenuColor() {
  return useSyncExternalStore(subscribeColor, () => menuColor(localStorage.getItem(colorKey)));
}

function MenuSettings() {
  return <ColorPalette color={useMenuColor()} resetLabel="Фон BB" onChange={color => {
    localStorage.setItem(colorKey, color ?? "");
    window.dispatchEvent(new Event(colorKey));
  }} />;
}

function MessageForward() {
  const color = useMenuColor();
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
    <ForwardThreadPicker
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
      {color && <style>{menuCss(color)}</style>}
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

function ForwardThreadPicker({ request, retry, busy, onChoose }: {
  request: Source;
  retry?: RetryState;
  busy: boolean;
  onChoose: (threadId: string, content: string, mode: ForwardMode) => void;
}) {
  const { projects, status, threads } = experimental_useSidebarThreads();
  const sourceThread = threads.find(thread => thread.id === request.message.threadId);
  const sequence = request.message.experimental_messageSeq;
  // BB's optimistic user messages use sequence zero until they are recorded.
  const linkable = Number.isSafeInteger(sequence) && sequence > 0;
  const [mode, setMode] = useState<ForwardMode>(retry?.mode ?? (linkable ? "link" : "text"));
  const href = useSourceHref(request.message.threadId, sourceThread?.href, linkable, status === "loading");
  const linkHref = buildMessageLink(href, sequence, window.location.origin);
  const text = request.selectedText ?? request.message.text;
  const content = mode === "link" ? (linkHref ?? (retry?.mode === "link" ? retry.content : "")) : text;

  return <ThreadPicker title="Переслать в чат" threads={threads} projects={projects} status={status}
    sourceId={request.message.threadId} disabled={busy || !content.trim()}
    onClose={() => showSource(null)} onChoose={id => onChoose(id, content, mode)}
    beforeSearch={retry && <div className="message-forward-retry" role="alert">
      <span>{retry.error}</span>
      <button type="button" disabled={busy} onClick={() => onChoose(retry.threadId, retry.content, retry.mode)}>Повторить</button>
    </div>}
    searchActions={<div className="message-forward-modes" role="group" aria-label="Что добавить в черновик">
      <button type="button" disabled={!linkHref && retry?.mode !== "link"} aria-pressed={mode === "link"} onClick={() => setMode("link")}>Ссылка</button>
      <button type="button" disabled={!text.trim()} aria-pressed={mode === "text"} onClick={() => setMode("text")}>Текст</button>
    </div>}
    afterSearch={mode === "link" && !linkHref && retry?.mode !== "link" && <p role="status">
      {href === undefined ? "Загружаю ссылку…" : "Ссылка недоступна. Можно выбрать текст."}
    </p>} />;
}

export default definePluginApp(app => {
  app.slots.settingsSection({
    id: "selection-color",
    title: "Фон меню выделенного текста",
    description: "Цвет меню действий при выделении текста в чате на этом устройстве.",
    component: MenuSettings,
  });
  app.slots.messageAction({
    id: "forward-message",
    title: actionTitle,
    icon: "ArrowTurnBackward",
    run: ({ message, selectedText }) => showSource({ source: { message, selectedText } }),
  });
  app.slots.experimental_appOverlay({ id: "message-forward", component: MessageForward });
});
