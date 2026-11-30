import {
  compactThreadRow,
  findSidebarThreadRow,
  parseWorkspaceRowDetails,
  readThreadRowLinks,
  sidebarBodySelector,
  sidebarThreadTitleSelector,
  stopThreadRowEvents,
  threadRowColor,
  threadRowColorVar,
  threadRowLinks,
  threadRowWorkspace,
  type ThreadLinkKind,
  type ThreadRowLink,
  type WorkspaceRowDetail,
} from '../../shared-ui/thread-row';

const contentAttr = 'data-section-style-compact-content';
const titleAttr = 'data-section-style-compact-title';
const transferredAttr = 'data-section-style-compact-transferred';
const actionOffset = '--section-style-compact-action-offset';
const actionWidth = '--section-style-compact-action-width';
const metadataSelector = '[data-thread-row-metadata]';
const stackedAttr = 'data-section-style-compact-stacked';
const indentVar = '--section-style-compact-indent';
const kindLabels: Record<ThreadLinkKind, string> = { jira: 'Jira', mr: 'GitLab MR' };
const metadataLabel = 'Метаданные треда';
const inlineBadgeSelector = ':scope > .section-style-compact-group';

function groupBadges(links: ThreadRowLink[], doc: Document) {
 const groups = new Map<ThreadLinkKind, HTMLElement>();
 for (const link of links) {
  let group = groups.get(link.kind);
  if (!group) {
   group = doc.createElement('span');
   group.className = 'section-style-compact-group';
   group.setAttribute('role', 'group');
   group.setAttribute('aria-label', kindLabels[link.kind]);
   groups.set(link.kind, group);
  }
  group.append(badge(link));
 }
 return [...groups.values()];
}

type Measurements = { badges: number[]; triggers: number[]; groupGap: number; badgeGap: number };

function measureBadges(cluster: HTMLElement, links: ThreadRowLink[]): Measurements {
 const doc = cluster.ownerDocument;
 const win = doc.defaultView!;
 const ruler = doc.createElement('span');
 ruler.className = 'section-style-compact-measure';
 ruler.setAttribute('aria-hidden', 'true');
 const groups = groupBadges(links, doc);
 const buttons = Array.from({ length: links.length + 1 }, (_, count) => {
  const button = menuButton(doc);
  button.textContent = overflowLabel(count);
  return button;
 });
 ruler.append(...groups, ...buttons);
 cluster.append(ruler);
 const badges = [...ruler.querySelectorAll('a')].map(link => link.getBoundingClientRect().width);
 const triggers = buttons.map(button => button.getBoundingClientRect().width);
 const groupGap = parseFloat(win.getComputedStyle(cluster).columnGap) || 0;
 const badgeGap = parseFloat(win.getComputedStyle(groups[0]).columnGap) || 0;
 ruler.remove();
 return { badges, triggers, groupGap, badgeGap };
}

function visibleCount(links: ThreadRowLink[], widths: Measurements, available: number, showDetails: boolean) {
 let used = 0;
 let count = 0;
 for (let i = 0; i < links.length; i++) {
  used += widths.badges[i] + (i === 0 ? 0 : links[i - 1].kind === links[i].kind ? widths.badgeGap : widths.groupGap);
  if (used > available) break;
  const remaining = links.length - i - 1;
  const triggerWidth = remaining || showDetails ? widths.groupGap + widths.triggers[remaining] : 0;
  if (used + triggerWidth <= available) count = i + 1;
 }
 return count;
}

type Menu = { button: HTMLButtonElement; popup: HTMLElement };
type Entry = {
 popupId: string; menu?: Menu;
 content: HTMLElement; title: HTMLElement; cluster: HTMLElement; signature: string;
 layout?: { linkSignature: string; measurements: Measurements };
 transferred: Set<Element>;
 anchor: HTMLElement; originalTitle: string | null; hoverTitle: string | null;
};

function badge({ anchor, kind, color }: ThreadRowLink) {
 const link = anchor.cloneNode(true) as HTMLAnchorElement;
 link.removeAttribute('id');
 link.classList.add('section-style-compact-badge');
 link.dataset.kind = kind;
 if (color) link.style.setProperty(threadRowColorVar, color);
 return link;
}

function menuButton(doc: Document) {
 const button = doc.createElement('button');
 button.type = 'button';
 button.className = 'section-style-compact-more';
 return button;
}

