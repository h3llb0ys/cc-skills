export type ForwardMode = "link" | "text";

export interface RetryState {
  threadId: string;
  content: string;
  mode: ForwardMode;
  error: string;
}

export interface ComposerLike {
  scope: { kind: string; threadId?: string };
  insert(content: string, options: { at: "end"; block: true }): void;
  focus(): void;
}

export interface PendingDelivery<TSource> {
  threadId: string;
  content: string;
  mode: ForwardMode;
  source: TSource;
}

export function buildFallbackThreadHref(threadId: string, projectId: string): string {
  const path = "/threads/" + encodeURIComponent(threadId);
  return projectId === "proj_personal"
    ? path
    : "/projects/" + encodeURIComponent(projectId) + path;
}

export function buildMessageLink(
  href: string | null | undefined,
  sequence: number | undefined,
  origin: string,
): string | null {
  if (!href || !Number.isSafeInteger(sequence) || (sequence ?? 0) <= 0) return null;
  const link = new URL(href, origin);
  link.hash = "msg=" + sequence;
  return link.href;
}

export function deliverToComposer(composer: Pick<ComposerLike, "insert" | "focus">, content: string): boolean {
  try {
    composer.insert(content, { at: "end", block: true });
  } catch {
    return false;
  }
  try {
    composer.focus();
  } catch {
    // Content is already inserted; focus failures must not re-open retry.
  }
  return true;
}

export function tryCompleteDelivery<TSource>(
  destination: PendingDelivery<TSource>,
  activeThreadId: string | null,
  composers: readonly ComposerLike[],
): "waiting" | "delivered" | "insert-failed" {
  if (activeThreadId !== destination.threadId) return "waiting";
  const composer = composers.find(
    ({ scope }) => scope.kind === "thread" && scope.threadId === destination.threadId,
  );
  if (!composer) return "waiting";
  return deliverToComposer(composer, destination.content) ? "delivered" : "insert-failed";
}
