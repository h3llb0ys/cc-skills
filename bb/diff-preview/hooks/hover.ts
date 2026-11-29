import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

import { parseFileLink, type FileLink } from "../file-link";

const listId = "thread-prompt-banner-git-body";
const rowSelector = `#${listId} button[aria-label^="Open "]`;
const previewSelector = "[data-diff-preview]";
const splitPaneSelector = "[data-split-pane-id]";
const closeDelay = 240;

export interface SplitPane {
  paneId: string;
  threadId: string | null;
}

export interface AnchorContext {
  panes: readonly SplitPane[] | null;
  fallbackThreadId: string | null;
}

export type InteractionKind = "pointer" | "focus";

export function createPresenceTracker() {
  const held = new Set<InteractionKind>();
  return {
    enter(kind: InteractionKind) {
      held.add(kind);
    },
    leave(kind: InteractionKind) {
      held.delete(kind);
      return held.size === 0;
    },
    reset() {
      held.clear();
    },
    isEmpty() {
      return held.size === 0;
    },
  };
}

export type Anchor =
  | {
      kind: "git";
      row: HTMLButtonElement;
      list: HTMLElement;
      path: string;
      threadId: string;
      paneId: string | null;
    }
  | {
      kind: "link";
      row: HTMLAnchorElement;
      list: HTMLElement;
      link: FileLink;
      href: string;
      threadId: string;
    };

function element(target: EventTarget | null) {
  return target instanceof Element ? target : null;
}

export function resolveGitThread(
  row: Pick<Element, "closest" | "ownerDocument">,
  panes: readonly SplitPane[] | null,
  fallbackThreadId: string | null,
): { threadId: string; paneId: string | null } | null {
  const paneEl = row.closest<HTMLElement>(splitPaneSelector);
  if (panes !== null) {
    if (paneEl) {
      const paneId = paneEl.getAttribute("data-split-pane-id");
      if (!paneId) return null;
      const threadId = panes.find(pane => pane.paneId === paneId)?.threadId ?? null;
      return threadId ? { threadId, paneId } : null;
    }
    if (panes.length > 1) return null;
  }
  // In single-pane mode useSidebarSplitLayout() is null even though BB still wraps the pane in data-split-pane-id.
  if (row.ownerDocument && row.ownerDocument.querySelectorAll(`#${listId}`).length > 1) return null;
  return fallbackThreadId ? { threadId: fallbackThreadId, paneId: null } : null;
}

export function findAnchor(target: EventTarget | null, context: AnchorContext): Anchor | null {
  const source = element(target);
  const row = source?.closest<HTMLButtonElement>(rowSelector);
  const list = row?.closest<HTMLElement>(`#${listId}`);
  const path = row?.getAttribute("aria-label")?.slice("Open ".length);
  if (row && list && path) {
    const resolved = resolveGitThread(row, context.panes, context.fallbackThreadId);
    return resolved ? { kind: "git", row, list, path, ...resolved } : null;
  }

  const linkRow = source?.closest<HTMLAnchorElement>('a[href^="file:///"]');
  const timelineRow = linkRow?.closest<HTMLElement>("[data-timeline-row-id]");
  const rowId = timelineRow?.getAttribute("data-timeline-row-id");
  const threadId = rowId && !rowId.includes(":child:")
    ? /^(thr_[a-z0-9_]+):/u.exec(rowId)?.[1]
    : undefined;
  const href = linkRow?.getAttribute("href");
  const link = href ? parseFileLink(href) : null;
  return linkRow && timelineRow && threadId && href && link
    ? { kind: "link", row: linkRow, list: timelineRow, link, href, threadId }
    : null;
}

function sameAnchor(first: Anchor | null, second: Anchor) {
  if (!first || first.row !== second.row) return false;
  if (first.kind === "git") {
    return second.kind === "git" &&
      first.path === second.path &&
      first.threadId === second.threadId &&
      first.paneId === second.paneId;
  }
  return second.kind === "link" && first.href === second.href && first.threadId === second.threadId;
}

export function isCurrentAnchor(anchor: Anchor, context?: AnchorContext) {
  const effectiveContext: AnchorContext = context ?? {
    panes: anchor.kind === "git" && anchor.paneId !== null
      ? [{ paneId: anchor.paneId, threadId: anchor.threadId }]
      : null,
    fallbackThreadId: anchor.threadId,
  };
  return anchor.row.isConnected &&
    anchor.list.contains(anchor.row) &&
    sameAnchor(findAnchor(anchor.row, effectiveContext), anchor) &&
    !anchor.row.closest("[hidden], [inert], [aria-hidden=true]");
}