function overflowLabel(remaining: number) {
 return remaining ? `+${remaining}` : '···';
}

function createMenu(cluster: HTMLElement, popupId: string): Menu {
 const doc = cluster.ownerDocument;
 const button = menuButton(doc);
 button.title = metadataLabel;
 button.setAttribute('aria-label', metadataLabel);
 button.setAttribute('popovertarget', popupId);

 const popup = doc.createElement('div');
 popup.id = popupId;
 popup.className = 'section-style-compact-popup';
 popup.setAttribute('popover', 'auto');
 popup.setAttribute('role', 'group');
 button.addEventListener('click', () => {
  const rect = button.getBoundingClientRect();
  const win = doc.defaultView!;
  const maxWidth = Math.max(0, Math.min(320, win.innerWidth - 16));
  const spaceAbove = rect.top - 12;
  const spaceBelow = win.innerHeight - rect.bottom - 12;
  const opensAbove = spaceBelow < 240 && spaceAbove > spaceBelow;
  popup.style.left = `${Math.max(8, Math.min(rect.left, win.innerWidth - maxWidth - 8))}px`;
  popup.style.maxWidth = `${maxWidth}px`;
  popup.style.maxHeight = `${Math.max(0, Math.min(240, opensAbove ? spaceAbove : spaceBelow))}px`;
  popup.style.top = opensAbove ? '' : `${rect.bottom + 4}px`;
  popup.style.bottom = opensAbove ? `${win.innerHeight - rect.top + 4}px` : '';
 });
 cluster.append(button, popup);
 return { button, popup };
}

function fill(entry: Entry, links: ThreadRowLink[], workspace: WorkspaceRowDetail[], count: number, fullTitle: string) {
 const { cluster, popupId } = entry;
 const doc = cluster.ownerDocument;
 const rest = links.slice(count);
 for (const group of cluster.querySelectorAll(inlineBadgeSelector)) group.remove();
 cluster.prepend(...groupBadges(links.slice(0, count), doc));
 if (!rest.length && !workspace.length) {
  entry.menu?.button.remove();
  entry.menu?.popup.remove();
  entry.menu = undefined;
 } else {
  const { button, popup } = entry.menu ??= createMenu(cluster, popupId);
  button.textContent = overflowLabel(rest.length);
  renderMenu(popup, fullTitle, rest, workspace);
 }
}

function renderMenu(popup: HTMLElement, fullTitle: string, links: ThreadRowLink[], workspace: WorkspaceRowDetail[]) {
 const doc = popup.ownerDocument;
 popup.replaceChildren();
 popup.removeAttribute(fullTitle ? 'aria-label' : 'aria-labelledby');

 if (fullTitle) {
  const heading = doc.createElement('strong');
  heading.id = `${popup.id}-title`;
  heading.className = 'section-style-compact-popup-title';
  heading.textContent = fullTitle;
  popup.setAttribute('aria-labelledby', heading.id);
  popup.append(heading);
 } else {
  popup.setAttribute('aria-label', metadataLabel);
 }
 popup.append(...groupBadges(links, doc));
 if (workspace.length) {
  const details = doc.createElement('div');
  details.className = 'section-style-compact-workspace';
  for (const { kind, text, title, color } of workspace) {
   const line = doc.createElement('div');
   line.dataset.kind = kind;
   if (kind === 'note') {
    line.textContent = text;
   } else {
    const value = doc.createElement('span');
    value.textContent = text;
    if (title) value.title = title;
    if (color) value.style.color = color;
    line.append(kind === 'worktree' ? 'Worktree: ' : 'Ветка: ', value);
   }
   details.append(line);
  }
  popup.append(details);
 }
}

let nextPopupId = 0;

