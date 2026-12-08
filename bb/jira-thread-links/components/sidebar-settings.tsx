import { ColorPalette } from '../../shared-ui/color-palette';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRealtime, useRealtimeConnectionState, useRpc } from '@get-bb/plugin-sdk/app';
import type { rpcContract } from '../server';
import { statusColor, statusOverride, type JiraStatus, type SidebarAppearance } from '../lib/sidebar-appearance';

export function useSidebarAppearance() {
  const rpc = useRpc<typeof rpcContract>();
  const connection = useRealtimeConnectionState();
  const [value, setValue] = useState<SidebarAppearance>();
  const [error, setError] = useState('');
  const reads = useRef({ started: 0, accepted: 0, ignoreThrough: 0, revision: -1 });

  const refresh = useCallback(async () => {
    const state = reads.current;
    const request = ++state.started;
    try {
      const next = await rpc.call('sidebarAppearance', null);
      if (request !== state.started || request <= state.ignoreThrough) return;
      if (next.revision !== undefined && next.revision < state.revision) return;
      state.accepted = request;
      state.revision = next.revision ?? state.revision;
      setValue(next);
      setError('');
    } catch (cause) {
      if (request > state.ignoreThrough && request === state.started) {
        setError(`Не удалось загрузить цвет: ${String(cause)}`);
      }
    }
  }, [rpc]);

  useEffect(() => {
    void refresh();
    return () => { reads.current.started++; };
  }, [refresh, connection]);

  useRealtime('sidebar-appearance-changed', () => { void refresh(); });

  const beginSave = () => reads.current.started;
  function acceptSaved(next: SidebarAppearance, saveStartReadSeq: number) {
    const state = reads.current;
    state.ignoreThrough = Math.max(state.ignoreThrough, saveStartReadSeq);
    if (next.revision === undefined) {
      if (state.started !== saveStartReadSeq) return;
    } else {
      if (next.revision < state.revision ||
          (next.revision === state.revision && state.accepted > saveStartReadSeq)) return;
      state.revision = next.revision;
    }
    setValue(next);
    setError('');
  }

  return { data: value, error, refresh, beginSave, acceptSaved };
}

type StatusColorEdit = { instance: string; statusId: string; color: string | null };
type PendingColor = StatusColorEdit | { color: string | null };

