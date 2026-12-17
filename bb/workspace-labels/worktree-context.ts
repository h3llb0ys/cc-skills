import { isDeepStrictEqual } from 'node:util';
import type { BbPluginApi } from '@get-bb/plugin-sdk';
import { z } from 'zod';
import { hostCleanup, linkedWorktreeSchema, type LinkedWorktree } from './cleanup/contract';
import {
  checkoutIdentitySchema, worktreeContextRpc, worktreeContextTag,
  type CheckoutProbe, type VerifiedCheckout, type WorktreeContext,
} from './worktree-context-contract';

const metadataKey = 'worktreeContext';
const batchSize = 20;
const watchLimit = 200;
const storedContextSchema = checkoutIdentitySchema.extend({
  path: z.string().min(1),
  hostId: z.string().min(1),
  baseBranch: z.string().nullable(),
  environmentId: z.string().nullable(),
  previousPaths: z.array(z.string()).default([]),
});
type Stored = z.infer<typeof storedContextSchema>;
type Checkout = Pick<Stored, 'hostId' | 'gitDir' | 'worktreeId'>;
type Thread = { id: string; environmentId: string | null };
type Watch = { value: WorktreeContext | null; environmentId: string | null };
type Metadata = Awaited<ReturnType<BbPluginApi['sdk']['threads']['getPluginMetadata']>>;

const sameCheckout = (a: Checkout, b: Checkout) =>
  a.hostId === b.hostId && a.gitDir === b.gitDir && a.worktreeId === b.worktreeId;
const missing = (error: unknown) => error instanceof Error && 'status' in error && error.status === 404;

function storedContext(metadata: Metadata, linked = linkedWorktreeSchema.safeParse(metadata.worktree).data) {
  return storedContextSchema.safeParse(metadata[metadataKey]).data ??
    (linked ? { ...linked, environmentId: null, previousPaths: [] } : undefined);
}

function conflicts(prior: Stored | undefined, checkout: Checkout, environmentId: string, ...paths: string[]) {
  return prior && !sameCheckout(prior, checkout) && (prior.environmentId === environmentId ||
    prior.hostId === checkout.hostId && paths.some(path => path === prior.path || prior.previousPaths.includes(path)));
}

function remember(checkout: Checkout & { path: string }, baseBranch: string | null, environmentId: string | null,
  prior?: Stored, alias?: string): Stored {
  const { hostId, gitDir, worktreeId, path } = checkout;
  const paths = new Set(prior?.previousPaths);
  if (prior) paths.add(prior.path);
  if (alias) paths.add(alias);
  paths.delete(path);

  return { hostId, gitDir, worktreeId, path, baseBranch, environmentId, previousPaths: [...paths] };
}

