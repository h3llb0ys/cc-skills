import { experimental_PluginRpcRefusal, type BbPluginApi } from '@get-bb/plugin-sdk';
import { setTimeout as sleep } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  hostname,
  mrKey,
  pipelineTag,
  type PipelineRequest,
  rpc,
  snapshot,
  snapshotTag,
  worker,
  type CheckoutIdentity,
  type Snapshot,
} from './contract';

const DETAILS_CONCURRENCY = 3;
const empty = (): Snapshot => ({ links: [], candidates: [], active: null, notice: null });
const hostList = (value: string) => [...new Set(['gitlab.com', ...value.toLowerCase().split(/[\s,]+/).filter(Boolean)])];

function errorCategory(error: unknown): string {
  if (error && typeof error === 'object' && 'category' in error && typeof (error as { category?: unknown }).category === 'string') {
    return (error as { category: string }).category;
  }
  if (error instanceof z.ZodError) return 'invalid_response';
  if (error instanceof Error) {
    if (error.name === 'AbortError') return 'aborted';
    if (error.message.includes('glab недоступен')) return 'glab_missing';
    if (error.message.includes('не ответил вовремя')) return 'glab_timeout';
    if (error.message.includes('некорректный JSON')) return 'glab_invalid_json';
    if (error.message.includes('GitLab не ответил на запрос')) return 'glab_command_failed';
  }
  return 'request_failed';
}

function sameCheckout(first: CheckoutIdentity, second: CheckoutIdentity): boolean {
  return first.environmentId === second.environmentId &&
    first.hostId === second.hostId &&
    first.path === second.path &&
    first.hostname === second.hostname &&
    first.project === second.project &&
    first.branch === second.branch;
}

async function mapConcurrent<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

