import type { PluginThreadActionRegistration } from '@get-bb/plugin-sdk';
import * as Dialog from '@radix-ui/react-dialog';
import { experimental_THREAD_ACTION_GROUPS, useRpc, useSettings } from '@get-bb/plugin-sdk/app';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { cleanupRpc, type CleanupAction, type CleanupRequestInput as Request, type Preview } from './contract';

const cleanupLabels = {
  archive: 'Архивировать и очистить',
  delete: 'Удалить и очистить',
  worktree: 'Архивировать worktree',
};
const cleanupIcon = 'workspace-labels/archive-cleanup';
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

export const cleanupAction: PluginThreadActionRegistration<CleanupAction> = {
  id: 'archive-and-cleanup',
  title: 'Очистить worktree и завершить тред',
  icon: cleanupIcon,
  group: experimental_THREAD_ACTION_GROUPS.lifecycle,
  useData() {
    return useSettings().values?.threadCleanupAction === 'delete' ? 'delete' : 'archive';
  },
  item({ thread, data: action }) {
    return { label: cleanupLabels[action], icon: cleanupIcon, run: () => {
      if (!request) setRequest({ threadId: thread.id, action });
    } };
  },
};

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

function worktrees({ group, inspection }: Preview) {
  return group?.worktrees ?? (inspection ? [inspection] : []);
}

function CleanupRequest({ current }: { current: Request }) {
  const { call } = useRpc<typeof cleanupRpc>();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const deleting = current.action === 'delete';
  const standalone = current.action === 'worktree';

  const actionLabel = cleanupLabels[current.action];

  async function execute(plan: Preview) {
    const toastId = toast.loading('Выполняется очистка…');
    const items = worktrees(plan);
    setBusy(true);
    try {
      const result = await call('execute', {
        ...current,
        token: plan.token,
        discardFiles: items.some(item => item.fileCount > 0),
        discardCommits: items.some(item => item.unmergedCount > 0),
        confirmDelete: deleting,
        confirmArchive: current.action === 'archive',
      });
      const notify = result.state === 'done' ? toast.success : toast.error;
      notify(result.message, { id: toastId });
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
      if (standalone && !plan.inspection?.fileCount && !plan.inspection?.unmergedCount) {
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
  }, [current, call, standalone]);

  if (!preview) return null;
  const { inspection, nativeLifecycle, group } = preview;
  const items = worktrees(preview);
  const history = group ? 'История треда и сабтредов' : 'История треда';
  const confirmLabel = deleting && group ? 'Удалить тред и сабтреды' : actionLabel;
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
            {!standalone && (
              <span className="workspace-cleanup-consequence">
                {history} {deleting ? 'будет удалена без возможности восстановления.' : 'сохранится в архиве.'}
              </span>
            )}
          </Dialog.Description>
          {preview.path && !inspection && <p className="workspace-cleanup-path">{preview.path}</p>}
          {group && (
            <>
              <p>Связанные треды ({group.relatedTitles.length})</p>
              <CleanupSample items={group.relatedTitles} total={group.relatedTitles.length} />
            </>
          )}
          {(nativeLifecycle || group?.managedWorkspace) && <p>BB может удалить управляемые окружения вместе с локальными файлами.</p>}
          {items.length > 0 && <p>Worktree и связанные локальные ветки будут удалены.</p>}
          {items.map(item => (
            <div key={item.gitDir + item.worktreeId}>
              <p className="workspace-cleanup-path">{item.path}{group && item.branch && ` · ${item.branch}`}</p>
              {item.fileCount > 0 && (
                <>
                  <p>Будут удалены незакоммиченные и игнорируемые файлы ({item.fileCount}).</p>
                  <CleanupSample items={item.files} total={item.fileCount} />
                </>
              )}
              {item.unmergedCount > 0 && (
                <>
                  <p>Невлитые коммиты ({item.unmergedCount}) могут стать недоступны.</p>
                  <CleanupSample items={item.commits} total={item.unmergedCount} />
                </>
              )}
            </div>
          ))}
          <footer>
            <button type="button" ref={cancelButton} disabled={busy} onClick={() => setRequest(null)}>Отмена</button>
            <button type="button" className="workspace-cleanup-danger"
              disabled={busy}
              onClick={() => void execute(preview)}>
              {standalone ? 'Удалить принудительно' : confirmLabel}
            </button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
