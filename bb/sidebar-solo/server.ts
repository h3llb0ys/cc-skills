import { defineRpcContract, type BbPluginApi } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import {
  canReplaceSolo,
  collectCompletedRootIds,
  computeRestoredHiddenGroups,
  computeSoloHiddenGroups,
  decodeStoredState,
  emptyStoredState,
  groupKeySchema,
  hexColorSchema,
  isJiraTaskCompleted,
  isLegacySoloState,
  resolveBaselineHiddenGroups,
  soloStateViewSchema,
  threadIdSchema,
  uniqueKeys,
  type GitlabMrLinkLike,
  type GroupItem,
  type JiraIssueStatusLike,
  type SoloStateView,
  type StoredSoloState,
} from './lib/solo-state';

export const soloStateTag = 'solo-state';
const storageKey = 'solo-state';
const threadListPluginId = 'thread-list';
const jiraPluginId = 'jira-thread-links';
const gitlabMrPluginId = 'gitlab-mr';

const jiraSidebarLinksSchema = z.record(
  z.string(),
  z.array(z.object({ workflowStatus: z.object({ category: z.string().optional() }).optional() })),
);

const jiraBindingsListSchema = z.record(
  z.string(),
  z.object({
    keys: z.array(z.string()).default([]),
    issues: z.array(z.object({ workflowStatus: z.object({ category: z.string().optional() }).optional() })).default([]),
  }),
);

const gitlabMrSnapshotSchema = z.record(
  z.string(),
  z.object({ links: z.array(z.object({ state: z.string() })).default([]) }),
);

function chunk<T>(items: readonly T[], size: number): T[][] {
  const pages: T[][] = [];
  for (let i = 0; i < items.length; i += size) pages.push(items.slice(i, i + size));
  return pages;
}

const threadListPrefsSchema = z.object({
  preferences: z.object({
    organizationMode: z.string().default('chronological'),
    hiddenGroups: z.array(z.string()).default([]),
  }),
});

const setPreferenceSchema = z.object({ key: z.string(), value: z.unknown() });

export const rpcContract = defineRpcContract({
  getState: { input: z.null(), output: soloStateViewSchema, tags: () => [soloStateTag] },
  setSolo: {
    input: z.object({
      treeOwner: z.string().min(1).max(512).optional(),
      previousTreeOwner: z.string().min(1).max(512).optional(),
      threadIds: z.array(threadIdSchema).min(1, 'Выберите хотя бы один тред').max(2000),
      keepGroups: z.array(groupKeySchema).min(1, 'Нет доступных групп для выбранных тредов').max(500),
    }),
    output: soloStateViewSchema,
  },
  stopSolo: { input: z.object({ treeOwner: z.string().min(1) }).nullable(), output: soloStateViewSchema },
  setDimConfig: {
    input: z.object({
      dimInactive: z.boolean().optional(),
      activeThreadColor: hexColorSchema.nullable().optional(),
      dimIncludeUnread: z.boolean().optional(),
      dimIncludeSubthreads: z.boolean().optional(),
      hideCompleted: z.boolean().optional(),
    }),
    output: soloStateViewSchema,
  },
  completedThreads: {
    input: z.object({ threadIds: z.array(threadIdSchema).max(500) }),
    output: z.array(threadIdSchema),
  },
});

