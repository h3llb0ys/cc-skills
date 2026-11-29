import { useCallback, useEffect, useRef } from 'react';
import { experimental_useSidebarThreads, useRealtime, useRpc, useRealtimeConnectionState } from '@get-bb/plugin-sdk/app';
import { useSidebarAppearance } from '../components/sidebar-settings';
import type { rpcContract } from '../server';
import { decorateRows, type TaskLink } from '../lib/rows';

let decorator: ReturnType<typeof decorateRows> | undefined;
let latest: Record<string, TaskLink[]> = {};
let sidebarColor: string | null = null;

export function mountSidebarBadges() {
  decorator = decorateRows(document);
  decorator.setColor(sidebarColor);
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
      sidebarColor = appearance.color;
      decorator?.setColor(sidebarColor);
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

  const refreshAll = useCallback(async () => {
    const myListGen = ++listGeneration.current;
    const requestSeq = ++seq.current;
    const all = JSON.parse(ids) as string[];
    const fetched: Record<string, TaskLink[]> = {};
    for (let i = 0; i < all.length; i += 200) {
      if (!mounted.current || myListGen !== listGeneration.current) return;
      try {
        const rows = await rpc.call('sidebarLinks', { threadIds: all.slice(i, i + 200) });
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
    void refreshAll();
    const onFocus = () => { void refreshAll(); };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refreshAll();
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

  return refreshAll;
}

export function SidebarBadgesOverlay() {
  useSidebarBadges();
  return null;
}
