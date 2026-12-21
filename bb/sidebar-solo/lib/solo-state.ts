import { z } from 'zod';

const groupKeyPattern = /^(threads|(section|project|machine):.+)$/;

export const groupKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(groupKeyPattern, 'Некорректный ключ группы сайдбара');

export const threadIdSchema = z.string().trim().min(1).max(200);
export const hexColorSchema = z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, 'Некорректный hex-цвет');

export type GroupKey = z.infer<typeof groupKeySchema>;

export const groupItemSchema = z.object({
  key: groupKeySchema,
  name: z.string(),
  kind: z.enum(['section', 'project', 'machine', 'threads']),
});

export type GroupItem = z.infer<typeof groupItemSchema>;

export const storedSoloStateSchema = z.object({
  active: z.boolean(),
  treeOwner: z.string().max(512).nullable().optional(),
  soloThreads: z.array(threadIdSchema).max(2000).default([]),
  savedHiddenGroups: z.array(groupKeySchema).max(10000).nullable(),
  lastSoloThreads: z.array(threadIdSchema).max(2000).default([]),
  dimInactive: z.boolean().default(false),
  activeThreadColor: z
    .unknown()
    .transform(value => (typeof value === 'string' && hexColorSchema.safeParse(value).success ? value : null))
    .default(null),
  dimIncludeUnread: z.boolean().default(true),
  dimIncludeSubthreads: z.boolean().default(true),
  hideCompleted: z.boolean().default(false),
});

export type StoredSoloState = z.infer<typeof storedSoloStateSchema>;

export const soloStateViewSchema = z.object({
  active: z.boolean(),
  treeOwner: z.string().max(512).nullable().optional(),
  soloThreads: z.array(threadIdSchema),
  lastSoloThreads: z.array(threadIdSchema),
  dimInactive: z.boolean(),
  activeThreadColor: hexColorSchema.nullable(),
  dimIncludeUnread: z.boolean(),
  dimIncludeSubthreads: z.boolean(),
  hideCompleted: z.boolean(),
  organizationMode: z.string(),
  availableGroups: z.array(groupItemSchema),
  hiddenGroups: z.array(groupKeySchema),
});

export type SoloStateView = z.infer<typeof soloStateViewSchema>;

export interface SidebarThreadLike {
  id: string;
  displayTitle: string;
  projectId: string;
  sectionId: string | null;
  parentThreadId: string | null;
  isPinned: boolean;
  isHidden: boolean;
  isArchived: boolean;
  status?: string;
  runtimeStatus?: string;
  hasPendingInteraction?: boolean;
  isUnread?: boolean;
  activity?: {
    workflows: number;
    backgroundAgents: number;
    backgroundCommands: number;
    planMode?: number;
  };
  host?: { id: string; name: string } | null;
}

export interface ThreadSummary {
  id: string;
  title: string;
  groupKey: string;
  parentThreadId: string | null;
}

export interface SidebarThreadIndex {
  totalThreads: number;
  threads: ThreadSummary[];
  byGroup: Map<string, ThreadSummary[]>;
  groupOfThread: Map<string, string>;
  parentOfThread: Map<string, string | null>;
}

export const emptyStoredState: StoredSoloState = {
  active: false,
  soloThreads: [],
  savedHiddenGroups: null,
  lastSoloThreads: [],
  dimInactive: false,
  activeThreadColor: null,
  dimIncludeUnread: true,
  dimIncludeSubthreads: true,
  hideCompleted: false,
};

export function uniqueKeys(keys: readonly string[]): string[] {
  return [...new Set(keys)];
}

export function isLegacySoloState(raw: unknown): boolean {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    !Array.isArray(raw) &&
    'soloGroups' in raw &&
    !('soloThreads' in raw)
  );
}

export function decodeStoredState(raw: unknown): StoredSoloState {
  const parsed = storedSoloStateSchema.safeParse(raw);
  if (!parsed.success) return { ...emptyStoredState };
  return {
    active: parsed.data.active,
    ...(parsed.data.treeOwner ? { treeOwner: parsed.data.treeOwner } : {}),
    soloThreads: uniqueKeys(parsed.data.soloThreads),
    savedHiddenGroups: parsed.data.savedHiddenGroups ? uniqueKeys(parsed.data.savedHiddenGroups) : null,
    lastSoloThreads: uniqueKeys(parsed.data.lastSoloThreads),
    dimInactive: parsed.data.dimInactive,
    activeThreadColor: parsed.data.activeThreadColor,
    dimIncludeUnread: parsed.data.dimIncludeUnread,
    dimIncludeSubthreads: parsed.data.dimIncludeSubthreads,
    hideCompleted: parsed.data.hideCompleted,
  };
}

