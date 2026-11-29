import type { PluginThreadActionRegistration } from '@get-bb/plugin-sdk';
import * as Dialog from '@radix-ui/react-dialog';
import {
  experimental_THREAD_ACTION_GROUPS,
  useRpc,
} from '@get-bb/plugin-sdk/app';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { cleanupRpc, type CleanupAction, type CleanupRequestInput, type Preview } from './contract';

const labels = { archive: 'Архивировать и очистить', delete: 'Удалить и очистить', worktree: 'Архивировать worktree' };
type Request = CleanupRequestInput;
let request: Request | null = null;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function setRequest(next: Request | null) {
  request = next;
  for (const listener of listeners) listener();
}

export function cleanupAction(action: CleanupAction): PluginThreadActionRegistration<undefined> {
  const label = labels[action];
  const icon = action === 'archive' ? 'FolderMinus' : 'Trash2';
  return {
    id: action + '-and-cleanup',
    title: label,
    icon,
    group: experimental_THREAD_ACTION_GROUPS.lifecycle,
    item({ thread }) {
      return { label, icon, run: () => {
        if (!request) setRequest({ threadId: thread.id, action });
      } };
    },
  };
}

export function archiveWorktree(threadId: string, worktreeKey: string) {
  if (!request) setRequest({ threadId, action: 'worktree', worktreeKey });
}

export function CleanupOverlay() {
  const current = useSyncExternalStore(subscribe, () => request);
  return current && <CleanupRequest key={current.threadId + current.action} current={current} />;
}

const SAMPLE_LIMIT = 8;

function CleanupSample({ items, total }: { items: string[]; total: number }) {
  if (!items.length) return null;
  const shown = items.slice(0, SAMPLE_LIMIT);
  const remaining = Math.max(0, total - shown.length);
  return (
    <ul className="workspace-cleanup-list">
      {shown.map((item, index) => <li key={`${index}:${item}`}>{item}</li>)}
      {remaining > 0 && <li className="workspace-cleanup-more">… и ещё {remaining}</li>}
    </ul>
  );
}

function CleanupRequest({ current }: { current: Request }) {
  const { call } = useRpc<typeof cleanupRpc>();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const deleting = current.action === 'delete';
  const standalone = current.action === 'worktree';

  async function execute(plan: Preview) {
    const toastId = toast.loading(current.action === 'archive' && plan.nativeLifecycle && !plan.inspection
      ? 'Архивация…' : standalone ? 'Очистка worktree…' : 'Очистка рабочего окружения…');
    setBusy(true);
    try {
      const result = await call('execute', {
        ...current,
        token: plan.token,
        discardFiles: (plan.inspection?.fileCount ?? 0) > 0,
        discardCommits: (plan.inspection?.unmergedCount ?? 0) > 0,
        confirmDelete: deleting,
        confirmArchive: current.action === 'archive' && Boolean(plan.nativeLifecycle),
      });
      if (result.state === 'done') {
        toast.success(result.message, { id: toastId });
      } else {
        toast.error(result.message, { id: toastId });
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error), { id: toastId });
    } finally {
      setRequest(null);
    }
  }

  useEffect(() => {
    let cancelled = false;
    void call('prepare', current).then(plan => {
      if (cancelled) return;
      if (!deleting && !plan.nativeLifecycle && !plan.inspection?.fileCount && !plan.inspection?.unmergedCount) {
        void execute(plan);
      } else {
        setPreview(plan);
      }
    }).catch(error => {
      if (cancelled) return;
      toast.error(error instanceof Error ? error.message : String(error));
      setRequest(null);
    });
    return () => { cancelled = true; };
  }, [current, call, deleting]);

  if (!preview) return null;
  const { inspection, nativeLifecycle } = preview;
  const destructive = Boolean(inspection?.fileCount || inspection?.unmergedCount);
  const actionLabel = current.action === 'archive' && nativeLifecycle && !inspection
    ? 'Архивировать тред'
    : labels[current.action];
  return (
    <Dialog.Root open onOpenChange={open => { if (!open && !busy) setRequest(null); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="workspace-cleanup-backdrop" />
        <Dialog.Content className="workspace-cleanup-dialog" onOpenAutoFocus={event => {
          event.preventDefault();
          cancelButton.current?.focus();
        }}>
          <Dialog.Title>{actionLabel}</Dialog.Title>
          <Dialog.Description>
            {preview.title}{inspection && ` · ${inspection.branch ?? inspection.head.slice(0, 8)}`}
          </Dialog.Description>
          {preview.path && <p className="workspace-cleanup-path">{preview.path}</p>}
          {deleting && <p>История треда будет удалена без возможности восстановления.</p>}
          {nativeLifecycle && <p>BB может удалить управляемые окружения вместе с локальными файлами.</p>}
          {standalone && <p>Будут удалены worktree и его локальная ветка.</p>}
          {inspection && inspection.fileCount > 0 && (
            <>
              <p>Будут удалены незакоммиченные и игнорируемые файлы ({inspection.fileCount}).</p>
              <CleanupSample items={inspection.files} total={inspection.fileCount} />
            </>
          )}
          {inspection && inspection.unmergedCount > 0 && (
            <>
              <p>{inspection.branch
                ? `В ветке есть невлитые коммиты (${inspection.unmergedCount}). Ветка будет удалена.`
                : `В worktree есть невлитые коммиты (${inspection.unmergedCount}). Они могут стать недоступны.`}</p>
              <CleanupSample items={inspection.commits} total={inspection.unmergedCount} />
            </>
          )}
          <footer>
            <button type="button" ref={cancelButton} disabled={busy} onClick={() => setRequest(null)}>Отмена</button>
            <button type="button" className="workspace-cleanup-danger"
              disabled={busy}
              onClick={() => void execute(preview)}>
              {destructive ? 'Удалить принудительно' : actionLabel}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
