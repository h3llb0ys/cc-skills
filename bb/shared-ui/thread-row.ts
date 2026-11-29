// Shared markup contract between independently bundled sidebar plugins.
export type ThreadLinkKind = 'jira' | 'mr';

export const sidebarBodySelector = '[data-testid="app-sidebar-body"]';
export const sidebarRowSelector = '[data-sidebar-rename-row]';
export const sidebarThreadAnchorSelector = '[data-sidebar-thread-id]';
export const sidebarThreadTitleSelector = '.bb-thread-title';

export const threadRowLinks = 'data-bb-thread-row-links';
export const threadRowColor = 'data-bb-thread-row-color';
export const threadRowColorVar = '--jira-task-color';
export const threadRowWorkspace = 'data-bb-thread-row-workspace';
export const compactThreadRow = 'data-bb-compact-thread-row';

export type SidebarThreadRow = {
  anchor: HTMLElement;
  threadId: string;
  row: HTMLElement | null;
  content: HTMLElement;
  heading: HTMLElement;
  title: HTMLElement;
};

export function findSidebarThreadRow(anchor: HTMLElement): SidebarThreadRow | null {
  const threadId = anchor.dataset.sidebarThreadId;
  const content = anchor.parentElement;
  const heading = content?.querySelector<HTMLElement>(sidebarThreadTitleSelector);
  const title = heading?.parentElement;
  if (!threadId || !content || !heading || !title) return null;
  const row = anchor.closest<HTMLElement>(sidebarRowSelector);
  return { anchor, threadId, row, content, heading, title };
}

export function threadRowLinkGroup(kind: ThreadLinkKind) {
  return { [threadRowLinks]: kind };
}

export function stopThreadRowEvents(node: HTMLElement) {
  for (const type of ['click', 'dblclick', 'pointerdown', 'keydown']) {
    node.addEventListener(type, event => event.stopPropagation());
  }
}

export function createThreadRowLink(doc: Document, href: string, title: string, ariaLabel = title) {
  const link = doc.createElement('a');
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.title = title;
  link.setAttribute('aria-label', ariaLabel);
  stopThreadRowEvents(link);
  return link;
}

export type WorkspaceRowDetail = {
  kind: 'worktree' | 'branch' | 'note';
  text: string;
  title?: string;
  color?: string | null;
};

export function workspaceRowDetails(details: WorkspaceRowDetail[]) {
  return { [threadRowWorkspace]: JSON.stringify(details) };
}

export function parseWorkspaceRowDetails(content: Element): { details: WorkspaceRowDetail[]; complete: boolean } {
  const data = content.querySelector(`[${threadRowWorkspace}]`)?.getAttribute(threadRowWorkspace);
  if (!data) return { details: [], complete: true };
  try {
    const parsed: unknown = JSON.parse(data);
    if (!Array.isArray(parsed)) return { details: [], complete: false };
    const details = parsed.filter((item): item is WorkspaceRowDetail => {
      if (typeof item !== 'object' || item === null) return false;
      const record = item as Record<string, unknown>;
      return (record.kind === 'worktree' || record.kind === 'branch' || record.kind === 'note') &&
        typeof record.text === 'string' &&
        (record.title === undefined || typeof record.title === 'string') &&
        (record.color == null || typeof record.color === 'string');
    });
    return { details, complete: details.length === parsed.length };
  } catch {
    return { details: [], complete: false };
  }
}

export function readWorkspaceRowDetails(content: Element): WorkspaceRowDetail[] {
  return parseWorkspaceRowDetails(content).details;
}

export type ThreadRowLink = { kind: ThreadLinkKind; anchor: HTMLAnchorElement; color: string; group: Element };

export function readThreadRowLinks(content: Element): ThreadRowLink[] {
  const links: ThreadRowLink[] = [];
  for (const group of content.querySelectorAll(`[${threadRowLinks}]`)) {
    const kind = group.getAttribute(threadRowLinks);
    if (kind !== 'jira' && kind !== 'mr') continue;
    const color = group.getAttribute(threadRowColor) ?? '';
    for (const anchor of group.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (anchor.protocol === 'https:') links.push({ kind, anchor, color, group });
    }
  }
  return links;
}
