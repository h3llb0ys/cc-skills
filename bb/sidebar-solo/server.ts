import { defineRpcContract, type BbPluginApi } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import {
  computeRestoredHiddenGroups,
  computeSoloHiddenGroups,
  decodeStoredState,
  groupKeySchema,
  resolveBaselineHiddenGroups,
  soloStateViewSchema,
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
    input: z.object({ groups: z.array(groupKeySchema).min(1, 'Выберите хотя бы одну группу').max(500) }),
    output: soloStateViewSchema,
  },
  stopSolo: { input: z.null(), output: soloStateViewSchema },
});

export default function plugin(bb: BbPluginApi) {
  let queue: Promise<unknown> = Promise.resolve();

  function serialize<T>(work: () => Promise<T>): Promise<T> {
    const job = queue.then(work);
    queue = job.catch(() => {});
    return job;
  }

  async function readStored(): Promise<StoredSoloState> {
    return decodeStoredState(await bb.storage.kv.get(storageKey));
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
      const projects = await bb.sdk.projects.list({ includePersonal: true });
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
      soloGroups: stored.soloGroups,
      lastSoloGroups: stored.lastSoloGroups,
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
      const availableGroups = await listAvailableGroups(prefs.organizationMode);
      const availableKeys = availableGroups.map(g => g.key);
      const availableSet = new Set(availableKeys);
      const soloGroups = uniqueKeys(input.groups).filter(key => availableSet.has(key));
      if (soloGroups.length === 0) {
        throw new Error('Выбранные группы недоступны в текущем режиме списка.');
      }

      const baseline = resolveBaselineHiddenGroups(stored, prefs.hiddenGroups);
      // Persist the recovery snapshot before mutating thread-list hiddenGroups.
      if (stored.savedHiddenGroups === null) {
        await bb.storage.kv.set(storageKey, { ...stored, savedHiddenGroups: baseline });
      }

      const nextHidden = computeSoloHiddenGroups(availableKeys, soloGroups, baseline);
      await writeHiddenGroups(nextHidden);

      const nextStored: StoredSoloState = {
        active: true,
        soloGroups,
        savedHiddenGroups: baseline,
        lastSoloGroups: soloGroups,
      };
      await bb.storage.kv.set(storageKey, nextStored);
      notifyChanged();

      return buildView(nextStored, { organizationMode: prefs.organizationMode, hiddenGroups: nextHidden }, availableGroups);
    }),

    stopSolo: () => serialize(async () => {
      const [stored, prefs] = await Promise.all([readStored(), readThreadListPrefs()]);
      const restoredHidden = computeRestoredHiddenGroups(stored, prefs.hiddenGroups);
      if (stored.active || stored.savedHiddenGroups !== null) {
        await writeHiddenGroups(restoredHidden);
      }
      const nextStored: StoredSoloState = {
        active: false,
        soloGroups: [],
        savedHiddenGroups: null,
        lastSoloGroups: stored.lastSoloGroups,
      };
      await bb.storage.kv.set(storageKey, nextStored);
      notifyChanged();

      return buildView(nextStored, { organizationMode: prefs.organizationMode, hiddenGroups: restoredHidden });
    }),
  });
}
