import { type BbPluginApi } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import { issueInstance, jiraStatusSchema, sidebarAppearanceInputSchema, statusColorsSchema, type JiraStatus } from './lib/sidebar-appearance';
import { candidateLimit, collectCandidates, type Candidate } from './lib/candidates';
import { normalizeKeys, changeKeys } from './lib/bindings';
import { BindingStore, type Binding } from './lib/store';
import {
  editSchema,
  issueSchema,
  jiraBoardSchema,
  jiraProjectSchema,
  rpcContract,
  sidebarAppearanceTag,
  type Issue,
  type ThreadBindingView,
} from './lib/contract';

export { rpcContract, sidebarAppearanceTag, type ThreadBindingView };

type ConversationScanRow = {
  kind: string;
  text?: string;
  role?: string;
  initiator?: string;
  children?: ConversationScanRow[] | null;
};

const cachedIssueSchema = z.object({
  issue: issueSchema,
  checkedAt: z.number(),
  instance: z.string().optional(),
  statusChecked: z.boolean().optional(),
});
type CachedIssue = z.infer<typeof cachedIssueSchema>;
type SidebarRefresh = { key: string; instance: string; before: Issue | null };
const jiraIssueResponseSchema = z.object({
  issue: issueSchema.extend({ status: z.string().optional(), statusId: z.string().optional() }),
  fields: z.object({ status: z.unknown().optional() }).optional(),
});
const jiraStatusFieldSchema = z.object({
  statusCategory: z.object({ key: z.string().optional() }).nullish(),
});

const ERROR_COOLDOWN_MS = 5 * 60 * 1000;
const MAX_COOLDOWN_ENTRIES = 500;

function normalizeJiraBaseUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' || !url.host) return null;
    const pathname = url.pathname.replace(/\/+$/, '');
    return `${url.origin}${pathname}`;
  } catch {
    return null;
  }
}

function issueMatchesInstance(issue: Issue, instance: string | null): boolean {
  return instance !== null && issueInstance(issue.url, issue.key) === instance;
}

function issueMetadataChanged(before: Issue | null, after: Issue): boolean {
  return before === null || before.url !== after.url || before.summary !== after.summary ||
    before.workflowStatus?.id !== after.workflowStatus?.id ||
    before.workflowStatus?.name !== after.workflowStatus?.name ||
    before.workflowStatus?.category !== after.workflowStatus?.category;
}

