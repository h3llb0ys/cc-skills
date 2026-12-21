import { ColorPalette } from '../../shared-ui/color-palette';
import { useEffect, useMemo, useState } from 'react';
import {
  experimental_useRpcQuery,
  experimental_useSidebarThreads,
  useBbContext,
  useRealtime,
  useRpc,
} from '@get-bb/plugin-sdk/app';
import { rpcContract } from '../server';
import {
  visibleSoloThreads,
  withDescendants,
  buildSidebarThreadIndex,
  collectActiveThreadIds,
  pickState,
  resolveKeepGroupsForThreads,
  type PickState,
  type SidebarThreadIndex,
  type SoloStateView,
} from '../lib/solo-state';
import { mountSidebarSolo, soloActionEvent, type SoloActionDetail } from '../lib/sidebar-solo';

let controller: ReturnType<typeof mountSidebarSolo> | undefined;
let latestState: SoloStateView | null = null;
let latestIndex: SidebarThreadIndex | undefined;
let latestActiveIds: ReadonlySet<string> = new Set();
let latestOpenThreadId: string | null = null;
let latestCompletedIds: ReadonlySet<string> = new Set();
let latestBusy = false;

export function mountSoloContentScript() {
  controller = mountSidebarSolo(document);
  controller.update(latestState, latestIndex, latestBusy, latestActiveIds, latestOpenThreadId, latestCompletedIds);
  return () => {
    controller?.dispose();
    controller = undefined;
  };
}

function useSoloQuery() {
  const query = experimental_useRpcQuery({ contract: rpcContract, method: 'getState', input: null });
  useRealtime('solo-changed', () => {
    void query.refetch();
  });
  return query;
}

function useSidebarIndex(organizationMode: string) {
  const { threads, projects } = experimental_useSidebarThreads();
  const personalProjectIds = useMemo(
    () => new Set(projects.filter(p => p.isPersonal).map(p => p.id)),
    [projects],
  );
  const threadIndex = useMemo(
    () => buildSidebarThreadIndex(threads, organizationMode, personalProjectIds),
    [threads, organizationMode, personalProjectIds],
  );
  return { threads, threadIndex };
}

function TargetGlyph({ state = 'all' }: { state?: PickState }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      {state === 'partial' ? (
        <line x1="8" y1="12" x2="16" y2="12" strokeWidth="2.2" strokeLinecap="round" />
      ) : (
        <circle cx="12" cy="12" r={state === 'all' ? '3.2' : '2.2'} fill="currentColor" opacity={state === 'all' ? 1 : 0.45} />
      )}
    </svg>
  );
}

