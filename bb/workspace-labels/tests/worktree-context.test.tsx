import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import type { BbPluginApi, PluginRpcHandlers } from '@get-bb/plugin-sdk';
import { identifyWorktree, resolveCheckout } from '../cleanup/git';
import { createWorktreeContexts } from '../worktree-context';
import { worktreeContextRpc, worktreeContextTag } from '../worktree-context-contract';

function repository(t: TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'workspace-context-')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const repo = join(root, 'repo');
  const worktree = join(root, 'preview-context-bench');
  const moved = join(root, 'AFT-1407 preview context');
  const git = (...args: string[]) => execFileSync('git', args, { stdio: 'pipe' });
  git('init', '-b', 'main', repo);
  git('-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.test',
    '-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', 'Initial commit');
  git('-C', repo, 'worktree', 'add', '-b', 'preview-context-bench', worktree, 'main');
  return { repo, worktree, moved, git };
}

function bbFixture(t: TestContext) {
  type Callback = (payload: unknown) => void | Promise<void>;
  const metadata = new Map<string, Record<string, unknown>>();
  const threads = [{ id: 'preview', environmentId: 'native', archived: false }];
  const native = { id: 'native', hostId: 'host-a', isWorktree: true, status: 'ready',
    path: '', baseBranch: null as string | null, mergeBaseBranch: null as string | null };
  const companion = { ...native, id: 'companion', isWorktree: false };
  const renamed = { ...native, id: 'renamed' };
  const recycled = { ...native, id: 'recycled' };
  const environments = new Map([native, companion, renamed, recycled].map(env => [env.id, env]));

  function plugin() {
    let rpc!: PluginRpcHandlers<typeof worktreeContextRpc>;
    const subscriptions = new Map<string, Callback>();
    const events = new Map<string, Callback>();
    const invalidated: string[] = [];
    const disposers: (() => void)[] = [];
    const probeHosts: string[] = [];
    let writes = 0;
    let onInvalidation: (() => void) | undefined;
    const dispose = () => disposers.splice(0).forEach(disposer => disposer());
    t.after(dispose);
    const api = {
      hosts: { experimental_client: () => ({ call: async (_method: string, probe: Parameters<typeof resolveCheckout>[0],
        { hostId, signal }: { hostId: string; signal: AbortSignal }) => {
        probeHosts.push(hostId);
        return resolveCheckout(probe, signal);
      } }) },
      log: { warn: (message: string) => assert.fail(message) },
      sdk: {
        subscribe: ({ event, callback }: { event: string; callback: Callback }) => {
          subscriptions.set(event, callback);
          return () => subscriptions.delete(event);
        },
        threads: {
          get: async ({ threadId }: { threadId: string }) => ({ ...threads.find(thread => thread.id === threadId)! }),
          list: async ({ threadIds, archived }: { threadIds: string[]; archived?: boolean }) =>
            threads.filter(thread => threadIds.includes(thread.id) && thread.archived === (archived ?? false))
              .map(thread => ({ ...thread })),
          getPluginMetadata: async ({ threadId }: { threadId: string }) => metadata.get(threadId) ?? {},
          updatePluginMetadata: async ({ threadId, set }: { threadId: string; set: Record<string, unknown> }) => {
            writes++;
            metadata.set(threadId, { ...metadata.get(threadId), ...set });
          },
        },
        environments: { get: async ({ environmentId }: { environmentId: string }) => {
          const environment = environments.get(environmentId);
          if (!environment) throw Object.assign(new Error('Environment not found'), { status: 404 });

          return environment;
        } },
      },
      events: { on: (name: string, callback: Callback) => { events.set(name, callback); } },
      rpc: {
        register: (contract: unknown, handlers: typeof rpc) => {
          assert.equal(contract, worktreeContextRpc);
          rpc = handlers;
        },
        experimental_invalidate: (tags: string[]) => {
          invalidated.push(...tags);
          onInvalidation?.();
        },
      },
      onDispose: (callback: () => void) => disposers.push(callback),
    };
    const service = createWorktreeContexts(api as unknown as BbPluginApi);
    service.start();
    return {
      rpc, service, dispose, invalidated, probeHosts,
      get writes() { return writes; },
      nextInvalidation: () => new Promise<void>(resolve => { onInvalidation = resolve; }),
      async switchTo(environmentId: string) {
        threads[0].environmentId = environmentId;
        await subscriptions.get('thread:changed')?.({ id: 'preview', changes: ['environment-changed'] });
      },
      idle: () => events.get('thread.idle')!({ thread: threads[0] }),
    };
  }
  return { plugin, native, companion, renamed, recycled, metadata, thread: threads[0] };
}