function isPreview(target: EventTarget | null) {
  return Boolean(element(target)?.closest(previewSelector));
}

export function previewPosition(
  row: DOMRectReadOnly,
  list: DOMRectReadOnly,
  viewport: { width: number; height: number },
  overlay: boolean,
): CSSProperties | null {
  const margin = 8;
  if (row.width <= 0 || row.height <= 0 ||
      row.bottom <= Math.max(list.top, 0) ||
      row.top >= Math.min(list.bottom, viewport.height)) return null;

  const width = Math.min(720, list.width - 12, viewport.width - 2 * margin);
  if (width <= 0) return null;
  const left = Math.max(margin, Math.min(list.left + 6, viewport.width - margin - width));
  const gap = overlay ? 4 : 7;
  const aboveEdge = (overlay ? row.top : list.top) - gap;
  const belowEdge = (overlay ? row.bottom : list.bottom) + gap;
  const aboveSpace = aboveEdge - margin;
  const belowSpace = viewport.height - margin - belowEdge;
  const above = aboveSpace >= 170 || aboveSpace >= belowSpace;
  const maxHeight = Math.min(320, above ? aboveSpace : belowSpace);
  return maxHeight >= 65 ? {
    left,
    width,
    maxHeight,
    ...(above ? { bottom: viewport.height - aboveEdge } : { top: belowEdge }),
  } : null;
}

export function linkPreviewPosition(
  row: DOMRectReadOnly,
  viewport: { width: number; height: number },
): CSSProperties | null {
  const margin = 8;
  const gap = 4;
  if (row.width <= 0 || row.height <= 0 || row.bottom <= 0 || row.top >= viewport.height ||
      row.right <= 0 || row.left >= viewport.width) return null;
  const width = Math.min(560, viewport.width - 2 * margin);
  if (width <= 0) return null;
  const left = Math.max(margin, Math.min(row.left, viewport.width - margin - width));
  const aboveSpace = row.top - gap - margin;
  const belowSpace = viewport.height - row.bottom - gap - margin;
  const below = belowSpace >= 170 || belowSpace >= aboveSpace;
  const maxHeight = Math.min(320, below ? belowSpace : aboveSpace);
  return maxHeight >= 65 ? {
    left, width, maxHeight,
    ...(below ? { top: row.bottom + gap } : { bottom: viewport.height - row.top + gap }),
  } : null;
}