export function SoloOverlay() {
  const rpc = useRpc<typeof rpcContract>();
  const query = useSoloQuery();
  const { threadId: openThreadId } = useBbContext();
  const [busy, setBusy] = useState(false);

  const organizationMode = query.data?.organizationMode ?? latestState?.organizationMode ?? 'chronological';
  const dimIncludeUnread = query.data?.dimIncludeUnread ?? latestState?.dimIncludeUnread ?? true;
  const dimIncludeSubthreads = query.data?.dimIncludeSubthreads ?? latestState?.dimIncludeSubthreads ?? true;
  const hideCompleted = query.data?.hideCompleted ?? latestState?.hideCompleted ?? false;
  const { threads, threadIndex } = useSidebarIndex(organizationMode);
  const [completedRoots, setCompletedRoots] = useState<string[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  const threadIdsKey = useMemo(
    () => threadIndex.threads.map(t => t.id).sort().join(','),
    [threadIndex],
  );

  useEffect(() => {
    if (!hideCompleted) return;
    const bump = () => setRefreshTick(n => n + 1);
    window.addEventListener('focus', bump);
    const timer = window.setInterval(bump, 60_000);
    return () => {
      window.removeEventListener('focus', bump);
      window.clearInterval(timer);
    };
  }, [hideCompleted]);

  useEffect(() => {
    if (!hideCompleted || !threadIdsKey) {
      setCompletedRoots([]);
      return;
    }
    let cancelled = false;
    const allIds = threadIdsKey.split(',');
    const batches: string[][] = [];
    for (let i = 0; i < allIds.length; i += 500) batches.push(allIds.slice(i, i + 500));

    void Promise.all(batches.map(threadIds => rpc.call('completedThreads', { threadIds })))
      .then(results => {
        if (!cancelled) setCompletedRoots([...new Set(results.flat())]);
      })
      .catch(err => {
        console.error('[sidebar-solo] completedThreads RPC failed:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [rpc, hideCompleted, threadIdsKey, refreshTick]);

  const completedThreadIds = useMemo(
    () => (hideCompleted && completedRoots.length > 0
      ? new Set(withDescendants(completedRoots, threadIndex.parentOfThread))
      : new Set<string>()),
    [hideCompleted, completedRoots, threadIndex.parentOfThread],
  );

  const activeThreadIds = useMemo(() => {
    const visibleForDim =
      hideCompleted && completedThreadIds.size > 0
        ? threads.filter(t => !completedThreadIds.has(t.id))
        : threads;
    return collectActiveThreadIds(visibleForDim, dimIncludeUnread, dimIncludeSubthreads);
  }, [threads, hideCompleted, completedThreadIds, dimIncludeUnread, dimIncludeSubthreads]);

  useEffect(() => {
    if (!busy && query.data) latestState = query.data;
    latestIndex = threadIndex;
    latestActiveIds = activeThreadIds;
    latestOpenThreadId = openThreadId;
    latestCompletedIds = completedThreadIds;
    latestBusy = busy;
    controller?.update(latestState, latestIndex, latestBusy, latestActiveIds, latestOpenThreadId, latestCompletedIds);
  }, [query.data, threadIndex, activeThreadIds, openThreadId, completedThreadIds, busy]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<SoloActionDetail>).detail;
      if (!detail) return;
      setBusy(true);
      void (async () => {
        try {
          latestState = detail.type === 'setSolo'
            ? await rpc.call('setSolo', { threadIds: detail.threadIds, keepGroups: detail.keepGroups })
            : detail.type === 'toggleDim'
              ? await rpc.call('setDimConfig', { dimInactive: detail.dimInactive })
              : detail.type === 'toggleHideCompleted'
                ? await rpc.call('setDimConfig', { hideCompleted: detail.hideCompleted })
                : await rpc.call('stopSolo', null);
          controller?.update(latestState, latestIndex, true, latestActiveIds, latestOpenThreadId, latestCompletedIds);
          await query.refetch();
        } catch (err) {
          console.error('[sidebar-solo] RPC failed:', err);
        } finally {
          setBusy(false);
        }
      })();
    };

    window.addEventListener(soloActionEvent, handler);
    return () => window.removeEventListener(soloActionEvent, handler);
  }, [rpc, query]);

  return null;
}

export function SoloSettings() {
  const rpc = useRpc<typeof rpcContract>();
  const query = useSoloQuery();
  const [selected, setSelected] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const data = query.data;
  const { threadIndex } = useSidebarIndex(data?.organizationMode ?? 'chronological');

  useEffect(() => {
    if (!data || dirty) return;
    setSelected(data.active ? data.soloThreads : []);
  }, [data, dirty]);

  function toggleThread(id: string) {
    setDirty(true);
    setSelected(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
  }

  function toggleGroup(groupKey: string) {
    const ids = (threadIndex.byGroup.get(groupKey) ?? []).map(t => t.id);
    if (ids.length === 0) return;
    setDirty(true);
    setSelected(prev => {
      const allSelected = ids.every(id => prev.includes(id));
      if (allSelected) return prev.filter(id => !ids.includes(id));
      return [...new Set([...prev, ...ids])];
    });
  }

  async function runAction(
    work: () => Promise<unknown>,
    fallbackError: string,
    options?: { resetDirty?: boolean; clearSelection?: boolean },
  ) {
    const { resetDirty = true, clearSelection = false } = options ?? {};
    setBusy(true);
    setError(null);
    try {
      await work();
      if (resetDirty) setDirty(false);
      if (clearSelection) setSelected([]);
      await query.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : fallbackError);
    } finally {
      setBusy(false);
    }
  }

  if (query.error) {
    return (
      <div className="bb-solo-settings" data-bb-plugin="sidebar-solo">
        <p role="alert">
          Не удалось загрузить состояние Solo: {query.error.message}{' '}
          <button type="button" onClick={() => void query.refetch()}>Повторить</button>
        </p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="bb-solo-settings" data-bb-plugin="sidebar-solo">
        <p className="bb-solo-settings-hint">Загрузка тредов сайдбара…</p>
      </div>
    );
  }

  const activeThreads = visibleSoloThreads(data, threadIndex);
  const displaySelection = data.treeOwner ? activeThreads : selected;
  const activeSoloCount = activeThreads.length;
  const resumableLast = data.lastSoloThreads.filter(id => threadIndex.groupOfThread.has(id));
  const resumableKeepGroups = resolveKeepGroupsForThreads(resumableLast, threadIndex);
  const selectedKeepGroups = resolveKeepGroupsForThreads(selected, threadIndex);

  return (
    <div className="bb-solo-settings" data-bb-plugin="sidebar-solo">
      <div className="bb-solo-dim-section">
        <div className="bb-solo-settings-status">
          <span className="bb-solo-settings-badge" data-active={data.dimInactive ? 'true' : 'false'}>
            {data.dimInactive ? 'Затенение неактивных включено' : 'Затенение неактивных выключено'}
          </span>
          <button
            type="button"
            className="bb-solo-btn"
            disabled={busy}
            onClick={() =>
              void runAction(
                () => rpc.call('setDimConfig', { dimInactive: !data.dimInactive }),
                'Не удалось переключить затенение',
                { resetDirty: false },
              )}
          >
            {data.dimInactive ? 'Выключить' : 'Включить'}
          </button>
        </div>

        <label className="bb-solo-checkbox">
          <input
            type="checkbox"
            checked={data.dimIncludeUnread}
            disabled={busy}
            onChange={event =>
              void runAction(
                () => rpc.call('setDimConfig', { dimIncludeUnread: event.target.checked }),
                'Не удалось сохранить настройку непрочитанных',
                { resetDirty: false },
              )}
          />
          <span>Считать непрочитанные треды активными</span>
        </label>

        <label className="bb-solo-checkbox">
          <input
            type="checkbox"
            checked={data.dimIncludeSubthreads}
            disabled={busy}
            onChange={event =>
              void runAction(
                () => rpc.call('setDimConfig', { dimIncludeSubthreads: event.target.checked }),
                'Не удалось сохранить настройку сабтредов',
                { resetDirty: false },
              )}
          />
          <span>Подсвечивать сабтреды активных тредов</span>
        </label>

        <label className="bb-solo-checkbox">
          <input
            type="checkbox"
            checked={data.hideCompleted}
            disabled={busy}
            onChange={event =>
              void runAction(
                () => rpc.call('setDimConfig', { hideCompleted: event.target.checked }),
                'Не удалось сохранить скрытие завершённых',
                { resetDirty: false },
              )}
          />
          <span>Скрывать завершённые задачи (Jira) и смерженные MR (GitLab)</span>
        </label>

        <div className="bb-solo-color-block">
          <div className="bb-solo-color-label">Цвет текста активных тредов</div>
          <fieldset className="bb-solo-color-fieldset" disabled={busy}>
            <ColorPalette
              color={data.activeThreadColor}
              commitCustomColor
              resetLabel="По умолчанию"
              onChange={color =>
                void runAction(
                  () => rpc.call('setDimConfig', { activeThreadColor: color }),
                  'Не удалось сохранить цвет активных тредов',
                  { resetDirty: false },
                )}
            />
          </fieldset>
        </div>
      </div>

      <p className="bb-solo-settings-hint">
        Выбирайте секции целиком или отдельные треды. Пустые секции скрываются через нативный hiddenGroups, чужие
        треды в частично выбранных секциях сворачиваются. Pinned всегда остаётся видимым.
      </p>

      <div className="bb-solo-settings-status">
        <span className="bb-solo-settings-badge" data-active={data.active ? 'true' : 'false'}>
          <TargetGlyph state="all" />
          {data.active ? `Soloing ${activeSoloCount}/${threadIndex.totalThreads}` : 'Solo не активен'}
        </span>
        <div className="bb-solo-settings-actions">
          {!data.active && resumableLast.length > 0 && resumableKeepGroups.length > 0 && (
            <button
              type="button"
              className="bb-solo-btn"
              disabled={busy}
              onClick={() =>
                void runAction(
                  () => rpc.call('setSolo', { threadIds: resumableLast, keepGroups: resumableKeepGroups }),
                  'Не удалось восстановить Solo',
                )}
            >
              Вернуть последний ({resumableLast.length})
            </button>
          )}
          {data.active && (
            <button
              type="button"
              className="bb-solo-btn"
              disabled={busy}
              onClick={() =>
                void runAction(
                  () => rpc.call('stopSolo', null),
                  'Не удалось выключить Solo',
                  { clearSelection: true },
                )}
            >
              Stop Soloing
            </button>
          )}
        </div>
      </div>

      {data.treeOwner && <div>Фокус задачи {data.treeOwner.split('/').pop()} · Для ручного выбора выйди из Solo.</div>}
      <div className="bb-solo-settings-list">
        {data.availableGroups.map(group => {
          const groupThreads = threadIndex.byGroup.get(group.key) ?? [];
          if (groupThreads.length === 0) return null;
          const pickedCount = groupThreads.filter(t => displaySelection.includes(t.id)).length;
          const gState = pickState(pickedCount, groupThreads.length);
          return (
            <div key={group.key} className="bb-solo-settings-group">
              <button
                type="button"
                className="bb-solo-settings-row bb-solo-settings-group-row"
                aria-pressed={gState === 'all'}
                disabled={busy || !!data.treeOwner}
                onClick={() => toggleGroup(group.key)}
              >
                <span className="bb-solo-settings-dot" data-state={gState}>
                  <TargetGlyph state={gState} />
                </span>
                <span className="bb-solo-settings-name">{group.name}</span>
                <span className="bb-solo-settings-kind">{pickedCount}/{groupThreads.length}</span>
              </button>
              {groupThreads.map(thread => {
                const tState: PickState = displaySelection.includes(thread.id) ? 'all' : 'none';
                return (
                  <button
                    key={thread.id}
                    type="button"
                    className="bb-solo-settings-row bb-solo-settings-thread-row"
                    aria-pressed={tState === 'all'}
                    disabled={busy || !!data.treeOwner}
                    onClick={() => toggleThread(thread.id)}
                  >
                    <span className="bb-solo-settings-dot" data-state={tState}>
                      <TargetGlyph state={tState} />
                    </span>
                    <span className="bb-solo-settings-name">{thread.title}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>

      <div className="bb-solo-settings-footer">
        <button
          type="button"
          className="bb-solo-btn bb-solo-btn-primary"
          disabled={busy || !!data.treeOwner || selected.length === 0 || selectedKeepGroups.length === 0}
          onClick={() =>
            void runAction(
              () => rpc.call('setSolo', { threadIds: selected, keepGroups: selectedKeepGroups }),
              'Не удалось включить Solo',
            )}
        >
          Применить Solo ({displaySelection.length})
        </button>
      </div>

      {error && <p role="alert" className="bb-solo-settings-error">{error}</p>}
    </div>
  );
}