export function computeSoloHiddenGroups(
  allModeGroupKeys: readonly string[],
  keepGroups: readonly string[],
  baselineHiddenGroups: readonly string[],
): string[] {
  const keepSet = new Set(keepGroups);
  return uniqueKeys([
    ...baselineHiddenGroups.filter(key => !keepSet.has(key)),
    ...allModeGroupKeys.filter(key => !keepSet.has(key)),
  ]);
}

export function resolveBaselineHiddenGroups(
  stored: StoredSoloState,
  currentHiddenGroups: readonly string[],
): string[] {
  return uniqueKeys(stored.savedHiddenGroups !== null ? stored.savedHiddenGroups : currentHiddenGroups);
}

export function computeRestoredHiddenGroups(
  stored: StoredSoloState,
  currentHiddenGroups: readonly string[],
): string[] {
  return uniqueKeys(stored.savedHiddenGroups ?? currentHiddenGroups);
}

function resolveOwnGroupKey(
  thread: SidebarThreadLike,
  organizationMode: string,
  personalProjectIds?: ReadonlySet<string>,
): string {
  if (organizationMode === 'project') {
    if (!thread.projectId || personalProjectIds?.has(thread.projectId)) return 'threads';
    return `project:${thread.projectId}`;
  }
  if (organizationMode === 'machine') {
    return thread.host?.id ? `machine:${thread.host.id}` : 'machine:no-machine';
  }
  return thread.sectionId ? `section:${thread.sectionId}` : 'threads';
}

export function buildSidebarThreadIndex(
  rawThreads: readonly SidebarThreadLike[],
  organizationMode: string,
  personalProjectIds?: ReadonlySet<string>,
): SidebarThreadIndex {
  const nonArchived = rawThreads.filter(t => !t.isHidden && !t.isArchived);
  const byId = new Map(nonArchived.map(t => [t.id, t]));
  const byGroup = new Map<string, ThreadSummary[]>();
  const groupOfThread = new Map<string, string>();
  const parentOfThread = new Map<string, string | null>();
  const threads: ThreadSummary[] = [];

  function findRoot(thread: SidebarThreadLike): SidebarThreadLike {
    const visited = new Set<string>([thread.id]);
    let curr = thread;
    while (curr.parentThreadId) {
      if (visited.has(curr.parentThreadId)) break;
      const parent = byId.get(curr.parentThreadId);
      if (!parent) break;
      visited.add(parent.id);
      curr = parent;
    }
    return curr;
  }

  for (const thread of nonArchived) {
    const root = findRoot(thread);
    if (thread.isPinned || root.isPinned) continue;
    const groupKey = resolveOwnGroupKey(root, organizationMode, personalProjectIds);
    const summary: ThreadSummary = {
      id: thread.id,
      title: thread.displayTitle || thread.id,
      groupKey,
      parentThreadId: thread.parentThreadId,
    };
    threads.push(summary);
    groupOfThread.set(thread.id, groupKey);
    parentOfThread.set(thread.id, thread.parentThreadId);
    const list = byGroup.get(groupKey);
    if (list) list.push(summary);
    else byGroup.set(groupKey, [summary]);
  }

  return { totalThreads: threads.length, threads, byGroup, groupOfThread, parentOfThread };
}

export type PickState = 'all' | 'partial' | 'none';

export function pickState(selected: number, total: number): PickState {
  if (total > 0 && selected >= total) return 'all';
  return selected > 0 ? 'partial' : 'none';
}

const busyStatuses = new Set(['starting', 'active', 'stopping', 'provisioning', 'waiting-for-host']);

export function isThreadActive(thread: SidebarThreadLike, includeUnread: boolean): boolean {
  if (thread.status && busyStatuses.has(thread.status)) return true;
  if (thread.runtimeStatus && busyStatuses.has(thread.runtimeStatus)) return true;
  if (thread.hasPendingInteraction) return true;
  const act = thread.activity;
  if (act && (act.workflows > 0 || act.backgroundAgents > 0 || act.backgroundCommands > 0)) return true;
  if (includeUnread && thread.isUnread) return true;
  return false;
}

