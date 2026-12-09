import { useEffect, useState } from 'react';
import { experimental_useRpcQuery, useRealtime, useRpc } from '@get-bb/plugin-sdk/app';
import { rpcContract } from '../server';
import type { SoloStateView } from '../lib/solo-state';
import { mountSidebarSolo, soloActionEvent, type SoloActionDetail } from '../lib/sidebar-solo';

let controller: ReturnType<typeof mountSidebarSolo> | undefined;
let latestState: SoloStateView | null = null;
let latestBusy = false;

export function mountSoloContentScript() {
  controller = mountSidebarSolo(document);
  controller.update(latestState, latestBusy);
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

function TargetGlyph() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="3" fill="currentColor" />
    </svg>
  );
}

export function SoloOverlay() {
  const rpc = useRpc<typeof rpcContract>();
  const query = useSoloQuery();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!busy && query.data) latestState = query.data;
    latestBusy = busy;
    controller?.update(latestState, latestBusy);
  }, [query.data, busy]);

  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<SoloActionDetail>).detail;
      if (!detail) return;
      setBusy(true);
      void (async () => {
        try {
          latestState = detail.type === 'setSolo'
            ? await rpc.call('setSolo', { groups: detail.groups })
            : await rpc.call('stopSolo', null);
          controller?.update(latestState, true);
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

  useEffect(() => {
    if (!data || dirty) return;
    setSelected(data.active ? data.soloGroups : []);
  }, [data, dirty]);

  function toggleGroup(key: string) {
    setDirty(true);
    setSelected(prev => (prev.includes(key) ? prev.filter(item => item !== key) : [...prev, key]));
  }

  async function runAction(work: () => Promise<unknown>, fallbackError: string, clearSelection = false) {
    setBusy(true);
    setError(null);
    try {
      await work();
      setDirty(false);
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
        <p className="bb-solo-settings-hint">Загрузка групп сайдбара…</p>
      </div>
    );
  }

  const availableSet = new Set(data.availableGroups.map(g => g.key));
  const resumableLast = data.lastSoloGroups.filter(key => availableSet.has(key));

  return (
    <div className="bb-solo-settings" data-bb-plugin="sidebar-solo">
      <p className="bb-solo-settings-hint">
        Скрывает остальные группы стандартного Thread list через нативный hiddenGroups и возвращает исходное состояние
        одним кликом. Pinned всегда остаётся видимым.
      </p>

      <div className="bb-solo-settings-status">
        <span className="bb-solo-settings-badge" data-active={data.active ? 'true' : 'false'}>
          <TargetGlyph />
          {data.active ? `Soloing ${data.soloGroups.length}/${data.availableGroups.length}` : 'Solo не активен'}
        </span>
        <div className="bb-solo-settings-actions">
          {!data.active && resumableLast.length > 0 && (
            <button
              type="button"
              className="bb-solo-btn"
              disabled={busy}
              onClick={() => void runAction(() => rpc.call('setSolo', { groups: resumableLast }), 'Не удалось восстановить Solo')}
            >
              Вернуть последний ({resumableLast.length})
            </button>
          )}
          {data.active && (
            <button
              type="button"
              className="bb-solo-btn"
              disabled={busy}
              onClick={() => void runAction(() => rpc.call('stopSolo', null), 'Не удалось выключить Solo', true)}
            >
              Stop Soloing
            </button>
          )}
        </div>
      </div>

      <div className="bb-solo-settings-list">
        {data.availableGroups.map(group => {
          const checked = selected.includes(group.key);
          return (
            <button
              key={group.key}
              type="button"
              className="bb-solo-settings-row"
              aria-pressed={checked}
              disabled={busy}
              onClick={() => toggleGroup(group.key)}
            >
              <span className="bb-solo-settings-dot" data-checked={checked ? 'true' : 'false'}>
                <TargetGlyph />
              </span>
              <span className="bb-solo-settings-name">{group.name}</span>
              <span className="bb-solo-settings-kind">{group.kind}</span>
            </button>
          );
        })}
      </div>

      <div className="bb-solo-settings-footer">
        <button
          type="button"
          className="bb-solo-btn bb-solo-btn-primary"
          disabled={busy || selected.length === 0}
          onClick={() => void runAction(() => rpc.call('setSolo', { groups: selected }), 'Не удалось включить Solo')}
        >
          Применить Solo ({selected.length})
        </button>
      </div>

      {error && <p role="alert" className="bb-solo-settings-error">{error}</p>}
    </div>
  );
}