export default function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    statusCacheMinutes: {
      type: 'number',
      label: 'Кеш статусов задач (минуты)',
      description: 'Через сколько минут BB проверит статус привязанной задачи при следующем открытии треда или возврате в окно. От 1 до 1440 минут.',
      default: 60,
      experimental_schema: z.number().int().min(1).max(1440),
    },
    projectPrefixes: {
      type: 'string',
      label: 'Jira prefixes by BB project',
      description: 'JSON map of BB project ID to Jira prefix. Bare numbers are accepted only for configured projects.',
      default: '{}',
      experimental_schema: z.string().refine(value => {
        try {
          z.record(z.string(), z.string().regex(/^[A-Z][A-Z0-9_]*$/)).parse(JSON.parse(value));
          return true;
        } catch {
          return false;
        }
      }, 'Use a JSON map, e.g. {"proj_example":"AFT"}'),
    },
  });

  const store = new BindingStore(bb.storage.kv);
  const loadingIssues = new Map<string, Promise<CachedIssue>>();
  const errorCooldown = new Map<string, number>();
  const sidebarRefreshQueue = new Map<string, SidebarRefresh>();
  const issueRequests = new AbortController();
  let refreshingSidebar = false;
  const deletedThreads = new Set<string>();
  const MAX_DELETED_THREADS = 500;
  const activeCandidateScans = new Map<string, AbortController>();
  const earlyCancelledScans = new Set<string>();
  const MAX_CANCELLED_SCANS = 200;

  function recordEarlyCancel(scanId: string) {
    if (earlyCancelledScans.size >= MAX_CANCELLED_SCANS) {
      const oldest = earlyCancelledScans.values().next().value;
      if (oldest !== undefined) earlyCancelledScans.delete(oldest);
    }
    earlyCancelledScans.add(scanId);
  }

  function markDeletedThread(threadId: string) {
    if (deletedThreads.has(threadId)) return;
    if (deletedThreads.size >= MAX_DELETED_THREADS) {
      const oldest = deletedThreads.values().next().value;
      if (oldest !== undefined) deletedThreads.delete(oldest);
    }
    deletedThreads.add(threadId);
  }

  function setCooldown(cacheKey: string, until: number) {
    if (errorCooldown.size >= MAX_COOLDOWN_ENTRIES) {
      const oldest = errorCooldown.keys().next().value;
      if (oldest !== undefined) errorCooldown.delete(oldest);
    }
    errorCooldown.set(cacheKey, until);
  }

  let lastSeenInstance: string | null | undefined;
  let disposed = false;
  async function jiraInstance(): Promise<string | null> {
    let resolved: string | null = null;
    try {
      const response = await bb.sdk.plugins.getSettings({ pluginId: 'jira-boards' });
      resolved = normalizeJiraBaseUrl(response.values?.baseUrl);
    } catch {
      resolved = null;
    }
    if (!disposed && lastSeenInstance !== undefined && lastSeenInstance !== resolved) {
      bb.realtime.publish('bindings-changed', {});
      bb.realtime.publish('sidebar-appearance-changed', {});
      bb.realtime.publish('jira-instance-changed', {});
    }
    lastSeenInstance = resolved;
    return resolved;
  }

  const instanceWatchdog = setInterval(() => {
    if (!disposed && lastSeenInstance !== undefined) void jiraInstance();
  }, 15_000);
  if (typeof instanceWatchdog === 'object' && 'unref' in instanceWatchdog) instanceWatchdog.unref();
  bb.onDispose(() => {
    disposed = true;
    issueRequests.abort();
    clearInterval(instanceWatchdog);
    sidebarRefreshQueue.clear();
  });

  function cacheKeyFor(key: string, instance: string | null) {
    return instance ? `issue:${instance}:${key}` : `issue:${key}`;
  }

  async function statusFreshSince() {
    return Date.now() - (await settings.get()).statusCacheMinutes * 60_000;
  }

  async function readStoredIssue(key: string, instance: string, freshSince = Infinity): Promise<{
    issue: Issue;
    fresh: boolean;
  } | null> {
    const namespaced = cachedIssueSchema.safeParse(await bb.storage.kv.get(cacheKeyFor(key, instance))).data;
    if (namespaced && issueMatchesInstance(namespaced.issue, instance)) {
      return { issue: namespaced.issue, fresh: Boolean(namespaced.statusChecked) && namespaced.checkedAt > freshSince };
    }
    const legacyRaw = await bb.storage.kv.get(`issue:${key}`);
    const legacy = cachedIssueSchema.safeParse(legacyRaw).data?.issue ?? issueSchema.safeParse(legacyRaw).data ?? null;
    return legacy && issueMatchesInstance(legacy, instance) ? { issue: legacy, fresh: false } : null;
  }

  async function prefixForProject(projectId: string) {
    const map = JSON.parse((await settings.get()).projectPrefixes) as Record<string, string>;
    return map[projectId] ?? '';
  }

  async function prefix(threadId: string) {
    const thread = await bb.sdk.threads.get({ threadId });
    return prefixForProject(thread.projectId);
  }

  async function fetchIssue(key: string, instance: string): Promise<CachedIssue> {
    const flightKey = cacheKeyFor(key, instance);
    const pending = loadingIssues.get(flightKey);
    if (pending) return pending;
    const request = (async () => {
      const preCheckInstance = await jiraInstance();
      if (preCheckInstance !== instance) {
        throw new Error('Jira connection settings changed.');
      }
      const detail = await bb.sdk.plugins.callRpc({
        pluginId: 'jira-boards',
        method: 'issue',
        signal: issueRequests.signal,
        input: { key },
        outputSchema: jiraIssueResponseSchema,
      });
      if (detail.issue.key !== key) throw new Error(`Jira returned a different key for ${key}; use ${detail.issue.key}.`);
      const currentInstance = await jiraInstance();
      if (disposed || !currentInstance || currentInstance !== instance || !issueMatchesInstance(detail.issue, instance)) {
        throw new Error(`Jira issue URL does not match the requested Jira instance for ${key}.`);
      }
      const rawStatus = jiraStatusFieldSchema.safeParse(detail.fields?.status).data;
      const category = rawStatus?.statusCategory?.key;
      const { status, statusId, ...issue } = detail.issue;
      const workflowStatus = jiraStatusSchema.safeParse({
        id: statusId,
        name: status,
        ...(category === undefined ? {} : { category }),
      }).data;
      const entry: CachedIssue = {
        issue: { ...issue, ...(workflowStatus ? { workflowStatus } : {}) },
        checkedAt: Date.now(),
        instance,
        statusChecked: true,
      };
      await bb.storage.kv.set(flightKey, entry);
      errorCooldown.delete(flightKey);
      return entry;
    })();
    loadingIssues.set(flightKey, request);
    try {
      return await request;
    } finally {
      loadingIssues.delete(flightKey);
    }
  }

  async function lookup(
    key: string,
    { force = false, strict = false, expectedInstance }: {
      force?: boolean;
      strict?: boolean;
      expectedInstance?: string;
    } = {},
  ) {
    const instance = await jiraInstance();
    if (!instance) throw new Error('Jira connection settings are unavailable.');
    if (expectedInstance && instance !== expectedInstance) {
      throw new Error('Jira connection settings changed.');
    }
    const flightKey = cacheKeyFor(key, instance);
    // Strict validation (new or rebound keys) must always confirm live existence in Jira.
    const useCache = !force && !strict;
    const freshSince = useCache ? await statusFreshSince() : undefined;
    const cached = await readStoredIssue(key, instance, freshSince);
    const fallback = cached?.issue;
    const coolingDown = (errorCooldown.get(flightKey) ?? 0) > Date.now();
    if (useCache && cached && (cached.fresh || coolingDown)) {
      const currentInstance = await jiraInstance();
      if (currentInstance === instance && issueMatchesInstance(cached.issue, currentInstance)) return cached.issue;
    }
    try {
      return (await fetchIssue(key, instance)).issue;
    } catch (error) {
      // A read should retain saved badges during an outage. Explicit refresh
      // and new-binding validation report the failure; ordinary reads back off.
      if (!useCache || !fallback) throw error;
      const currentInstance = await jiraInstance();
      if (currentInstance !== instance || !issueMatchesInstance(fallback, currentInstance)) throw error;
      setCooldown(flightKey, Date.now() + ERROR_COOLDOWN_MS);
      return fallback;
    }
  }

  async function savedIssue(key: string, expectedInstance?: string) {
    try {
      return await lookup(key, { expectedInstance });
    } catch (error) {
      bb.log.warn(`Could not load saved Jira task details: jira_key=${key}, error=${String(error)}`);
      return null;
    }
  }

  async function cachedIssueOnly(key: string, instance: string) {
    return (await readStoredIssue(key, instance))?.issue ?? null;
  }

  async function refreshQueuedSidebarIssues() {
    if (refreshingSidebar || disposed) return;
    refreshingSidebar = true;
    let changed = false;
    try {
      while (sidebarRefreshQueue.size && !disposed) {
        const batch: Array<[string, SidebarRefresh]> = [];
        for (const entry of sidebarRefreshQueue) {
          batch.push(entry);
          if (batch.length === 3) break;
        }
        const changes = await Promise.all(batch.map(async ([cacheKey, { key, instance, before }]) => {
          try {
            const issue = await lookup(key, { expectedInstance: instance });
            return issueMetadataChanged(before, issue);
          } catch {
            if (!disposed) setCooldown(cacheKey, Date.now() + ERROR_COOLDOWN_MS);
            return false;
          } finally {
            sidebarRefreshQueue.delete(cacheKey);
          }
        }));
        changed ||= changes.some(Boolean);
      }
    } finally {
      refreshingSidebar = false;
    }
    if (!disposed && changed) bb.realtime.publish('sidebar-status-refreshed', {});
  }

  function isBindingAllowedForInstance(binding: Binding, instance: string | null): boolean {
    if (!binding.keys.length) return true;
    if (!instance) return false;
    // Require an explicit instance on the binding itself; shared issue cache cannot prove binding origin.
    return typeof binding.instance === 'string' && binding.instance === instance;
  }

  async function collectSubthreadTasks(threadId: string, candidates: Map<string, Candidate>, signal?: AbortSignal) {
    const instance = await jiraInstance();
    if (!instance || signal?.aborted || candidates.size >= candidateLimit) return false;
    const { threads } = await bb.sdk.threads.experimental_listDescendants({ threadIds: [threadId], signal });
    let partial = false;
    for (const id of threads[0]?.descendantIds ?? []) {
      if (signal?.aborted) break;
      const binding = await store.read(id).catch(() => null);
      if (!binding) partial = true;
      if (!binding || !isBindingAllowedForInstance(binding, instance)) continue;
      for (const key of binding.keys) {
        if (!candidates.has(key)) candidates.set(key, { key, context: 'Привязана в сабтреде' });
        if (candidates.size >= candidateLimit) return true;
      }
    }
    return partial;
  }

  async function view(threadId: string, cachedOnly = false) {
    const [binding, projectPrefix, instance] = await Promise.all([
      store.read(threadId),
      prefix(threadId),
      jiraInstance(),
    ]);
    if (!binding.keys.length || !instance || !isBindingAllowedForInstance(binding, instance)) {
      return { ...binding, issues: [], prefix: projectPrefix, currentInstance: instance };
    }
    const before = await Promise.all(binding.keys.map(key => cachedIssueOnly(key, instance)));
    const loaded = cachedOnly ? before : await Promise.all(binding.keys.map(key => savedIssue(key, instance)));
    const latestInstance = await jiraInstance();
    const allowedLatest = isBindingAllowedForInstance(binding, latestInstance);
    const issues = allowedLatest
      ? loaded.map(issue => (issue && issueMatchesInstance(issue, latestInstance) ? issue : null))
      : loaded.map(() => null);
    const sidebarUpdated = issues.some((issue, index) => issue !== null && issueMetadataChanged(before[index], issue));
    if (sidebarUpdated) bb.realtime.publish('sidebar-status-refreshed', {});
    return { ...binding, issues: issues.filter(issue => issue !== null), prefix: projectPrefix, currentInstance: latestInstance };
  }

  async function edit(input: z.infer<typeof editSchema>) {
    if (deletedThreads.has(input.threadId)) throw new Error('Thread was deleted.');
    const current = await store.read(input.threadId);
    if (current.revision !== input.expectedRevision) throw new Error('Jira binding changed. Read it again before editing.');
    const thread = await bb.sdk.threads.get({ threadId: input.threadId });
    if (thread.deletedAt) {
      markDeletedThread(input.threadId);
      throw new Error('Thread was deleted.');
    }
    const projectPrefix = await prefixForProject(thread.projectId);
    const keys = normalizeKeys(input.keys, projectPrefix);
    const next = changeKeys(current.keys, input.operation, keys);
    if (next.length > 20) throw new Error('At most 20 active Jira tasks per thread.');
    const validatedInstance = await jiraInstance();
    if (input.expectedInstance !== undefined && input.operation !== 'remove' && next.length > 0 &&
        input.expectedInstance !== validatedInstance) {
      throw new Error('Jira connection settings changed; retry the edit.');
    }
    const instanceMismatch = current.keys.length > 0 && !isBindingAllowedForInstance(current, validatedInstance);
    if (validatedInstance && instanceMismatch && input.operation === 'add') {
      throw new Error('Привязка относится к другому инстансу Jira. Используйте replace для перепривязки или удалите старые задачи.');
    }
    const pureRemovalOnMismatch = instanceMismatch && input.operation === 'remove';
    const keysToValidate = next.length === 0 || pureRemovalOnMismatch
      ? []
      : next.filter(key => instanceMismatch || !current.keys.includes(key));
    const needsValidation = keysToValidate.length > 0;
    if (needsValidation && !validatedInstance) {
      throw new Error('Jira connection settings are unavailable.');
    }
    const toValidate = new Set(keysToValidate);
    const loaded = pureRemovalOnMismatch
      ? next.map(() => null)
      : await Promise.all(next.map(key => (
        toValidate.has(key)
          ? lookup(key, { strict: true, expectedInstance: validatedInstance ?? undefined })
          : savedIssue(key, validatedInstance ?? undefined)
      )));
    const nextInstance = next.length === 0
      ? null
      : pureRemovalOnMismatch
        ? (current.instance ?? null)
        : needsValidation
          ? validatedInstance
          : (current.instance ?? (validatedInstance && loaded.every(issue => issue !== null && issueMatchesInstance(issue, validatedInstance))
            ? validatedInstance
            : undefined));
    const saved = await store.save(
      input.threadId,
      input.expectedRevision,
      next,
      input.reason,
      async () => {
        if (deletedThreads.has(input.threadId)) throw new Error('Thread was deleted.');
        if (needsValidation) {
          const latest = await bb.sdk.threads.get({ threadId: input.threadId });
          if (latest.deletedAt) {
            markDeletedThread(input.threadId);
            throw new Error('Thread was deleted.');
          }
          const latestInstance = await jiraInstance();
          if (!latestInstance || latestInstance !== validatedInstance ||
              loaded.some((issue, index) =>
                toValidate.has(next[index]) &&
                (!issue || !issueMatchesInstance(issue, latestInstance)))) {
            throw new Error('Jira connection settings changed; retry the edit.');
          }
        }
      },
      nextInstance,
    );
    bb.realtime.publish('bindings-changed', { threadId: input.threadId });
    const responseInstance = await jiraInstance();
    const allowedResponse = isBindingAllowedForInstance(saved, responseInstance);
    const filtered = allowedResponse
      ? loaded.filter((issue): issue is Issue => issue !== null && issueMatchesInstance(issue, responseInstance))
      : [];
    return { ...saved, issues: filtered, prefix: projectPrefix, currentInstance: responseInstance };
  }

  bb.events.on('thread.deleted', ({ thread }) => {
    markDeletedThread(thread.id);
    void store.remove(thread.id).then(() => {
      bb.realtime.publish('bindings-changed', { threadId: thread.id });
    }).catch(error => {
      bb.log.warn(`Could not remove Jira bindings for deleted thread: thread_id=${thread.id}, error=${String(error)}`);
    });
  });

  const storedAppearanceSchema = sidebarAppearanceInputSchema.extend({
    statusColorsByInstance: z.record(z.string(), statusColorsSchema).optional(),
  });
  type StoredAppearance = z.infer<typeof storedAppearanceSchema>;
  async function readAppearance(): Promise<StoredAppearance> {
    return storedAppearanceSchema.parse(await bb.storage.kv.get('sidebar-appearance') ?? { color: null, revision: 0 });
  }

  function visibleAppearance(value: StoredAppearance, instance: string | null) {
    const { statusColorsByInstance, ...base } = value;
    if (!instance) return base;
    const statusColors = statusColorsByInstance?.[instance];
    return statusColors ? { ...base, instance, statusColors } : base;
  }

  let appearanceSaveQueue: Promise<unknown> = Promise.resolve();
  const jiraStatusesSchema = z.array(jiraStatusSchema);
  const jiraBoardPageSchema = z.object({
    boards: z.array(jiraBoardSchema), next: z.number().int().nonnegative().nullable(),
  });
  const jiraBoardColumnsSchema = z.array(z.object({ statusIds: z.array(z.string()) }));
  const jiraBoardViewSchema = z.object({ boardId: jiraBoardSchema.shape.id.nullable() }).nullable();

  async function workflowBoards() {
    const boards = new Map<number, z.infer<typeof jiraBoardSchema>>();
    for (let startAt = 0; ; ) {
      const page = await bb.sdk.plugins.callRpc({
        pluginId: 'jira-boards', method: 'boards', input: { startAt }, outputSchema: jiraBoardPageSchema,
      });
      for (const board of page.boards) boards.set(board.id, board);
      if (page.next === null) return [...boards.values()].sort((a, b) => a.name.localeCompare(b.name));
      if (page.next <= startAt) throw new Error('Jira не смогла загрузить следующую страницу досок.');
      startAt = page.next;
    }
  }

  function saveAppearance(update: (current: StoredAppearance, instance: string | null) => StoredAppearance) {
    const job = appearanceSaveQueue.then(async () => {
      const instance = await jiraInstance();
      const current = await readAppearance();
      const next = { ...update(current, instance), revision: (current.revision ?? 0) + 1 };
      await bb.storage.kv.set('sidebar-appearance', next);
      bb.rpc.experimental_invalidate([sidebarAppearanceTag]);
      bb.realtime.publish('sidebar-appearance-changed', {});
      return visibleAppearance(next, instance);
    });
    appearanceSaveQueue = job.catch(() => {});
    return job;
  }

  bb.rpc.register(rpcContract, {
    sidebarAppearance: async () => {
      await appearanceSaveQueue;
      const instance = await jiraInstance();
      return visibleAppearance(await readAppearance(), instance);
    },
    saveSidebarAppearance: ({ color }) => saveAppearance(current => ({ ...current, color })),
    saveStatusColor: ({ instance: expectedInstance, statusId, color }) => saveAppearance((current, instance) => {
      if (!instance || instance !== expectedInstance) throw new Error('Подключение к Jira изменилось. Обнови список статусов.');
      const entries = new Map(Object.entries(current.statusColorsByInstance?.[instance] ?? {}));
      if (color === null) entries.delete(statusId);
      else entries.set(statusId, color.toUpperCase());
      return {
        ...current,
        statusColorsByInstance: { ...current.statusColorsByInstance, [instance]: Object.fromEntries(entries) },
      };
    }),
    workflowScopes: async () => {
      const instance = await jiraInstance();
      if (!instance) return { instance, boards: [], projects: [], activeBoardId: null };
      const [boards, projects, saved] = await Promise.all([
        workflowBoards().catch(() => null),
        bb.sdk.plugins.callRpc({
          pluginId: 'jira-boards', method: 'projects', input: null, outputSchema: z.array(jiraProjectSchema),
        }).catch(() => null),
        bb.sdk.plugins.callRpc({
          pluginId: 'jira-boards', method: 'view_state', input: null, outputSchema: jiraBoardViewSchema,
        }).catch(() => null),
      ]);
      if (await jiraInstance() !== instance) throw new Error('Подключение к Jira изменилось. Обнови список статусов.');
      return {
        instance, boards,
        projects: projects?.sort((a, b) => a.key.localeCompare(b.key)) ?? null,
        activeBoardId: saved?.boardId ?? null,
      };
    },
    workflowStatuses: async input => {
      const instance = await jiraInstance();
      if (input && input.instance !== instance) throw new Error('Подключение к Jira изменилось. Обнови список статусов.');
      if (!instance) return { instance, statuses: [], complete: false };
      if (input?.scope.kind === 'project') {
        const projectStatuses = await bb.sdk.plugins.callRpc({
          pluginId: 'jira-boards', method: 'project_workflow_statuses',
          input: { projectKey: input.scope.projectKey }, outputSchema: jiraStatusesSchema,
        });
        if (await jiraInstance() !== instance) throw new Error('Подключение к Jira изменилось. Обнови список статусов.');
        return { instance, statuses: projectStatuses.sort((a, b) => a.name.localeCompare(b.name)), complete: true };
      }
      const columns = input?.scope.kind === 'board' ? await bb.sdk.plugins.callRpc({
        pluginId: 'jira-boards', method: 'columns', input: { boardId: input.scope.boardId },
        outputSchema: jiraBoardColumnsSchema,
      }) : null;
      let statuses: JiraStatus[];
      let complete = false;
      try {
        const catalog = await bb.sdk.plugins.callRpc({
          pluginId: 'jira-boards', method: 'workflow_statuses', input: null, outputSchema: jiraStatusesSchema,
        });
        statuses = [...new Map(catalog.map(status => [status.id, status])).values()];
        complete = true;
      } catch {
        const newest = new Map<string, { status: JiraStatus; checkedAt: number }>();
        const keys = await bb.storage.kv.list(`issue:${instance}:`);
        for (let offset = 0; offset < keys.length; offset += 50) {
          const cached = await Promise.all(keys.slice(offset, offset + 50).map(key => bb.storage.kv.get(key)));
          for (const value of cached) {
            const entry = cachedIssueSchema.safeParse(value).data;
            const status = entry?.issue.workflowStatus;
            if (entry && status && issueMatchesInstance(entry.issue, instance) &&
                entry.checkedAt >= (newest.get(status.id)?.checkedAt ?? 0)) {
              newest.set(status.id, { status, checkedAt: entry.checkedAt });
            }
          }
        }
        statuses = Array.from(newest.values(), entry => entry.status);
      }
      if (await jiraInstance() !== instance) throw new Error('Подключение к Jira изменилось. Обнови список статусов.');
      if (columns) {
        const ids = new Set(columns.flatMap(column => column.statusIds));
        statuses = statuses.filter(status => ids.has(status.id));
        complete = statuses.length === ids.size;
      }
      return { instance, statuses: statuses.sort((a, b) => a.name.localeCompare(b.name)), complete };
    },
    cancelCandidates: async ({ scanId }) => {
      const controller = activeCandidateScans.get(scanId);
      if (controller) {
        activeCandidateScans.delete(scanId);
        controller.abort();
        return { cancelled: true };
      }
      recordEarlyCancel(scanId);
      return { cancelled: false };
    },
    candidates: async ({ threadId, scanId }, { experimental_signal: signal }) => {
      if (scanId && earlyCancelledScans.delete(scanId)) {
        return { candidates: [], truncated: false };
      }
      const localController = scanId ? new AbortController() : null;
      if (scanId && localController) {
        const previous = activeCandidateScans.get(scanId);
        if (previous) previous.abort();
        activeCandidateScans.set(scanId, localController);
      }
      const effectiveSignal = signal && localController
        ? AbortSignal.any([signal, localController.signal])
        : (localController?.signal ?? signal);
      try {
        const thread = await bb.sdk.threads.get({ threadId, signal: effectiveSignal });
        const candidates = new Map<string, Candidate>();
        collectCandidates(thread.title ?? '', candidates);
        const partial = await collectSubthreadTasks(threadId, candidates, effectiveSignal).catch(() => true);
        const result = (truncated: boolean) => ({ candidates: [...candidates.values()], truncated });
        type Cursor = { anchorId: string; anchorSeq: number } | null;
        type Timeline = { rows: ConversationScanRow[]; timelinePage: { olderCursor: Cursor } };
        let cursor: Cursor = null;
        for (let page = 0; page < 50; page++) {
          if (effectiveSignal?.aborted || candidates.size >= candidateLimit) break;
          const timeline: Timeline | null = await bb.sdk.threads.timeline({
            threadId,
            signal: effectiveSignal,
            segmentLimit: '100',
            includeNestedRows: 'true',
            deferContent: 'false',
            ...(cursor ? { beforeAnchorId: cursor.anchorId, beforeAnchorSeq: String(cursor.anchorSeq) } : {}),
          }).catch(error => {
            if (!candidates.size) throw error;
            return null;
          });
          if (!timeline) break;
          function scan(rows: ConversationScanRow[]) {
            for (const row of rows) {
              if (row.kind === 'conversation' && (row.role === 'assistant' || row.initiator === 'user')) {
                collectCandidates(row.text ?? '', candidates);
              }
              if (row.kind === 'turn' && row.children) scan(row.children);
            }
          }
          scan(timeline.rows);
          const older: Cursor = timeline.timelinePage.olderCursor;
          if (!older) return result(partial || candidates.size >= candidateLimit);
          if (cursor && cursor.anchorId === older.anchorId && cursor.anchorSeq === older.anchorSeq) break;
          cursor = older;
        }
        return result(true);
      } finally {
        if (scanId && localController && activeCandidateScans.get(scanId) === localController) {
          activeCandidateScans.delete(scanId);
        }
      }
    },
    sidebarLinks: async ({ threadIds, refreshStatuses }) => {
      const ids = [...new Set(threadIds)];
      const instance = await jiraInstance();
      const freshSince = instance && refreshStatuses ? await statusFreshSince() : undefined;
      const entries = await Promise.all(ids.map(async id => {
        const binding = await store.read(id);
        if (!binding.keys.length || !instance || !isBindingAllowedForInstance(binding, instance)) {
          return [id, binding, [] as Issue[]] as const;
        }
        const issues = await Promise.all(binding.keys.map(async key => {
          const cached = await readStoredIssue(key, instance, freshSince);
          const issue = cached?.issue ?? null;
          if (refreshStatuses && !cached?.fresh && !disposed) {
            const cacheKey = cacheKeyFor(key, instance);
            if (!sidebarRefreshQueue.has(cacheKey) && (errorCooldown.get(cacheKey) ?? 0) <= Date.now()) {
              sidebarRefreshQueue.set(cacheKey, { key, instance, before: issue });
            }
          }
          return issue;
        }));
        return [id, binding, issues.filter((issue): issue is Issue => issue !== null)] as const;
      }));
      const latestInstance = await jiraInstance();
      if (refreshStatuses) {
        void refreshQueuedSidebarIssues().catch(error => {
          if (!disposed) bb.log.warn(`Could not refresh Jira sidebar statuses: ${String(error)}`);
        });
      }
      return Object.fromEntries(entries.map(([id, binding, issues]) => [
        id,
        isBindingAllowedForInstance(binding, latestInstance)
          ? issues.filter(issue => issueMatchesInstance(issue, latestInstance))
          : [],
      ]));
    },
    list: async ({ threadIds }) => {
      const ids = [...new Set(threadIds)];
      if (ids.length === 1) return { [ids[0]]: await view(ids[0]) };
      const results = await Promise.all(ids.map(async id => {
        try {
          return [id, await view(id)] as const;
        } catch (error) {
          bb.log.warn(`Could not read Jira bindings for thread: thread_id=${id}, error=${String(error)}`);
          return null;
        }
      }));
      return Object.fromEntries(results.filter(entry => entry !== null));
    },
    edit,
    refresh: async ({ threadId }) => {
      const [binding, instance] = await Promise.all([store.read(threadId), jiraInstance()]);
      if (binding.keys.length > 0 && (!instance || !isBindingAllowedForInstance(binding, instance))) {
        throw new Error('Привязка относится к другому инстансу Jira. Сохраните задачи заново для текущего инстанса.');
      }
      const results = await Promise.allSettled(
        binding.keys.map(key => lookup(key, { force: true, expectedInstance: instance ?? undefined })),
      );
      const succeeded = results.some(result => result.status === 'fulfilled');
      const failure = results.find(result => result.status === 'rejected');
      if (failure && !succeeded) throw failure.reason;
      if (succeeded) bb.realtime.publish('sidebar-status-refreshed', {});
      const current = await view(threadId, true);
      return failure ? { ...current, refreshError: String(failure.reason) } : current;
    },
  });

  bb.agents.registerTool({
    name: 'jira_thread_tasks',
    description: 'Read or change the CURRENT thread’s active Jira task set. Read first to get revision. Update only from user intent to work on, add, finish, or switch tasks; incidental references and Jira reads do not establish a binding. Does not change Jira tickets.',
    parameters: z.object({
      operation: z.enum(['read', 'add', 'remove', 'replace']),
      keys: z.array(z.string().max(100)).max(20).default([]),
      expectedRevision: z.number().int().nonnegative().optional(),
      reason: z.string().max(500).optional(),
    }),
    execute: async (input, ctx) => {
      if (input.operation === 'read') return JSON.stringify(await view(ctx.threadId));
      if (input.expectedRevision === undefined || !input.reason) {
        throw new Error('Read the binding first; provide expectedRevision and the user instruction as reason.');
      }
      return JSON.stringify(await edit({
        threadId: ctx.threadId,
        operation: input.operation,
        keys: input.keys,
        expectedRevision: input.expectedRevision,
        reason: input.reason,
      }));
    },
  });

  bb.agents.contributeInstructions(() => `Keep this thread's active Jira task badges accurate with jira_thread_tasks. When the user clearly asks to work on/read a specific task or adds, finishes, replaces tasks, first read the binding, then apply their intent. Support multiple simultaneous tasks. A read of a related issue, quoted examples, logs, comparison or passing mention never changes the binding. Bare numbers require the configured project prefix returned by read; otherwise use an explicit key confirmed in the conversation. Ambiguous task switches preserve the current set. If revision is 0 and this is an existing conversation, infer its currently active tasks from actual user work requests in the available conversation; never from examples. If revision is nonzero, do not restore old tasks after a manual edit. Empty set with nonzero revision is an intentional removal. On revision conflict reread and respect the newer edit; do not blindly overwrite it. Use the jira-thread-links skill for details. Updating these local badges is authorized when the user's task intent is clear; it does not change Jira.`);
}