test('resolves a moved Git worktree by physical identity, including a branch switch and detached HEAD', async t => {
  const { repo, worktree, moved, git } = repository(t);
  const initial = await resolveCheckout({ path: worktree });
  assert.ok(initial);
  assert.equal(initial.repository, repo);
  assert.equal(initial.branch, 'preview-context-bench');
  assert.equal(await resolveCheckout({ path: repo }), null);

  git('-C', worktree, 'branch', '-m', 'feature/AFT-1407-preview-context');
  git('-C', repo, 'worktree', 'move', worktree, moved);
  const identity = { gitDir: initial.gitDir, worktreeId: initial.worktreeId };
  assert.deepEqual(await resolveCheckout(identity), {
    ...initial, path: moved, branch: 'feature/AFT-1407-preview-context',
  });
  git('-C', moved, 'checkout', '--detach');
  assert.deepEqual(await resolveCheckout(identity), { ...initial, path: moved, branch: null });
  git('-C', repo, 'worktree', 'remove', moved);
  git('-C', repo, 'worktree', 'add', worktree, 'feature/AFT-1407-preview-context');
  assert.equal(await resolveCheckout(identity), null);
});

test('captures an environment switch, follows rename, and survives Companion and reload without granting cleanup', { timeout: 20_000 }, async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { repo, worktree, moved, git } = repository(t);
  const { plugin, native, renamed, recycled, companion, metadata, thread } = bbFixture(t);
  native.path = worktree;
  native.baseBranch = 'main';
  renamed.path = moved;
  recycled.path = moved;
  companion.path = repo;
  companion.hostId = 'host-b';
  thread.environmentId = companion.id;
  let running = plugin();

  assert.deepEqual(await running.rpc.worktreeContexts({ keys: ['preview', 'unknown'] }), { preview: null, unknown: null });
  await running.switchTo(native.id);
  assert.ok(metadata.get('preview')?.worktreeContext);
  assert.ok(running.invalidated.includes(worktreeContextTag('preview')));
  const first = (await running.rpc.worktreeContexts({ keys: ['preview'] })).preview;
  assert.deepEqual(first, { path: worktree, branch: 'preview-context-bench', baseBranch: 'main', repository: repo, hostId: 'host-a' });

  git('-C', worktree, 'branch', '-m', 'feature/AFT-1407-preview-context');
  git('-C', repo, 'worktree', 'move', worktree, moved);
  await running.switchTo(renamed.id);
  await running.idle();
  await running.switchTo(companion.id);
  const expected = { ...first, path: moved, branch: 'feature/AFT-1407-preview-context' };
  assert.deepEqual((await running.rpc.worktreeContexts({ keys: ['preview'] })).preview, expected);
  assert.equal(metadata.get('preview')?.worktree, undefined);
  await running.switchTo('removed-environment');
  assert.deepEqual((await running.rpc.worktreeContexts({ keys: ['preview'] })).preview, expected);
  await running.switchTo(companion.id);
  running.dispose();
  running = plugin();
  thread.archived = true;
  assert.deepEqual(await running.rpc.worktreeContexts({ keys: ['preview', 'missing', 'preview'] }), {
    preview: expected, missing: null,
  });
  assert.deepEqual(running.probeHosts, ['host-a']);

  running.invalidated.length = 0;
  git('-C', moved, 'switch', '-c', 'follow-up');
  const invalidation = running.nextInvalidation();
  t.mock.timers.tick(30_000);
  await invalidation;
  assert.deepEqual(await running.rpc.worktreeContexts({ keys: ['preview'] }), {
    preview: { ...expected, branch: 'follow-up' },
  });
  assert.deepEqual(running.invalidated, [worktreeContextTag('preview')]);

  running.invalidated.length = 0;
  git('-C', repo, 'worktree', 'remove', moved);
  git('-C', repo, 'worktree', 'add', moved, 'follow-up');
  await running.switchTo(recycled.id);
  assert.deepEqual(await running.rpc.worktreeContexts({ keys: ['preview'] }), { preview: null });
  assert.deepEqual(running.invalidated, [worktreeContextTag('preview')]);
  await running.switchTo(companion.id);
  assert.deepEqual(await running.rpc.worktreeContexts({ keys: ['preview'] }), { preview: null });
});

test('links the native checkout idempotently and validates previously registered external links', async t => {
  const { repo, worktree, moved, git } = repository(t);
  const { plugin, native, metadata, companion, thread } = bbFixture(t);
  native.path = worktree;
  const running = plugin();
  const linked = { ...await identifyWorktree({ repo, path: worktree, baseBranch: 'main' }), hostId: native.hostId };
  await running.service.link('preview', native, linked);
  await running.service.link('preview', native, linked);
  assert.equal(running.writes, 1);
  assert.equal(metadata.get('preview')?.worktree, undefined);
  thread.environmentId = companion.id;
  assert.equal((await running.service.link('preview', companion, linked)).ownsCleanup, false);
  assert.equal(running.writes, 1);
  assert.equal(metadata.get('preview')?.worktree, undefined);

  // Simulate an existing pre-upgrade explicit binding, with no context field.
  metadata.set('preview', { worktree: linked });
  thread.environmentId = companion.id;
  git('-C', repo, 'worktree', 'move', worktree, moved);
  const { preview } = await running.rpc.worktreeContexts({ keys: ['preview'] });
  assert.equal(preview?.path, moved);
  assert.equal(preview?.baseBranch, 'refs/heads/main');
  assert.equal(metadata.get('preview')?.worktree, linked);
});