export function collectActiveThreadIds(
  rawThreads: readonly SidebarThreadLike[],
  includeUnread: boolean,
  includeSubthreads = true,
): Set<string> {
  const nonArchived = rawThreads.filter(t => !t.isHidden && !t.isArchived);
  const byId = new Map(nonArchived.map(t => [t.id, t]));
  const directlyActive: string[] = [];
  const active = new Set<string>();

  for (const thread of nonArchived) {
    if (!isThreadActive(thread, includeUnread)) continue;
    directlyActive.push(thread.id);
    active.add(thread.id);
    // Keep ancestors bright when a nested subthread is active.
    let curr = thread.parentThreadId;
    const guard = new Set<string>([thread.id]);
    while (curr && !guard.has(curr)) {
      guard.add(curr);
      const parent = byId.get(curr);
      if (!parent) break;
      active.add(parent.id);
      curr = parent.parentThreadId;
    }
  }

  if (includeSubthreads && directlyActive.length > 0) {
    const parents = new Map(nonArchived.map(t => [t.id, t.parentThreadId]));
    for (const id of withDescendants(directlyActive, parents)) {
      active.add(id);
    }
  }
  return active;
}

export function resolveKeepGroupsForThreads(
  threadIds: readonly string[],
  index: SidebarThreadIndex,
): string[] {
  const groups: string[] = [];
  for (const id of threadIds) {
    const groupKey = index.groupOfThread.get(id);
    if (groupKey) groups.push(groupKey);
  }
  return uniqueKeys(groups);
}

export function withDescendants(roots: readonly string[], parents: ReadonlyMap<string, string | null>) {
  const children = new Map<string, string[]>();
  for (const [id, parent] of parents) {
    if (!parent) continue;
    const list = children.get(parent) ?? [];
    list.push(id);
    children.set(parent, list);
  }
  const visible = new Set(roots);
  for (const id of visible) {
    for (const child of children.get(id) ?? []) visible.add(child);
  }
  return [...visible];
}

export function visibleSoloThreads(state: Pick<SoloStateView, 'active' | 'soloThreads' | 'treeOwner'> | null | undefined, index: SidebarThreadIndex) {
  if (!state?.active) return [];
  const ids = state.treeOwner ? withDescendants(state.soloThreads, index.parentOfThread) : state.soloThreads;
  return ids.filter(id => index.groupOfThread.has(id));
}

export function canReplaceSolo(state: StoredSoloState, owner?: string, previous?: string) {
  if (previous && state.treeOwner !== previous) return false;
  if (!state.active && state.savedHiddenGroups === null) return true;
  if ((state.treeOwner ?? null) === (owner ?? null)) return true;
  return Boolean(previous && owner && previous.includes('/') && owner.startsWith(previous.split('/')[0] + '/'));
}

export interface JiraIssueStatusLike {
  workflowStatus?: { category?: string };
}

export interface GitlabMrLinkLike {
  state: string;
}

const completedJiraCategories = new Set(['done', 'completed']);

export function isJiraTaskCompleted(
  issues?: readonly JiraIssueStatusLike[],
  expectedCount?: number,
): boolean {
  if (!issues || issues.length === 0) return false;
  if (expectedCount !== undefined && (expectedCount <= 0 || issues.length !== expectedCount)) return false;
  return issues.every(issue => {
    const category = issue.workflowStatus?.category;
    return Boolean(category && completedJiraCategories.has(category));
  });
}

export function isGitlabMrMerged(links?: readonly GitlabMrLinkLike[]): boolean {
  return Boolean(links && links.length > 0 && links.every(link => link.state === 'merged'));
}

export function collectCompletedRootIds(
  threadIds: readonly string[],
  jiraByThread: Readonly<Record<string, readonly JiraIssueStatusLike[]>>,
  mrByThread: Readonly<Record<string, { links?: readonly GitlabMrLinkLike[] }>>,
): string[] {
  const result: string[] = [];
  for (const id of threadIds) {
    if (isJiraTaskCompleted(jiraByThread[id]) || isGitlabMrMerged(mrByThread[id]?.links)) {
      result.push(id);
    }
  }
  return uniqueKeys(result);
}