function WorkflowColors({ appearance, pending, save }: {
  appearance: SidebarAppearance | undefined;
  pending: PendingColor | undefined;
  save: (input: StatusColorEdit) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const connection = useRealtimeConnectionState();
  const [catalog, setCatalog] = useState<{ instance: string | null; statuses: JiraStatus[]; complete: boolean }>();
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const request = useRef(0);

  const refresh = useCallback(async () => {
    const version = ++request.current;
    setLoading(true);
    setError('');
    try {
      const next = await rpc.call('workflowStatuses', null);
      if (version === request.current) setCatalog(next);
    } catch (cause) {
      if (version === request.current) setError(`Не удалось загрузить статусы: ${String(cause)}`);
    } finally {
      if (version === request.current) setLoading(false);
    }
  }, [rpc]);

  useEffect(() => {
    void refresh();
    return () => { request.current++; };
  }, [refresh, connection]);
  useRealtime('jira-instance-changed', () => {
    setCatalog(undefined);
    setExpanded(null);
    void refresh();
  });

  const instance = catalog?.instance;
  const filter = query.trim().toLocaleLowerCase();
  const visibleStatuses = catalog?.statuses.filter(status => status.name.toLocaleLowerCase().includes(filter)) ?? [];
  const names = new Map<string, number>();
  for (const { name } of catalog?.statuses ?? []) names.set(name, (names.get(name) ?? 0) + 1);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Цвет статуса применяется в обоих сайдбарах.</p>
        <button type="button" className="text-xs underline" disabled={loading || !!pending} onClick={() => void refresh()}>
          Обновить статусы
        </button>
      </div>
      {loading && <p role="status">Загрузка статусов…</p>}
      {error && <p role="alert">{error}</p>}
      {catalog && !instance && <p className="text-sm text-muted-foreground">Подключи Jira в настройках Jira Boards.</p>}
      {instance && !catalog.complete && (
        <p className="text-sm text-muted-foreground">Полный список Jira недоступен. Здесь статусы из уже загруженных задач.</p>
      )}
      {catalog && instance && catalog.statuses.length === 0 && <p className="text-sm text-muted-foreground">Статусов пока нет.</p>}
      {catalog && instance && catalog.statuses.length > 0 && (
        <input type="search" aria-label="Поиск по статусам Jira" placeholder="Найти статус"
          className="w-full rounded border border-input bg-background px-2 py-1 text-sm"
          value={query} onChange={event => setQuery(event.target.value)} />
      )}
      {filter && !visibleStatuses.length && <p className="text-sm text-muted-foreground">Такого статуса в списке нет.</p>}
      {instance && visibleStatuses.map(status => {
          const override = statusOverride(appearance, instance, status.id);
          const color = pending && 'statusId' in pending && pending.instance === instance && pending.statusId === status.id
            ? pending.color : override ?? null;
          const open = expanded === status.id;
          return (
            <div key={status.id} className="jira-status-rule">
              <button type="button" className="jira-status-toggle" aria-expanded={open}
                onClick={() => setExpanded(open ? null : status.id)}>
                <span className="jira-status-badge"
                  style={{ '--jira-status-color': statusColor(status, color ?? undefined) } as React.CSSProperties}>{status.name}</span>
                {(names.get(status.name) ?? 0) > 1 && <span className="text-xs text-muted-foreground">ID {status.id}</span>}
                <span className="text-xs text-muted-foreground">{color ?? 'Цвет категории'}</span>
              </button>
              {open && (
                <fieldset disabled={!!pending || loading || !appearance} className="mt-2 min-w-0" aria-label={status.name}>
                  <ColorPalette color={color} customColorLabel={`Цвет статуса «${status.name}»`}
                    commitCustomColor onChange={next => { if (next !== color) save({ instance, statusId: status.id, color: next }); }} />
                </fieldset>
              )}
            </div>
          );
        })}
    </div>
  );
}

export function SidebarColorSettings() {
  const rpc = useRpc<typeof rpcContract>();
  const { data, error, refresh, beginSave, acceptSaved } = useSidebarAppearance();
  const [pending, setPending] = useState<PendingColor>();
  const [saveError, setSaveError] = useState('');
  const saving = useRef(false);
  const fallback = pending && !('statusId' in pending) ? pending.color : data?.color ?? null;

  async function save(change: () => Promise<SidebarAppearance>, color: PendingColor) {
    if (saving.current) return;
    saving.current = true;
    const readSeq = beginSave();
    setPending(color);
    setSaveError('');
    try {
      acceptSaved(await change(), readSeq);
    } catch (cause) {
      setSaveError(`Не удалось сохранить цвет: ${String(cause)}`);
    } finally {
      saving.current = false;
      setPending(undefined);
    }
  }

  return (
    <div>
      <WorkflowColors appearance={data} pending={pending}
        save={input => void save(() => rpc.call('saveStatusColor', input), input)} />
      <p className="mb-2 mt-4 text-sm text-muted-foreground">Цвет номера задачи без статуса</p>
      {data
        ? <fieldset disabled={!!pending} className="min-w-0" aria-label="Цвет Jira-номеров">
            <ColorPalette color={fallback} commitCustomColor onChange={next => {
              if (next !== data.color) void save(() => rpc.call('saveSidebarAppearance', { color: next }), { color: next });
            }} />
          </fieldset>
        : !error && <p role="status">Загрузка…</p>}
      {saveError && <p role="alert" className="mt-3 text-destructive">{saveError}</p>}
      {error && (
        <p role="alert">
          {error} <button type="button" onClick={() => void refresh()}>Повторить</button>
        </p>
      )}
    </div>
  );
}
