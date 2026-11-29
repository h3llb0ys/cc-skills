import type { BbPluginApi } from '@get-bb/plugin-sdk';
import { createHash } from 'node:crypto';
import { pendingBranchSchema, worktreeHistoryTag, worktreeTag, type LinkedWorktree, type PendingBranch } from './cleanup/contract';

export type HistoryEntry = {
  key: string;
  path: string;
  hostId: string;
  branch: string | null;
  repository: string | null;
  sourceId: string;
  sourceTitle: string | null;
  binding: LinkedWorktree | null;
  removed: boolean;
};

type StoredEntry = Pick<HistoryEntry, 'path' | 'hostId' | 'branch' | 'repository' | 'sourceTitle' | 'binding'>;
type HistoryRow = { sourceId: string; key: string; data: string; removed: 0 | 1 };

export const worktreeKey = (worktree: Pick<LinkedWorktree, 'hostId' | 'gitDir' | 'worktreeId'>) => createHash('sha256').update(JSON.stringify([
  worktree.hostId, worktree.gitDir, worktree.worktreeId,
])).digest('hex');

function decode({ key, sourceId, data, removed }: HistoryRow): HistoryEntry {
  return { ...(JSON.parse(data) as StoredEntry), key, sourceId, removed: removed === 1 };
}