export default function plugin(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({ contract: worker });
  const settings = bb.settings.define({
    gitlabHosts: {
      type: 'string',
      label: 'Дополнительные хосты GitLab',
      default: '',
      description: 'Хосты через запятую или пробел, например gitlab.example.com.',
      experimental_schema: z.string().refine(value => hostList(value).every(item => hostname.safeParse(item).success)),
    },
    showSidebarBadges: {
      type: 'boolean',
      label: 'Показывать MR в списке тредов',
      default: false,
      description: 'Добавляет цветные ссылки на сохранённые MR рядом с заголовками тредов.',
    },
    refreshMinutes: {
      type: 'number',
      label: 'Обновление MR в открытом треде, минуты',
      default: 3,
      description: '0 означает проверку только при открытии треда.',
      experimental_schema: z.number().int().min(0).max(1440),
    },
  });
  const pending = new Map<string, Promise<unknown>>();
  let intervalChanged = new AbortController();
  let hostsChanged = new AbortController();
  let lastHostsKey: string | undefined;
  settings.onChange(() => {
    intervalChanged.abort();
    intervalChanged = new AbortController();
    void settings.get().then(current => {
      const nextKey = hostList(current.gitlabHosts).sort().join('\0');
      if (lastHostsKey !== undefined && lastHostsKey !== nextKey) {
        hostsChanged.abort();
        hostsChanged = new AbortController();
      }
      lastHostsKey = nextKey;
    }).catch(() => {});
  });

  function decode(value: unknown): Snapshot {
    const result = snapshot.safeParse(value);
    if (!result.success) return empty();
    const data = result.data;
    // Hide legacy candidates persisted without checkout identity until the next refresh.
    if (data.candidates.length > 0 && !data.candidatesCheckout) {
      return { ...data, candidates: [] };
    }
    return data;
  }

  async function read(threadId: string) {
    const metadata = await bb.sdk.threads.getPluginMetadata({ threadId });
    return decode(metadata.mergeRequests);
  }

  async function save(threadId: string, current: Snapshot, previous: Snapshot) {
    if (isDeepStrictEqual(current, previous)) return;
    await bb.sdk.threads.updatePluginMetadata({ threadId, set: { mergeRequests: current } });
    bb.rpc.experimental_invalidate([snapshotTag(threadId)]);
  }

  async function transact<T>(threadId: string, change: () => Promise<T>): Promise<T> {
    const operation = (pending.get(threadId) ?? Promise.resolve()).catch(() => {}).then(change);
    pending.set(threadId, operation);
    try {
      return await operation;
    } finally {
      if (pending.get(threadId) === operation) pending.delete(threadId);
    }
  }

  async function verifyLiveCheckout(
    threadId: string,
    expectedCheckout: CheckoutIdentity,
    signal: AbortSignal,
    extraHosts: readonly string[] = [],
  ): Promise<boolean> {
    if (signal.aborted) return false;
    const initialHosts = hostList((await settings.get()).gitlabHosts);
    if (!initialHosts.includes(expectedCheckout.hostname)) return false;
    const thread = await bb.sdk.threads.get({ threadId, signal });
    if (signal.aborted || !thread.environmentId || thread.environmentId !== expectedCheckout.environmentId) {
      return false;
    }
    const env = await bb.sdk.environments.get({ environmentId: thread.environmentId, signal });
    if (signal.aborted || !env.path || !env.hostId || env.hostId !== expectedCheckout.hostId || env.path !== expectedCheckout.path) {
      return false;
    }
    const liveCheckout = await host.call('checkout', { path: env.path, hosts: initialHosts }, { hostId: env.hostId, signal });
    if (signal.aborted || !liveCheckout) return false;
    const latestHosts = hostList((await settings.get()).gitlabHosts);
    if (signal.aborted || !latestHosts.includes(expectedCheckout.hostname)) return false;
    if (extraHosts.some(item => !latestHosts.includes(item))) return false;
    return sameCheckout(expectedCheckout, {
      environmentId: thread.environmentId,
      hostId: env.hostId,
      path: env.path,
      hostname: liveCheckout.hostname,
      project: liveCheckout.project,
      branch: liveCheckout.branch,
    });
  }

  function connectionCheck() {
    const connections = new Map<string, Promise<boolean>>();
    return (hostId: string) => {
      const current = connections.get(hostId);
      if (current) return current;
      const lookup = bb.sdk.hosts.get({ hostId }).then(
        row => row.status === 'connected' && row.lifecycle.phase === 'active',
        () => false,
      );
      connections.set(hostId, lookup);
      return lookup;
    };
  }

  async function refresh(threadId: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const thread = await bb.sdk.threads.get({ threadId, signal });
    const hosts = hostList((await settings.get()).gitlabHosts);
    lastHostsKey = [...hosts].sort().join('\0');
    const connected = connectionCheck();

    let discovered: {
      active: Snapshot['active'];
      checkout?: CheckoutIdentity;
      candidates: Snapshot['candidates'];
      notice: string | null;
    } = { active: null, candidates: [], notice: null };

    if (thread.environmentId) {
      try {
        const env = await bb.sdk.environments.get({ environmentId: thread.environmentId, signal });
        const { hostId, path } = env;
        if (path && hostId && await connected(hostId)) {
          const result = await host.call('discover', { path, hosts }, { hostId, signal });
          const rawCheckout = result.checkout ?? result.active;
          discovered.active = result.active;
          discovered.candidates = result.candidates.map(mr => ({ ...mr, hostId }));
          if (rawCheckout) {
            discovered.checkout = {
              environmentId: thread.environmentId,
              hostId,
              path,
              hostname: rawCheckout.hostname,
              project: rawCheckout.project,
              branch: rawCheckout.branch,
            };
          }
        }
      } catch (error) {
        if (signal.aborted) throw error;
        bb.log.warn(`GitLab discover failed (${errorCategory(error)}) for thread ${threadId}.`);
        discovered.notice = 'Не удалось проверить текущую ветку. Проверьте доступ к GitLab и авторизацию glab.';
      }
    }

    signal.throwIfAborted();
    await transact(threadId, async () => {
      signal.throwIfAborted();
      const current = await read(threadId);
      const next: Snapshot = {
        links: current.links,
        candidates: [],
        active: discovered.active,
        notice: discovered.notice,
      };
      if (discovered.candidates.length === 1) {
        const [candidate] = discovered.candidates;
        const stillMatches = discovered.checkout
          ? await verifyLiveCheckout(threadId, discovered.checkout, signal, [candidate.hostname])
          : hostList((await settings.get()).gitlabHosts).includes(candidate.hostname);
        signal.throwIfAborted();
        if (stillMatches) {
          const known = current.links.find(link => mrKey(link) === mrKey(candidate));
          next.links = [
            ...current.links.filter(link => mrKey(link) !== mrKey(candidate)),
            { ...(known ?? { ...candidate, stale: false }), hostId: candidate.hostId },
          ];
        } else {
          next.active = null;
        }
      } else if (discovered.candidates.length > 1) {
        const linked = new Set(current.links.map(mrKey));
        next.candidates = discovered.candidates.filter(candidate => !linked.has(mrKey(candidate)));
        if (next.candidates.length > 0 && discovered.checkout) {
          next.candidatesCheckout = discovered.checkout;
        }
      }
      signal.throwIfAborted();
      await save(threadId, next, current);
      await updateLinks(threadId, next, signal, connected);
    });
  }

  // Read and apply in the same per-thread queue as discovery and manual selection.
  function refreshLinks(threadId: string, signal: AbortSignal, connected = connectionCheck()) {
    return transact(threadId, async () => {
      signal.throwIfAborted();
      await updateLinks(threadId, await read(threadId), signal, connected);
    });
  }

  async function updateLinks(threadId: string, current: Snapshot, signal: AbortSignal, connected: ReturnType<typeof connectionCheck>) {
    if (!current.links.length) return;
    const hosts = hostList((await settings.get()).gitlabHosts);
    lastHostsKey = hosts.sort().join('\0');
    const refreshed = await mapConcurrent(current.links, DETAILS_CONCURRENCY, async link => {
      signal.throwIfAborted();
      try {
        const { hostname, project, projectId, iid, hostId } = link;
        if (hosts.includes(hostname) && await connected(hostId)) {
          const mr = { hostname, project, projectId, iid };
          const details = await host.call('details', { mr }, { hostId, signal });
          return { ...details, hostId, stale: false };
        }
      } catch (error) {
        if (signal.aborted) throw error;
        bb.log.warn(`GitLab details failed (${errorCategory(error)}) for ${mrKey(link)}.`);
      }
      return { ...link, stale: true };
    });

    const allowed = hostList((await settings.get()).gitlabHosts);
    signal.throwIfAborted();
    const links = refreshed.map((link, i) => allowed.includes(link.hostname) && allowed.includes(current.links[i].hostname)
      ? link : { ...current.links[i], stale: true });
    await save(threadId, { ...current, links }, current);
    if (links.some(link => link.headPipeline)) bb.rpc.experimental_invalidate([pipelineTag(threadId)]);
  }

  async function resolvePipeline({ threadId, key, pipelineId }: PipelineRequest, rpcSignal: AbortSignal) {
    const signal = AbortSignal.any([rpcSignal, hostsChanged.signal]);
    const current = await read(threadId);
    const link = current.links.find(item => mrKey(item) === key);
    if (!link || link.stale || link.headPipeline?.id !== pipelineId ||
        !hostList((await settings.get()).gitlabHosts).includes(link.hostname)) {
      throw new experimental_PluginRpcRefusal({ code: 'not_found', message: 'Пайплайн MR недоступен.' });
    }
    const { hostname, project, projectId, iid, hostId, headPipeline } = link;
    signal.throwIfAborted();
    return { args: { mr: { hostname, project, projectId, iid }, pipeline: headPipeline }, options: { hostId, signal } };
  }

  bb.rpc.register(rpc, {
    async snapshot({ keys }) {
      if (!keys.length) return {};
      const byThread = new Map<string, Snapshot>();
      for (let offset = 0; offset < keys.length; offset += 200) {
        const { threads } = await bb.sdk.threads.experimental_listPluginMetadata({
          threadIds: keys.slice(offset, offset + 200),
        });
        for (const { threadId, metadata } of threads) {
          byThread.set(threadId, decode(metadata.mergeRequests));
        }
      }
      return Object.fromEntries(keys.map(threadId => [threadId, byThread.get(threadId) ?? empty()]));
    },
    async refreshLinks({ threadIds }, { experimental_signal }) {
      const signal = AbortSignal.any([experimental_signal, hostsChanged.signal]);
      const connected = connectionCheck();
      for (const id of new Set(threadIds)) {
        signal.throwIfAborted();
        await refreshLinks(id, signal, connected);
      }
      return null;
    },
    watchLinks: ({ keys }) => Object.fromEntries(keys.map(threadId => [threadId, true as const])),
    watch: ({ keys }) => Object.fromEntries(keys.map(threadId => [threadId, true as const])),
    async pipelineStages(input, { experimental_signal: signal }) {
      const { args, options } = await resolvePipeline(input, signal);
      return host.call('pipelineStages', args, options);
    },
    async pipelineJobs(input, { experimental_signal: signal }) {
      const { args, options } = await resolvePipeline(input, signal);
      return host.call('pipelineJobs', args, options);
    },
    async jobTrace(input, { experimental_signal: signal }) {
      const { args, options } = await resolvePipeline(input, signal);
      return host.call('jobTrace', { ...args, jobId: input.jobId }, options);
    },
    choose: async ({ threadId, key }, { experimental_signal: signal }) => {
      const initial = await read(threadId);
      const selected = initial.candidates.find(candidate => mrKey(candidate) === key);
      const expectedCheckout = initial.candidatesCheckout;
      if (!selected || !expectedCheckout) return false;
      const { hostname: mrHost, project, projectId, iid, hostId } = selected;
      if (!await verifyLiveCheckout(threadId, expectedCheckout, signal, [mrHost])) return false;

      const details = await host.call('details', { mr: { hostname: mrHost, project, projectId, iid } }, { hostId, signal });
      return transact(threadId, async () => {
        if (signal.aborted) return false;
        const current = await read(threadId);
        if (!current.candidates.some(candidate => mrKey(candidate) === key)) return false;
        if (!current.candidatesCheckout || !sameCheckout(current.candidatesCheckout, expectedCheckout)) return false;
        if (!await verifyLiveCheckout(threadId, expectedCheckout, signal, [mrHost, details.hostname])) return false;
        const nextLinks = [
          ...current.links.filter(link => mrKey(link) !== mrKey(details)),
          { ...details, hostId, stale: false },
        ];
        const { active, notice } = current;
        await save(threadId, { links: nextLinks, candidates: [], active, notice }, current);
        return true;
      });
    },
  });

  for (const method of ['watch', 'watchLinks'] as const) {
    bb.rpc.experimental_whileWatched(method, async (read, signal) => {
      if ('key' in read) await watch(read.key, signal, method === 'watch' ? refresh : refreshLinks);
    });
  }

  async function watch(threadId: string, signal: AbortSignal, update: typeof refresh) {
    if (!/^thr_[a-zA-Z0-9_-]+$/.test(threadId)) return;
    while (!signal.aborted) {
      const hostsSignal = hostsChanged.signal;
      const runSignal = AbortSignal.any([signal, hostsSignal]);
      try {
        await update(threadId, runSignal);
      } catch (error) {
        if (hostsSignal.aborted && !signal.aborted) continue;
        if (!signal.aborted) bb.log.warn(`Не удалось обновить MR открытого треда (${errorCategory(error)}).`);
      }
      while (!signal.aborted) {
        const changed = intervalChanged.signal;
        const sleepHostsSignal = hostsChanged.signal;
        if (hostsSignal.aborted) break;
        const minutes = (await settings.get()).refreshMinutes;
        try {
          await sleep(minutes === 0 ? 2_147_483_647 : minutes * 60_000, undefined, {
            signal: AbortSignal.any([signal, changed, sleepHostsSignal]),
          });
          if (minutes !== 0) break;
        } catch {
          if (signal.aborted) return;
          if (sleepHostsSignal.aborted) break;
        }
      }
    }
  }
}