export function createWorktreeContexts(bb: BbPluginApi) {
  const { threads, environments } = bb.sdk;
  const host = bb.hosts.experimental_client({ contract: hostCleanup });
  const pending = new Map<string, Promise<unknown>>();
  const watched = new Map<string, Watch>();
  const lifecycle = new AbortController();
  const { signal } = lifecycle;
  const invalidate = (id: string) => bb.rpc.experimental_invalidate([worktreeContextTag(id)]);
  const warn = (error: unknown) => {
    if (!signal.aborted) bb.log.warn(`Worktree context: ${String(error)}`);
  };

  async function listThreads(threadIds: string[]) {
    const options = { threadIds, includeHidden: true, limit: threadIds.length, signal };
    const active = await threads.list(options);
    const absent = threadIds.filter(id => !active.some(thread => thread.id === id));
    const archived = absent.length ? await threads.list({ ...options, threadIds: absent, archived: true }) : [];

    return new Map<string, Thread>([...active, ...archived].map(thread => [thread.id, thread]));
  }

  function serialize<T>(id: string, action: () => Promise<T>) {
    const result = (pending.get(id) ?? Promise.resolve()).catch(() => undefined).then(action);
    pending.set(id, result);
    const clear = () => { if (pending.get(id) === result) pending.delete(id); };
    void result.then(clear, clear);

    return result;
  }

  async function resolve(hostId: string, probe: CheckoutProbe) {
    try {
      return await host.call('resolveCheckout', probe, { hostId, signal });
    } catch (error) {
      if (signal.aborted) throw error;

      return null;
    }
  }

  async function read(thread: Thread): Promise<WorktreeContext | null> {
    const { id: threadId, environmentId } = thread;
    const metadata = await threads.getPluginMetadata({ threadId, signal });
    const previous = storedContext(metadata);
    const environment = environmentId && await environments.get({ environmentId, signal }).catch(error => {
      if (!missing(error)) throw error;

      return null;
    });

    let next = previous;
    let checkout: VerifiedCheckout | null = null;
    if (environment && environment.isWorktree) {
      const { id, hostId, path } = environment;
      if (environment.status === 'ready' && path) {
        checkout = await resolve(hostId, { path });
        if (checkout) {
          const candidate = { ...checkout, hostId };
          if (conflicts(previous, candidate, id, path, candidate.path)) return null;
          const same = previous && sameCheckout(previous, candidate) ? previous : undefined;
          next = remember(candidate, same?.baseBranch ?? environment.mergeBaseBranch ?? environment.baseBranch ?? null, id, same, path);
        }
      }
      if (!checkout && previous?.environmentId !== id) return null;
    }
    if (!next) return null;
    if (!checkout) {
      const { gitDir, worktreeId } = next;
      checkout = await resolve(next.hostId, { gitDir, worktreeId });
      if (!checkout) return null;
      next = remember({ ...checkout, hostId: next.hostId }, next.baseBranch, next.environmentId, next);
    }
    if (!isDeepStrictEqual(metadata[metadataKey], next)) {
      const current = await threads.get({ threadId, signal });
      if (current.deletedAt != null || current.environmentId !== environmentId) return null;
      await threads.updatePluginMetadata({ threadId, set: { [metadataKey]: next }, signal });
    }

    return { path: checkout.path, branch: checkout.branch, repository: checkout.repository, hostId: next.hostId, baseBranch: next.baseBranch };
  }

  function refresh(id: string, load: () => Promise<Map<string, Thread>>, watch = false) {
    // A queued refresh must fetch its own snapshot after the previous writer.
    const queued = pending.has(id);
    return serialize(id, async () => {
      const thread = (await (queued ? listThreads([id]) : load())).get(id);
      const value = thread ? await read(thread).catch(error => {
        if (!missing(error)) throw error;

        return null;
      }) : null;
      const prior = watched.get(id);
      if (watch) watched.delete(id);
      if ((watch && thread) || prior) watched.set(id, { environmentId: thread?.environmentId ?? null, value });
      const oldest = watched.keys().next().value;
      if (watched.size > watchLimit && oldest) watched.delete(oldest);
      if (prior && !isDeepStrictEqual(prior.value, value)) invalidate(id);

      return value;
    });
  }

  async function readBatch(ids: string[], watch = false) {
    const entries: [string, WorktreeContext | null][] = [];
    for (let offset = 0; offset < ids.length && !signal.aborted; offset += batchSize) {
      const batch = ids.slice(offset, offset + batchSize);
      let snapshot: ReturnType<typeof listThreads> | undefined;
      const load = () => snapshot ??= listThreads(batch);
      entries.push(...await Promise.all(batch.map(async (id): Promise<[string, WorktreeContext | null]> =>
        [id, await refresh(id, load, watch)])));
    }

    return Object.fromEntries(entries);
  }

  function link(threadId: string, environment: { id: string; isWorktree: boolean }, binding: LinkedWorktree) {
    return serialize(threadId, async () => {
      const thread = await threads.get({ threadId, signal });
      if (thread.deletedAt != null || thread.environmentId !== environment.id) {
        throw new Error('Окружение треда изменилось. Повторите привязку.');
      }
      const metadata = await threads.getPluginMetadata({ threadId, signal });
      const owned = linkedWorktreeSchema.safeParse(metadata.worktree).data;
      const previous = storedContext(metadata, owned);
      if (conflicts(previous, binding, environment.id, binding.path)) throw new Error('Git worktree по этому пути изменился.');
      const same = previous && sameCheckout(previous, binding) ? previous : undefined;
      const nativeId = environment.isWorktree ? environment.id : same?.environmentId ?? null;
      const next = remember(binding, binding.baseBranch, nativeId, same);
      const ownsCleanup = !environment.isWorktree && (!nativeId || !!owned && sameCheckout(owned, binding));
      const changed = ownsCleanup && !isDeepStrictEqual(owned, binding);
      if (changed || !isDeepStrictEqual(metadata[metadataKey], next)) {
        const set: { [metadataKey]: Stored; worktree?: LinkedWorktree } = { [metadataKey]: next };
        if (changed) set.worktree = binding;
        await threads.updatePluginMetadata({ threadId, set, signal });
        invalidate(threadId);
      }

      return { ownsCleanup, changed };
    });
  }

  function start() {
    const refreshThread = (id: string) => refresh(id, () => listThreads([id])).then(() => undefined, warn);
    bb.rpc.register(worktreeContextRpc, {
      worktreeContexts: ({ keys }) => readBatch([...new Set(keys)], true),
    }, { experimental_discoverable: true });

    const subscriptions = [
      bb.sdk.subscribe({ event: 'thread:changed', callback: event => {
        if (event.id && event.changes.includes('environment-changed')) return refreshThread(event.id);
      } }),
      bb.sdk.subscribe({ event: 'environment:changed', callback: event => {
        for (const [id, state] of watched) {
          if (state.environmentId === event.id) void refreshThread(id);
        }
      } }),
    ];
    for (const event of ['thread.created', 'experimental_thread.read', 'thread.active', 'thread.idle'] as const) {
      bb.events.on(event, ({ thread }) => refreshThread(thread.id));
    }
    bb.events.on('experimental_environment.removed', ({ removal }) => {
      for (const [id, state] of watched) {
        if (state.environmentId === removal.environmentId || state.value?.hostId === removal.hostId) void refreshThread(id);
      }
    });
    bb.events.on('thread.deleted', ({ thread }) => {
      watched.delete(thread.id);
      invalidate(thread.id);
    });

    // Git edits made outside BB have no SDK event.
    let polling = false;
    const timer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        await readBatch([...watched.keys()].filter(id => !pending.has(id)));
      } catch (error) {
        warn(error);
      } finally {
        polling = false;
      }
    }, 30_000);
    timer.unref();
    bb.onDispose(() => {
      lifecycle.abort();
      clearInterval(timer);
      subscriptions.forEach(unsubscribe => unsubscribe());
    });
  }

  return { link, start };
}
