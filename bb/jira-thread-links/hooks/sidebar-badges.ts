import { useCallback, useEffect, useRef } from 'react';
import { experimental_useSidebarThreads, useRealtime, useRpc, useRealtimeConnectionState } from '@get-bb/plugin-sdk/app';
import { useSidebarAppearance } from '../components/sidebar-settings';
import type { rpcContract } from '../server';
import { decorateRows, type TaskLink } from '../lib/rows';
import type { SidebarAppearance } from '../lib/sidebar-appearance';

let decorator: ReturnType<typeof decorateRows> | undefined;
let latest: Record<string, TaskLink[]> = {};
let sidebarAppearance: SidebarAppearance = { color: null };

export function mountSidebarBadges() {
  decorator = decorateRows(document);
  decorator.setAppearance(sidebarAppearance);
  decorator.update(latest);
  return () => {
    decorator?.dispose();
    decorator = undefined;
  };
}

export function useSidebarBadges() {
  const { data: appearance } = useSidebarAppearance();
  useEffect(() => {
    if (appearance) {
      sidebarAppearance = appearance;
      decorator?.setAppearance(sidebarAppearance);
    }
  }, [appearance]);

  const rpc = useRpc<typeof rpcContract>();
  const { threads } = experimental_useSidebarThreads();
  const connection = useRealtimeConnectionState();
  const ids = JSON.stringify(threads.map(t => t.id).sort());
  const seq = useRef(0);
  const listGeneration = useRef(0);
  const versions = useRef(new Map<string, number>());
  const mounted = useRef(true);
  const readingAll = useRef(false);
  const sidebarStatusChanged = useRef(false);

  const refreshAll = useCallback(async function refreshAll(refreshStatuses = false): Promise<void> {
    const myListGen = ++listGeneration.current;
    const requestSeq = ++seq.current;
    const all = JSON.parse(ids) as string[];
    const fetched: Record<string, TaskLink[]> = {};
    readingAll.current = true;
    try {
      for (let i = 0; i < all.length; i += 200) {
        if (!mounted.current || myListGen !== listGeneration.current) return;
        try {
          const rows = await rpc.call('sidebarLinks', { threadIds: all.slice(i, i + 200), refreshStatuses });
          for (const [id, issues] of Object.entries(rows)) fetched[id] = issues;
        } catch (cause) {
          console.warn('Jira task badges could not refresh', cause);
        }
      }
      if (!mounted.current || myListGen !== listGeneration.current) return;
      const next: Record<string, TaskLink[]> = {};
      for (const id of all) {
        if (Object.hasOwn(fetched, id) && (versions.current.get(id) ?? 0) < requestSeq) {
          versions.current.set(id, requestSeq);
          next[id] = fetched[id];
        } else {
          next[id] = latest[id] ?? [];
        }
      }
      latest = next;
      decorator?.update(next);
    } finally {
      if (myListGen === listGeneration.current) {
        readingAll.current = false;
        if (sidebarStatusChanged.current && mounted.current) {
          sidebarStatusChanged.current = false;
          void refreshAll();
        }
      }
    }
  }, [rpc, ids]);

  const refreshOne = useCallback(async (threadId: string) => {
    const all = JSON.parse(ids) as string[];
    if (!all.includes(threadId)) return;
    const myListGen = listGeneration.current;
    const requestSeq = ++seq.current;
    try {
      const rows = await rpc.call('sidebarLinks', { threadIds: [threadId] });
      if (!mounted.current || myListGen !== listGeneration.current) return;
      if ((versions.current.get(threadId) ?? 0) >= requestSeq) return;
      versions.current.set(threadId, requestSeq);
      latest = { ...latest, [threadId]: rows[threadId] ?? [] };
      decorator?.update(latest);
    } catch (cause) {
      console.warn('Jira task badge could not refresh', cause);
    }
  }, [rpc, ids]);

  useEffect(() => {
    mounted.current = true;
    void refreshAll(true);
    const onFocus = () => { void refreshAll(true); };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refreshAll(true);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      mounted.current = false;
      listGeneration.current++;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshAll, connection]);

  useRealtime('bindings-changed', payload => {
    const threadId = typeof payload === 'object' && payload !== null && 'threadId' in payload &&
      typeof (payload as { threadId?: unknown }).threadId === 'string'
      ? (payload as { threadId: string }).threadId
      : null;
    if (threadId) void refreshOne(threadId);
    else void refreshAll();
  });
  useRealtime('sidebar-status-refreshed', () => {
    if (readingAll.current) sidebarStatusChanged.current = true;
    else void refreshAll();
  });

  return refreshAll;
}

export function SidebarBadgesOverlay() {
  useSidebarBadges();
  return null;
}