export default function plugin(bb: BbPluginApi) {
  let queue: Promise<unknown> = Promise.resolve();

  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const job = queue.then(work);
    queue = job.catch(() => {});
    return job;
  }

  async function readStored(): Promise<StoredSoloState> {
    const raw = await bb.storage.kv.get(storageKey);
    const decoded = decodeStoredState(raw);
    if (!isLegacySoloState(raw)) return decoded;
    // Cleanly end a legacy 1.0.0 group-only Solo session and restore its snapshot.
    if (decoded.savedHiddenGroups !== null) {
      await writeHiddenGroups(decoded.savedHiddenGroups);
    }
    await bb.storage.kv.set(storageKey, emptyStoredState);
    return { ...emptyStoredState };
  }

  async function readThreadListPrefs(): Promise<{ organizationMode: string; hiddenGroups: string[] }> {
    const { preferences } = await bb.sdk.plugins.callRpc({
      pluginId: threadListPluginId,
      method: 'listPreferences',
      input: null,
      outputSchema: threadListPrefsSchema,
    });
    return {
      organizationMode: preferences.organizationMode,
      hiddenGroups: uniqueKeys(preferences.hiddenGroups.filter(key => groupKeySchema.safeParse(key).success)),
    };
  }

  async function writeHiddenGroups(hiddenGroups: readonly string[]): Promise<void> {
    await bb.sdk.plugins.callRpc({
      pluginId: threadListPluginId,
      method: 'setPreference',
      input: { key: 'hiddenGroups', value: uniqueKeys(hiddenGroups) },
      outputSchema: setPreferenceSchema,
    });
  }

  async function listAvailableGroups(organizationMode: string): Promise<GroupItem[]> {
    const threadsItem: GroupItem = { key: 'threads', name: 'Threads', kind: 'threads' };

    if (organizationMode === 'project') {
      const projects = await bb.sdk.projects.list();
      return [...projects.map(p => ({ key: `project:${p.id}`, name: p.name, kind: 'project' as const })), threadsItem];
    }

    if (organizationMode === 'machine') {
      const hosts = await bb.sdk.hosts.list();
      return [
        ...hosts.map(h => ({ key: `machine:${h.id}`, name: h.name, kind: 'machine' as const })),
        { key: 'machine:no-machine', name: 'No machine', kind: 'machine' as const },
        threadsItem,
      ];
    }

    const sections = await bb.sdk.threadSections.list();
    return [...sections.map(s => ({ key: `section:${s.id}`, name: s.name, kind: 'section' as const })), threadsItem];
  }

  async function buildView(
    stored: StoredSoloState,
    prefs?: { organizationMode: string; hiddenGroups: string[] },
    groups?: GroupItem[],
  ): Promise<SoloStateView> {
    const resolvedPrefs = prefs ?? (await readThreadListPrefs());
    const availableGroups = groups ?? (await listAvailableGroups(resolvedPrefs.organizationMode));
    return {
      active: stored.active || stored.savedHiddenGroups !== null,
      treeOwner: stored.treeOwner ?? null,
      soloThreads: stored.soloThreads,
      lastSoloThreads: stored.lastSoloThreads,
      dimInactive: stored.dimInactive,
      activeThreadColor: stored.activeThreadColor,
      dimIncludeUnread: stored.dimIncludeUnread,
      dimIncludeSubthreads: stored.dimIncludeSubthreads,
      hideCompleted: stored.hideCompleted,
      organizationMode: resolvedPrefs.organizationMode,
      availableGroups,
      hiddenGroups: resolvedPrefs.hiddenGroups,
    };
  }

  function notifyChanged() {
    bb.rpc.experimental_invalidate([soloStateTag]);
    bb.realtime.publish('solo-changed', {});
  }

  bb.rpc.register(rpcContract, {
    getState: async () => {
      await queue;
      return buildView(await readStored());
    },

    setSolo: input => serialize(async () => {
      const [stored, prefs] = await Promise.all([readStored(), readThreadListPrefs()]);
      if (!canReplaceSolo(stored, input.treeOwner, input.previousTreeOwner)) {
        throw new Error('Сначала выйди из текущего Solo.');
      }
      const availableGroups = await listAvailableGroups(prefs.organizationMode);
      const availableKeys = availableGroups.map(g => g.key);
      const availableSet = new Set(availableKeys);
      const keepGroups = uniqueKeys(input.keepGroups).filter(key => availableSet.has(key));
      if (keepGroups.length === 0) {
        throw new Error('Выбранные треды недоступны в текущем режиме списка.');
      }

      const soloThreads = uniqueKeys(input.threadIds);
      const baseline = resolveBaselineHiddenGroups(stored, prefs.hiddenGroups);
      if (stored.savedHiddenGroups === null) {
        await bb.storage.kv.set(storageKey, { ...stored, savedHiddenGroups: baseline });
      }

      const nextHidden = computeSoloHiddenGroups(availableKeys, keepGroups, baseline);
      await writeHiddenGroups(nextHidden);

      const nextStored: StoredSoloState = {
        ...stored,
        active: true,
        treeOwner: input.treeOwner ?? null,
        soloThreads,
        savedHiddenGroups: baseline,
        lastSoloThreads: input.treeOwner ? stored.lastSoloThreads : soloThreads,
      };
      await bb.storage.kv.set(storageKey, nextStored);
      notifyChanged();

      return buildView(nextStored, { organizationMode: prefs.organizationMode, hiddenGroups: nextHidden }, availableGroups);
    }),

    stopSolo: input => serialize(async () => {
      const [stored, prefs] = await Promise.all([readStored(), readThreadListPrefs()]);
      if (input && input.treeOwner !== stored.treeOwner) throw new Error("Фокус уже изменился.");
      const restoredHidden = computeRestoredHiddenGroups(stored, prefs.hiddenGroups);
      if (stored.active || stored.savedHiddenGroups !== null) {
        await writeHiddenGroups(restoredHidden);
      }
      const nextStored: StoredSoloState = {
        ...stored,
        active: false,
        treeOwner: null,
        soloThreads: [],
        savedHiddenGroups: null,
        lastSoloThreads: stored.lastSoloThreads,
      };
      await bb.storage.kv.set(storageKey, nextStored);
      notifyChanged();

      return buildView(nextStored, { organizationMode: prefs.organizationMode, hiddenGroups: restoredHidden });
    }),

    setDimConfig: input => serialize(async () => {
      const stored = await readStored();
      const nextStored: StoredSoloState = {
        ...stored,
        dimInactive: input.dimInactive ?? stored.dimInactive,
        activeThreadColor: input.activeThreadColor !== undefined ? input.activeThreadColor : stored.activeThreadColor,
        dimIncludeUnread: input.dimIncludeUnread ?? stored.dimIncludeUnread,
        dimIncludeSubthreads: input.dimIncludeSubthreads ?? stored.dimIncludeSubthreads,
        hideCompleted: input.hideCompleted ?? stored.hideCompleted,
      };
      await bb.storage.kv.set(storageKey, nextStored);
      notifyChanged();
      return buildView(nextStored);
    }),

    completedThreads: async input => {
      const ids = uniqueKeys(input.threadIds);
      if (ids.length === 0) return [];

      const jiraByThread: Record<string, JiraIssueStatusLike[]> = {};
      const mrByThread: Record<string, { links: GitlabMrLinkLike[] }> = {};

      const jiraIds = ids.filter(id => /^thr_[a-z0-9]+(?:_[a-z0-9]+)*$/.test(id));
      const mrIds = ids.filter(id => /^thr_[a-zA-Z0-9_-]+$/.test(id));

      await Promise.all([
        (async () => {
          for (const batch of chunk(jiraIds, 200)) {
            try {
              const res = await bb.sdk.plugins.callRpc({
                pluginId: jiraPluginId,
                method: 'sidebarLinks',
                input: { threadIds: batch, refreshStatuses: false },
                outputSchema: jiraSidebarLinksSchema,
              });
              Object.assign(jiraByThread, res);
            } catch {
              // jira-thread-links may be disabled or unavailable.
              break;
            }
          }
          // Verify binding completeness via `list` only for Jira candidates so partial caches never hide active tasks.
          const jiraCandidates = Object.keys(jiraByThread).filter(id => isJiraTaskCompleted(jiraByThread[id]));
          for (const batch of chunk(jiraCandidates, 200)) {
            try {
              const details = await bb.sdk.plugins.callRpc({
                pluginId: jiraPluginId,
                method: 'list',
                input: { threadIds: batch },
                outputSchema: jiraBindingsListSchema,
              });
              for (const id of batch) {
                const view = details[id];
                if (!view || !isJiraTaskCompleted(view.issues, view.keys.length)) {
                  delete jiraByThread[id];
                }
              }
            } catch {
              for (const id of batch) delete jiraByThread[id];
              break;
            }
          }
        })(),
        (async () => {
          for (const batch of chunk(mrIds, 200)) {
            try {
              const res = await bb.sdk.plugins.callRpc({
                pluginId: gitlabMrPluginId,
                method: 'snapshot',
                input: { keys: batch },
                outputSchema: gitlabMrSnapshotSchema,
              });
              Object.assign(mrByThread, res);
            } catch {
              // gitlab-mr may be disabled or unavailable.
              break;
            }
          }
        })(),
      ]);

      return collectCompletedRootIds(ids, jiraByThread, mrByThread);
    },
  });
}