export function useHoveredFile(
  gitEnabled: boolean,
  linksEnabled: boolean,
  delay: number,
  threadId: string | null,
  panes: readonly SplitPane[] | null,
) {
  const panesKey = panes ? panes.map(pane => `${pane.paneId}:${pane.threadId ?? ""}`).join("|") : "";
  const layoutKey = `${threadId ?? ""}|${panesKey}`;
  const [hover, setHover] = useState<{ anchor: Anchor; layoutKey: string } | null>(null);
  const closeRef = useRef<(() => void) | null>(null);
  const panesRef = useRef(panes);
  panesRef.current = panes;
  const dismiss = useCallback(() => closeRef.current?.(), []);

  useEffect(() => {
    setHover(null);
    const hasThread = Boolean(threadId || panesRef.current?.some(pane => pane.threadId));
    if ((!gitEnabled && !linksEnabled) || !hasThread) return;

    const currentContext = (): AnchorContext => ({ panes: panesRef.current, fallbackThreadId: threadId });
    const targetAnchor = (target: EventTarget | null) => {
      const anchor = findAnchor(target, currentContext());
      return anchor && (anchor.kind === "git" ? gitEnabled : linksEnabled) ? anchor : null;
    };

    let opening: number | undefined;
    let closing: number | undefined;
    let active: Anchor | null = null;
    let pending: Anchor | null = null;
    const presence = createPresenceTracker();

    const kindOf = (event: PointerEvent | FocusEvent): InteractionKind =>
      "pointerType" in event ? "pointer" : "focus";
    const cancelClose = () => window.clearTimeout(closing);
    const close = () => {
      window.clearTimeout(opening);
      cancelClose();
      pending = null;
      active = null;
      presence.reset();
      setHover(null);
    };
    closeRef.current = close;
    const enter = (event: PointerEvent | FocusEvent) => {
      const kind = kindOf(event);
      if (kind === "pointer" && "pointerType" in event && event.pointerType !== "mouse" && event.pointerType !== "pen") {
        return;
      }
      if (isPreview(event.target)) {
        presence.enter(kind);
        cancelClose();
        return;
      }
      const anchor = targetAnchor(event.target);
      if (!anchor) return;
      cancelClose();
      if (sameAnchor(active, anchor)) {
        presence.enter(kind);
        return;
      }
      if (sameAnchor(pending, anchor)) {
        presence.enter(kind);
        return;
      }
      if (sameAnchor(targetAnchor(event.relatedTarget), anchor)) return;
      close();
      presence.enter(kind);
      if (kind === "pointer" && document.activeElement && anchor.row.contains(document.activeElement)) {
        presence.enter("focus");
      }
      pending = anchor;
      opening = window.setTimeout(() => {
        pending = null;
        if (!isCurrentAnchor(anchor, currentContext()) || presence.isEmpty()) return;
        active = anchor;
        setHover({ anchor, layoutKey });
      }, delay);
    };
    const leave = (event: PointerEvent | FocusEvent) => {
      const kind = kindOf(event);
      if (kind === "pointer" && "pointerType" in event && event.pointerType !== "mouse" && event.pointerType !== "pen") {
        return;
      }
      const row = targetAnchor(event.target)?.row;
      const nextRow = targetAnchor(event.relatedTarget)?.row;
      if ((!row && !isPreview(event.target)) ||
          (row && row === nextRow) ||
          (isPreview(event.target) && isPreview(event.relatedTarget))) return;
      if (isPreview(event.relatedTarget) || (nextRow && (nextRow === active?.row || nextRow === pending?.row))) return;
      if (!presence.leave(kind)) return;
      window.clearTimeout(opening);
      pending = null;
      cancelClose();
      closing = window.setTimeout(close, closeDelay);
    };
    const click = (event: MouseEvent) => {
      if (!isPreview(event.target)) close();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    document.addEventListener("pointerover", enter, options);
    document.addEventListener("pointerout", leave, options);
    document.addEventListener("focusin", enter, options);
    document.addEventListener("focusout", leave, options);
    document.addEventListener("click", click, options);
    document.addEventListener("keydown", key, options);
    window.addEventListener("blur", close, { signal: controller.signal });
    return () => {
      closeRef.current = null;
      controller.abort();
      window.clearTimeout(opening);
      cancelClose();
    };
  }, [gitEnabled, linksEnabled, delay, threadId, layoutKey]);

  const anchor = hover && hover.layoutKey === layoutKey ? hover.anchor : null;
  const enabled = anchor?.kind === "git" ? gitEnabled : linksEnabled;
  return { anchor: enabled ? anchor : null, dismiss };
}

export function usePreviewPosition(anchor: Anchor, overlay: boolean, dismiss: () => void) {
  const [position, setPosition] = useState<CSSProperties | null>(null);
  useEffect(() => {
    const update = () => {
      const row = anchor.row.getBoundingClientRect();
      const scrollArea = anchor.kind === "git" ? anchor.row.closest("ul")?.getBoundingClientRect() : null;
      if (!isCurrentAnchor(anchor) ||
          (scrollArea && (row.bottom <= scrollArea.top || row.top >= scrollArea.bottom))) {
        dismiss();
        return;
      }
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const next = anchor.kind === "git"
        ? previewPosition(row, anchor.list.getBoundingClientRect(), viewport, overlay)
        : linkPreviewPosition(row, viewport);
      if (!next && anchor.kind === "link") {
        dismiss();
        return;
      }
      setPosition(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    };
    update();
    document.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    const resize = new ResizeObserver(update);
    resize.observe(anchor.list);
    resize.observe(anchor.row);
    const mutation = new MutationObserver(update);
    // Observe the anchor's ancestors so closing the native card also closes the preview.
    for (let node: HTMLElement | null = anchor.row; node; node = node.parentElement) {
      mutation.observe(node, {
        childList: true,
        attributes: true,
        attributeFilter: ["aria-label", "aria-hidden", "data-split-pane-id", "data-timeline-row-id", "hidden", "href", "inert"],
      });
    }
    return () => {
      mutation.disconnect();
      resize.disconnect();
      document.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, [anchor, overlay, dismiss]);
  return position;
}
