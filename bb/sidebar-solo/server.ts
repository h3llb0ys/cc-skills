import { defineRpcContract, type BbPluginApi } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import {
  canReplaceSolo,
  computeRestoredHiddenGroups,
  computeSoloHiddenGroups,
  decodeStoredState,
  emptyStoredState,
  groupKeySchema,
  hexColorSchema,
  isLegacySoloState,
  resolveBaselineHiddenGroups,
  soloStateViewSchema,
  threadIdSchema,
  uniqueKeys,
  type GroupItem,
  type SoloStateView,
  type StoredSoloState,
} from './lib/solo-state';

export const soloStateTag = 'solo-state';
const storageKey = 'solo-state';
const threadListPluginId = 'thread-list';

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
    }),
    output: soloStateViewSchema,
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
      };
      await bb.storage.kv.set(storageKey, nextStored);
      notifyChanged();
      return buildView(nextStored);
    }),
  });
}
