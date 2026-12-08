import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  experimental_InfoSection as InfoSection,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from '@get-bb/plugin-sdk/app';
import type { rpcContract } from '../server';
import type { TaskLink } from '../lib/rows';
import { issueStatusColor } from '../lib/sidebar-appearance';
import { useSidebarAppearance } from './sidebar-settings';

export const taskSectionTitle = 'Задачи Jira';
export const editEvent = 'jira-thread-links:edit';

export function editThreadTasks(threadId: string) {
  window.dispatchEvent(new CustomEvent(editEvent, { detail: threadId }));
}

type ThreadTasksProps = { threadId: string; inInfoTab?: boolean };

function ThreadTasks({ threadId, inInfoTab }: ThreadTasksProps) {
  const rpc = useRpc<typeof rpcContract>();
  const connection = useRealtimeConnectionState();
  const { data: appearance } = useSidebarAppearance();
  const keyStyle = appearance?.color ? { color: appearance.color } : undefined;
  const [tasks, setTasks] = useState<{ keys: string[]; issues: TaskLink[] }>({ keys: [], issues: [] });
  const request = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++request.current;
    try {
      const rows = await rpc.call('list', { threadIds: [threadId] });
      if (version === request.current) setTasks(rows[threadId] ?? { keys: [], issues: [] });
    } catch (error) {
      // Keep this thread's saved links during a transient disconnect.
      console.warn('Could not refresh thread Jira links', error);
    }
  }, [rpc, threadId]);
  useEffect(() => {
    void refresh();
    return () => { request.current++; };
  }, [refresh, connection]);
  useRealtime('bindings-changed', payload => {
    const changed = typeof payload === 'object' && payload !== null && 'threadId' in payload
      ? (payload as { threadId?: unknown }).threadId
      : undefined;
    if (!changed || changed === threadId) void refresh();
  });
  useRealtime('sidebar-status-refreshed', () => { void refresh(); });

  if (!tasks.keys.length) return null;

  const editButton = (
    <button type="button" className="rounded px-1 text-xs text-muted-foreground hover:text-foreground"
      onClick={() => editThreadTasks(threadId)}>
      Изменить
    </button>
  );
  const links = (
    <nav aria-label="Задачи Jira этого треда" className="grid min-w-0 gap-1">
      {tasks.keys.map(key => {
        const issue = tasks.issues.find(item => item.key === key);
        if (!issue) return <span key={key} className="px-1 py-1 text-xs text-muted-foreground" style={keyStyle}>{key}</span>;
        const status = issue.workflowStatus;
        const label = [key, issue.summary, status?.name].filter(Boolean).join(' · ');
        return (
          <a key={issue.key} href={issue.url} target="_blank" rel="noopener noreferrer"
            aria-label={label} title={label}
            className="flex min-w-0 items-baseline gap-2 rounded px-1 py-1 text-xs hover:bg-accent">
            <span className="shrink-0 font-medium text-foreground" style={status ? undefined : keyStyle}>{issue.key}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{issue.summary}</span>
            {status && <span className="jira-status-badge jira-status-label"
              style={{ '--jira-status-color': issueStatusColor(appearance, status, issue.url, key) } as React.CSSProperties}>
              {status.name}
            </span>}
          </a>
        );
      })}
    </nav>
  );

  return inInfoTab
    ? <InfoSection label={taskSectionTitle} trailing={editButton}>{links}</InfoSection>
    : <div className="grid min-w-0 gap-1">
        <div className="justify-self-end">{editButton}</div>
        {links}
      </div>;
}

export function TaskCardSection({ threadId }: ThreadTasksProps) {
  return <ThreadTasks key={threadId} threadId={threadId} />;
}

export function TaskInfoSection({ threadId }: ThreadTasksProps) {
  return <ThreadTasks key={threadId} threadId={threadId} inInfoTab />;
}