export function mountCompactRows(doc: Document, { preview, firstKind = 'jira' }: { preview?: HTMLElement; firstKind?: ThreadLinkKind } = {}) {
 const win = doc.defaultView!;
 const rows = new Map<HTMLElement, Entry>();
 let sidebar: HTMLElement | null = null;
 let frame = 0;
 const resize = typeof win.ResizeObserver === 'function' ? new win.ResizeObserver(schedule) : undefined;

 function remove(row: HTMLElement, entry: Entry) {
  resize?.unobserve(entry.content);
  resize?.unobserve(entry.cluster);
  row.style.removeProperty(actionOffset);
  row.style.removeProperty(actionWidth);
  row.removeAttribute(compactThreadRow);
  entry.content.removeAttribute(stackedAttr);
  entry.content.style.removeProperty(indentVar);
  entry.content.removeAttribute(contentAttr);
  entry.title.removeAttribute(titleAttr);
  for (const source of entry.transferred) source.removeAttribute(transferredAttr);
  entry.transferred.clear();
  entry.cluster.remove();
  if (entry.hoverTitle !== null && entry.anchor.title === entry.hoverTitle) {
   if (entry.originalTitle === null) entry.anchor.removeAttribute('title');
   else entry.anchor.title = entry.originalTitle;
  }
  rows.delete(row);
 }

 function syncTransferred(entry: Entry, next: Set<Element>) {
  for (const source of entry.transferred) {
   if (!next.has(source)) source.removeAttribute(transferredAttr);
  }
  for (const source of next) {
   if (!source.hasAttribute(transferredAttr)) source.setAttribute(transferredAttr, '');
  }
  entry.transferred = next;
 }

 function refresh() {
  frame = 0;
  const current = preview ?? doc.querySelector<HTMLElement>(sidebarBodySelector);
  if (sidebar !== current) sidebar?.removeAttribute('data-section-style-compact');
  sidebar = current;
  if (sidebar && !sidebar.hasAttribute('data-section-style-compact')) sidebar.setAttribute('data-section-style-compact', '');
  const visited = new Set<HTMLElement>();
  const anchorSelector = preview ? '[data-compact-preview-anchor]' : 'a[data-sidebar-thread-id]';
  for (const anchor of sidebar?.querySelectorAll<HTMLElement>(anchorSelector) ?? []) {
   const found = preview ? null : findSidebarThreadRow(anchor);
   const row = preview ? anchor.closest<HTMLElement>('[data-compact-preview-row]') : found?.row ?? null;
   const content = preview ? anchor.parentElement : found?.content ?? null;
   const heading = preview ? content?.querySelector<HTMLElement>(sidebarThreadTitleSelector) : found?.heading ?? null;
   const title = preview ? heading?.parentElement : found?.title ?? null;
   if (!row || !content || !heading || !title || !title.parentElement) continue;

   let entry = rows.get(row);
   if (entry && (entry.content !== content || entry.title !== title || entry.anchor !== anchor)) {
    remove(row, entry);
    entry = undefined;
   }
   if (!entry) {
    const cluster = doc.createElement('span');
    cluster.className = 'section-style-compact-links';
    if (preview) cluster.addEventListener('click', event => {
     if ((event.target as Element).closest('a')) event.preventDefault();
    });
    stopThreadRowEvents(cluster);
    rows.set(row, entry = {
     content,
     title,
     cluster,
     signature: '',
     transferred: new Set(),
     popupId: `section-style-metadata-${++nextPopupId}`,
     anchor,
     originalTitle: anchor.getAttribute('title'),
     hoverTitle: null,
    });
    resize?.observe(content);
    resize?.observe(cluster);
   }
   visited.add(row);
   if (!row.hasAttribute(compactThreadRow)) row.setAttribute(compactThreadRow, '');
   if (!content.hasAttribute(contentAttr)) content.setAttribute(contentAttr, '');
   if (!title.hasAttribute(titleAttr)) title.setAttribute(titleAttr, '');

   const fullTitle = heading.title || heading.textContent?.trim() || '';
   // BB's clickable overlay receives pointer events over the title text.
   if (anchor.title !== fullTitle) {
    if (anchor.title !== entry.hoverTitle) entry.originalTitle = anchor.getAttribute('title');
    anchor.title = fullTitle;
    entry.hoverTitle = fullTitle;
   }

   const links = readThreadRowLinks(content).sort((a, b) => Number(b.kind === firstKind) - Number(a.kind === firstKind));
   const { details: workspace, complete: workspaceComplete } = parseWorkspaceRowDetails(content);
   const transferred = new Set<Element>(links.map(link => link.group));
   if (workspaceComplete && workspace.length > 0) {
    const workspaceSource = content.querySelector(`[${threadRowWorkspace}]`);
    if (workspaceSource) {
     const wrapper = workspaceSource.closest('[data-bb-plugin="workspace-labels"]');
     transferred.add(wrapper && content.contains(wrapper) ? wrapper : workspaceSource);
    }
   }
   const stacked = links.length > 1;
   const metadata = content.querySelector<HTMLElement>(`:scope > * > ${metadataSelector}`);
   const metadataLine = metadata?.parentElement;
   const target = stacked ? metadataLine ?? content : title.parentElement;
   const focused = entry.cluster.contains(doc.activeElement) ? doc.activeElement as HTMLElement : null;
   const focusedUrl = focused?.closest<HTMLAnchorElement>('a')?.href;
   if (entry.cluster.parentElement !== target) {
    const before = stacked ? null : title.nextSibling;
    // State-preserving move keeps a live popover open in current Chromium.
    const host = target as HTMLElement & { moveBefore?(node: Node, before: Node | null): void };
    if (entry.cluster.isConnected && host.moveBefore) host.moveBefore(entry.cluster, before);
    else host.insertBefore(entry.cluster, before);
   }
   content.toggleAttribute(stackedAttr, stacked);

   const indent = stacked ? Math.max(0, heading.getBoundingClientRect().left - content.getBoundingClientRect().left) : 0;
   const indentValue = `${indent}px`;
   if (content.style.getPropertyValue(indentVar) !== indentValue) content.style.setProperty(indentVar, indentValue);

   const linkSignature = JSON.stringify(links.map(link => [link.kind, link.color, link.anchor.outerHTML]));
   const width = content.clientWidth;
   if (width && links.length && entry.layout?.linkSignature !== linkSignature) {
    entry.layout = { linkSignature, measurements: measureBadges(entry.cluster, links) };
   }
   const metadataWidth = stacked ? metadata?.getBoundingClientRect().width ?? 0 : 0;
   const metadataGap = metadataWidth ? parseFloat(win.getComputedStyle(entry.cluster).marginInlineStart) || 0 : 0;
   const budget = width - (stacked ? indent + metadataWidth + metadataGap : 72);
   const count = width && entry.layout
    ? visibleCount(links, entry.layout.measurements, budget, workspace.length > 0)
    : links.length;
   const signature = JSON.stringify([linkSignature, workspace, count, fullTitle]);
   if (signature !== entry.signature) {
    entry.signature = signature;
    fill(entry, links, workspace, count, fullTitle);
   }
   syncTransferred(entry, transferred);
   if (focused && focused !== doc.activeElement) {
    const popup = entry.menu?.popup;
    const selector = popup?.showPopover && popup.matches(':popover-open') ? 'a[href]' : `${inlineBadgeSelector} > a[href]`;
    const sameLink = focusedUrl && [...entry.cluster.querySelectorAll<HTMLAnchorElement>(selector)]
     .find(link => link.href === focusedUrl);
    const nextFocus = entry.cluster.contains(focused) ? focused : sameLink || entry.menu?.button || anchor;
    nextFocus.focus({ preventScroll: true });
   }
   const trailing = row.querySelector<HTMLElement>(':scope > [data-sidebar-thread-trailing]');
   const actions = trailing?.querySelector<HTMLElement>('.bb-sidebar-hover-actions');
   const offset = (stacked ? 0 : entry.cluster.offsetWidth) + (trailing?.offsetWidth ?? 0) + 8;
   for (const [property, pixels] of [[actionOffset, offset], [actionWidth, actions?.offsetWidth ?? 0]] as const) {
    const value = `${pixels}px`;
    if (row.style.getPropertyValue(property) !== value) row.style.setProperty(property, value);
   }
  }
  for (const [row, entry] of rows) if (!visited.has(row)) remove(row, entry);
 }

 function schedule() {
  if (!frame) frame = win.requestAnimationFrame(refresh);
 }

 const observer = new win.MutationObserver(records => {
  if (!sidebar?.isConnected || records.some(record => sidebar?.contains(record.target))) schedule();
 });
 observer.observe(preview ?? doc.body, { subtree: true, childList: true, characterData: true, attributes: true,
  attributeFilter: ['href', 'title', 'data-has-items', threadRowLinks, threadRowColor, threadRowWorkspace] });
 refresh();

 return () => {
  observer.disconnect();
  resize?.disconnect();
  win.cancelAnimationFrame(frame);
  sidebar?.removeAttribute('data-section-style-compact');
  for (const [row, entry] of rows) remove(row, entry);
 };
}