export function createWorktreeHistory(bb: BbPluginApi) {
  let initialized = false;
  function database() {
    const db = bb.storage.database();
    if (!initialized) {
      bb.storage.migrate(db, [`
        CREATE TABLE worktree_history (
          sequence INTEGER PRIMARY KEY,
          source_id TEXT NOT NULL,
          checkout_key TEXT NOT NULL,
          data TEXT NOT NULL,
          linked_at INTEGER NOT NULL,
          removed INTEGER NOT NULL DEFAULT 0,
          UNIQUE (source_id, checkout_key)
        );
      `, `
        CREATE TABLE worktree_history_scope (
          scope_id TEXT NOT NULL,
          source_id TEXT NOT NULL,
          checkout_key TEXT NOT NULL,
          PRIMARY KEY (scope_id, source_id, checkout_key)
        );
      `, 'CREATE INDEX worktree_history_checkout ON worktree_history (checkout_key)', `
        CREATE TABLE pending_branch_cleanup (
          checkout_key TEXT PRIMARY KEY,
          thread_id TEXT,
          host_id TEXT NOT NULL,
          data TEXT NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE INDEX pending_branch_thread ON pending_branch_cleanup (thread_id);
      `]);
      initialized = true;
    }
    return db;
  }

  function remember(sourceId: string, scopeIds: string[], key: string, entry: StoredEntry, linkedAt?: number) {
    const db = database();
    db.transaction(() => {
      const scope = db.prepare('INSERT OR IGNORE INTO worktree_history_scope VALUES (?, ?, ?)');
      for (const scopeId of [sourceId, ...scopeIds]) scope.run(scopeId, sourceId, key);
      db.prepare(`
        INSERT INTO worktree_history (source_id, checkout_key, data, linked_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (source_id, checkout_key) DO UPDATE SET
          data = excluded.data, linked_at = max(worktree_history.linked_at, excluded.linked_at)
        WHERE worktree_history.removed = 0 OR ?
      `).run(sourceId, key, JSON.stringify(entry), linkedAt ?? 0, entry.binding === null ? 1 : 0);
    })();
  }

  function linked(
    sourceId: string,
    sourceTitle: string | null,
    scopes: string[],
    binding: LinkedWorktree,
    linkedAt?: number,
  ) {
    // Git common directories use the host's path separators, which may differ from the server's.
    const gitPath = binding.gitDir.split(/[\\/]/).filter(Boolean);
    const repository = gitPath.at(-1) === '.git' ? gitPath.at(-2) ?? null : gitPath.at(-1) ?? null;
    remember(sourceId, scopes, worktreeKey(binding), {
      path: binding.path,
      hostId: binding.hostId,
      branch: binding.branch,
      repository,
      sourceTitle,
      binding,
    }, linkedAt);
  }

  function list(scopeId: string, descendantIds: string[] = []): HistoryEntry[] {
    const rows = database().prepare(`
      SELECT source_id AS sourceId, checkout_key AS key, data, removed
      FROM worktree_history AS history
      WHERE source_id IN (SELECT value FROM json_each(?))
        OR EXISTS (SELECT 1 FROM worktree_history_scope AS scope
          WHERE scope.scope_id = ? AND scope.source_id = history.source_id AND scope.checkout_key = history.checkout_key)
      ORDER BY linked_at DESC, sequence DESC
    `).all(JSON.stringify(descendantIds), scopeId) as HistoryRow[];
    return rows.map(decode);
  }

  function owners(key: string): string[] {
    return database().prepare('SELECT source_id FROM worktree_history WHERE checkout_key = ? AND removed = 0')
      .pluck().all(key) as string[];
  }

  function markRemoved(key: string) {
    const sourceIds = owners(key);
    database().prepare('UPDATE worktree_history SET removed = 1 WHERE checkout_key = ?').run(key);
    bb.rpc.experimental_invalidate([worktreeHistoryTag, ...sourceIds.map(worktreeTag)]);
  }

  function restoreNative(key: string) {
    database().prepare('UPDATE worktree_history SET removed = 0 WHERE checkout_key = ? AND removed = 1').run(key);
  }

  function isRemoved(binding: LinkedWorktree) {
    return Boolean(database().prepare('SELECT 1 FROM worktree_history WHERE checkout_key = ? AND removed = 1')
      .get(worktreeKey(binding)));
  }

  function hasSource(sourceId: string) {
    return Boolean(database().prepare('SELECT 1 FROM worktree_history WHERE source_id = ? LIMIT 1')
      .get(sourceId));
  }

  function savePendingBranch(
    checkoutKey: string,
    threadId: string | null,
    hostId: string,
    branch: PendingBranch,
  ) {
    database().prepare(`
      INSERT INTO pending_branch_cleanup (checkout_key, thread_id, host_id, data, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (checkout_key) DO UPDATE SET
        thread_id = COALESCE(excluded.thread_id, pending_branch_cleanup.thread_id),
        host_id = excluded.host_id,
        data = excluded.data,
        created_at = excluded.created_at
    `).run(checkoutKey, threadId, hostId, JSON.stringify(branch), Date.now());
  }

  function decodePendingRow(row: { checkoutKey: string; hostId: string; data: string } | undefined) {
    if (!row) return null;
    try {
      const parsed = pendingBranchSchema.safeParse(JSON.parse(row.data));
      if (!parsed.success) return null;
      return { checkoutKey: row.checkoutKey, hostId: row.hostId, branch: parsed.data };
    } catch {
      return null;
    }
  }

  function getPendingBranchByKey(checkoutKey: string) {
    const row = database().prepare(
      'SELECT checkout_key AS checkoutKey, host_id AS hostId, data FROM pending_branch_cleanup WHERE checkout_key = ?',
    ).get(checkoutKey) as { checkoutKey: string; hostId: string; data: string } | undefined;
    return decodePendingRow(row);
  }

  function getPendingBranchByThread(threadId: string) {
    const row = database().prepare(
      'SELECT checkout_key AS checkoutKey, host_id AS hostId, data FROM pending_branch_cleanup WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1',
    ).get(threadId) as { checkoutKey: string; hostId: string; data: string } | undefined;
    return decodePendingRow(row);
  }

  function clearPendingBranch(checkoutKey: string) {
    database().prepare('DELETE FROM pending_branch_cleanup WHERE checkout_key = ?').run(checkoutKey);
  }

  return {
    remember, linked, list, owners, markRemoved, restoreNative, isRemoved, hasSource,
    savePendingBranch, getPendingBranchByKey, getPendingBranchByThread, clearPendingBranch,
  };
}
