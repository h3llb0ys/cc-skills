import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { z } from 'zod';
import type { BbPluginApi } from '@get-bb/plugin-sdk';
import { mrKey, mrUrl, rpc, type MergeRequest, type Snapshot } from '../contract';
import { presentation } from '../presentation';
import plugin from '../server';

const metadataSchema = z.record(z.string(), z.json());
const threadId = 'thr_test';
const repo = { hostname: 'gitlab.example.com', project: 'group/repo', projectId: 42 };
const first: MergeRequest = {
  ...repo, iid: 12, title: 'First', branch: 'feature/one', target: 'main',
  state: 'opened', pipeline: 'warning',
};
const second: MergeRequest = {
  ...first, iid: 13, title: 'Second', branch: 'feature/two', pipeline: 'failed',
};

function fixture() {
  let value: Snapshot | undefined;
  let metadataWrites = 0;
  let discoveryReads = 0;
  let detailReads = 0;
  let refreshLinks!: (input: { threadIds: string[] }, context: { experimental_signal: AbortSignal }) => Promise<null>;
  let readSnapshots!: (input: { keys: string[] }) => Promise<Record<string, Snapshot>>;
  const batches: string[][] = [];
  let select!: (input: { threadId: string; key: string }, context: { experimental_signal: AbortSignal }) => Promise<boolean>;
  let watch!: (read: { key: string }, signal: AbortSignal) => Promise<void>;
  let watchLinks!: typeof watch;
  let minutes = 0;
  let gitlabHosts = repo.hostname;
  let settingsChanged!: () => void;
  const details = new Map([first, second].map(mr => [mrKey(mr), mr]));
  const fixture = {
    candidates: [first],
    active: first.branch,
    checkoutProject: repo.project,
    onCheckout: undefined as (() => Promise<void> | void) | undefined,
    onDetails: undefined as (() => Promise<void> | void) | undefined,
    details,
    current: () => value,
    metadataWrites: () => metadataWrites,
    refreshLinks: () => refreshLinks({ threadIds: [threadId, threadId] }, { experimental_signal: new AbortController().signal }),
    snapshot: (keys: string[]) => readSnapshots({ keys }),
    batches,
    requests: () => [discoveryReads, detailReads],
    choose: (mr: MergeRequest) => select({ threadId, key: mrKey(mr) }, { experimental_signal: new AbortController().signal }),
    interval: (value: number) => { minutes = value; settingsChanged(); },
    setHosts: (value: string) => { gitlabHosts = value; },
    enter: (linksOnly = false) => {
      const controller = new AbortController();
      const done = (linksOnly ? watchLinks : watch)({ key: threadId }, controller.signal);
      return async () => { controller.abort(); await done; };
    },
  };
  plugin({
    hosts: { experimental_client: () => ({
      call: async (method: string, input: { mr: MergeRequest }) => {
        if (method === 'checkout') {
          await fixture.onCheckout?.();
          return { hostname: repo.hostname, project: fixture.checkoutProject, branch: fixture.active };
        }
        if (method === 'discover') {
          discoveryReads++;
          const canonicalProject = fixture.candidates[0]?.project ?? fixture.checkoutProject;
          return {
            active: { hostname: repo.hostname, project: canonicalProject, branch: fixture.active },
            checkout: { hostname: repo.hostname, project: fixture.checkoutProject, branch: fixture.active },
            candidates: fixture.candidates,
          };
        }
        detailReads++;
        await fixture.onDetails?.();
        const result = details.get(mrKey(input.mr));
        if (!result) throw new Error('offline');
        return result;
      },
    }) },
    settings: { define: () => ({
      get: async () => ({ gitlabHosts, refreshMinutes: minutes }),
      onChange: (callback: () => void) => { settingsChanged = callback; },
    }) },
    sdk: {
      threads: {
        experimental_listPluginMetadata: async ({ threadIds }: { threadIds: string[] }) => {
          batches.push(threadIds);
          const threads = value && threadIds.includes(threadId)
            ? [{ threadId, metadata: { mergeRequests: value } }] : [];
          return { threads };
        },
        getPluginMetadata: async () => ({ mergeRequests: value }),
        updatePluginMetadata: async ({ set }: { set: { mergeRequests: Snapshot } }) => {
          metadataSchema.parse(set);
          metadataWrites++;
          value = set.mergeRequests;
        },
        get: async () => ({ environmentId: 'env_test' }),
      },
      environments: { get: async () => ({ hostId: 'host_test', path: '/checkout' }) },
      hosts: { get: async () => ({ status: 'connected', lifecycle: { phase: 'active' } }) },
    },
    rpc: {
      register: (_contract: unknown, handlers: { refreshLinks: typeof refreshLinks; choose: typeof select; snapshot: typeof readSnapshots }) => {
        refreshLinks = handlers.refreshLinks;
        select = handlers.choose;
        readSnapshots = handlers.snapshot;
      },
      experimental_whileWatched: (name: string, handler: typeof watch) => {
        if (name === 'watchLinks') watchLinks = handler;
        else watch = handler;
      },
      experimental_invalidate: () => {},
    },
    log: { warn: () => {} },
  } as unknown as BbPluginApi);
  return fixture;
}

async function eventually(check: () => void) {
  for (let attempt = 0; ; attempt++) {
    try {
      check();
      return;
    } catch (error) {
      if (attempt === 100) throw error;
      await delay(5);
    }
  }
}

test('links the new branch and retains the prior merged MR', async () => {
  const env = fixture();
  let leave = env.enter();
  try {
    await eventually(() => assert.equal(env.current()?.links[0]?.iid, 12));
    assert.equal(presentation(env.current()!.links[0]).color, 'orange');
    await leave();
    env.candidates = [second];
    env.active = second.branch;
    env.details.set(mrKey(first), { ...first, state: 'merged' });
    leave = env.enter();
    await eventually(() => assert.deepEqual(env.current()?.links.map(link => [link.iid, presentation(link).color]),
      [[12, 'purple'], [13, 'red']]));
  } finally {
    await leave();
  }
});

test('keeps a saved link stale until current GitLab details arrive', async () => {
  const env = fixture();
  let leave = env.enter();
  try {
    await eventually(() => assert.equal(env.current()?.links[0]?.stale, false));
    await leave();

    env.details.delete(mrKey(first));
    leave = env.enter();
    await eventually(() => assert.equal(env.current()?.links[0]?.stale, true));
    await leave();

    let staleBeforeDetails: boolean | undefined;
    env.onDetails = () => { staleBeforeDetails = env.current()?.links[0]?.stale; };
    env.details.set(mrKey(first), { ...first, pipeline: 'passed' });
    leave = env.enter();
    await eventually(() => assert.equal(env.current()?.links[0]?.pipeline, 'passed'));
    assert.equal(staleBeforeDetails, true);
    assert.equal(env.current()?.links[0]?.stale, false);
  } finally {
    await leave();
  }
});

test('requires a choice when the current branch has multiple open MRs', async () => {
  const env = fixture();
  const alternative = { ...second, branch: first.branch, target: 'release' };
  env.candidates = [first, alternative];
  env.details.set(mrKey(alternative), alternative);
  const leave = env.enter();
  try {
    await eventually(() => assert.equal(env.current()?.candidates.length, 2));
    assert.deepEqual(env.current()?.links, []);
    assert.equal(await env.choose(alternative), true);
    assert.deepEqual(env.current()?.links.map(mr => mr.iid), [13]);
    assert.deepEqual(env.current()?.candidates, []);
    assert.ok(!Object.hasOwn(env.current()!, 'candidatesCheckout'));
  } finally {
    await leave();
  }
});

test('does not rewrite unchanged candidates on the next refresh', async () => {
  const env = fixture();
  env.candidates = [first, { ...second, branch: first.branch }];
  let leave = env.enter();
  try {
    await eventually(() => assert.equal(env.current()?.candidates.length, 2));
    await leave();

    leave = env.enter();
    await eventually(() => assert.equal(env.requests()[0], 2));
    assert.equal(env.metadataWrites(), 1);
  } finally {
    await leave();
  }
});

test('does no periodic reads at zero and stops refreshing when the thread is left', async () => {
  const env = fixture();
  const leave = env.enter();
  try {
    await eventually(() => assert.deepEqual(env.requests(), [1, 1]));
    await delay(25);
    assert.deepEqual(env.requests(), [1, 1]);
    // A short clock interval exercises the same watcher used for minute settings.
    env.interval(0.0002);
    await eventually(() => assert.ok(env.requests()[0] > 1));
  } finally {
    await leave();
  }
  const afterLeave = env.requests();
  await delay(40);
  assert.deepEqual(env.requests(), afterLeave);
});

test('offers an additional MR even when the thread already has a link for the branch', async () => {
  const env = fixture();
  let leave = env.enter();
  try {
    await eventually(() => assert.equal(env.current()?.links[0]?.iid, 12));
    await leave();
    const alternative = { ...second, branch: first.branch, target: 'release' };
    env.candidates = [first, alternative];
    env.details.set(mrKey(alternative), alternative);
    leave = env.enter();
    await eventually(() => assert.deepEqual(env.current()?.candidates.map(mr => mr.iid), [13]));
    assert.equal(await env.choose(alternative), true);
    assert.deepEqual(env.current()?.links.map(mr => mr.iid), [12, 13]);
  } finally {
    await leave();
  }
});

test('refreshes a saved MR using its stable project ID when its project path changes', async () => {
  const env = fixture();
  let leave = env.enter();
  try {
    await eventually(() => assert.equal(env.current()?.links[0]?.iid, 12));
    await leave();
    const moved = { ...first, project: 'group/moved-repo' };
    env.candidates = [];
    env.details.set(mrKey(first), moved);
    leave = env.enter();
    await eventually(() => {
      const links = env.current()!.links;
      assert.equal(links.length, 1);
      assert.equal(mrUrl(links[0]), 'https://gitlab.example.com/group/moved-repo/-/merge_requests/12');
    });
  } finally {
    await leave();
  }
});

test('reads cached sidebar statuses in one batch and fills in missing threads without contacting GitLab', async () => {
  const env = fixture();
  const leave = env.enter();
  try {
    await eventually(() => assert.equal(env.current()?.links[0]?.iid, 12));
  } finally {
    await leave();
  }
  const before = env.requests();
  const keys = [threadId, 'thr_missing'];
  const result = await env.snapshot(keys);
  assert.deepEqual(env.batches, [keys]);
  assert.equal(result[threadId].links[0].iid, 12);
  assert.deepEqual(result.thr_missing.links, []);
  assert.deepEqual(env.requests(), before);
});

test('choose rejects a candidate after checkout branch changes before or during details fetch', async () => {
  const env = fixture();
  const alternative = { ...second, branch: first.branch, target: 'release' };
  env.candidates = [first, alternative];
  env.details.set(mrKey(alternative), alternative);
  const leave = env.enter();
  try {
    await eventually(() => assert.equal(env.current()?.candidates.length, 2));
    env.onDetails = () => { env.active = 'main'; };
    assert.equal(await env.choose(alternative), false);
    assert.deepEqual(env.current()?.links, []);
  } finally {
    await leave();
  }
});

test('choose accepts a candidate when GitLab canonicalized a renamed project path', async () => {
  const env = fixture();
  env.checkoutProject = 'group/old-repo';
  const renamedA = { ...first, project: 'group/renamed-repo' };
  const renamedB = { ...second, project: 'group/renamed-repo', branch: first.branch, target: 'release' };
  env.candidates = [renamedA, renamedB];
  env.details.set(mrKey(renamedB), renamedB);
  const leave = env.enter();
  try {
    await eventually(() => assert.equal(env.current()?.candidates.length, 2));
    assert.equal(await env.choose(renamedB), true);
    assert.deepEqual(env.current()?.links.map(mr => mr.iid), [13]);
  } finally {
    await leave();
  }
});

test('auto-link stops if the GitLab host is removed from settings while checkout verification is in flight', async () => {
  const env = fixture();
  let checkoutChecked = false;
  env.onCheckout = () => {
    checkoutChecked = true;
    env.setHosts('');
  };
  const leave = env.enter();
  try {
    await eventually(() => assert.equal(checkoutChecked, true));
    await delay(20);
    assert.deepEqual(env.current()?.links ?? [], []);
  } finally {
    await leave();
  }
});

test('snapshot handles more than 200 thread keys by chunking SDK metadata reads', async () => {
  const env = fixture();
  const many = Array.from({ length: 205 }, (_, index) => `thr_${index}`);
  const result = await env.snapshot(many);
  assert.equal(Object.keys(result).length, 205);
  assert.deepEqual(env.batches.map(batch => batch.length), [200, 5]);
});

test('removing a GitLab host mid-refresh marks its links stale instead of saving fresh details', async () => {
  const env = fixture();
  let leave = env.enter();
  try {
    await eventually(() => assert.equal(env.current()?.links[0]?.iid, 12));
    await leave();
    env.candidates = [];
    env.details.set(mrKey(first), { ...first, pipeline: 'passed' });
    env.onDetails = () => { env.setHosts(''); };
    leave = env.enter();
    await eventually(() => assert.equal(env.current()?.links[0]?.stale, true));
    assert.equal(env.current()?.links[0]?.pipeline, 'warning');
  } finally {
    await leave();
  }
});

test('validates registered RPC contract inputs and outputs', async () => {
  const env = fixture();
  const validInput = rpc.snapshot.input.parse({ keys: ['thr_one'] });
  const result = rpc.snapshot.output.parse(await env.snapshot(validInput.keys));
  assert.deepEqual(result.thr_one.links, []);
  assert.throws(() => rpc.snapshot.input.parse({ keys: ['bad-id'] }));
  assert.throws(() => rpc.choose.input.parse({ threadId: 'bad-id', key: 'x' }));
});

test('manual refresh checks saved MRs once without discovering or linking a different checkout', async () => {
  const env = fixture();
  const leave = env.enter();
  await eventually(() => assert.equal(env.requests()[1], 1));
  await leave();
  env.candidates = [second];
  env.details.set(mrKey(first), { ...first, state: 'merged' });
  await env.refreshLinks();
  assert.deepEqual(env.requests(), [1, 2]);
  assert.deepEqual(env.current()?.links.map(m => [m.iid, m.state]), [[12, 'merged']]);
});

test('board watches only saved links and does not discover a different branch', async () => {
  const env = fixture();
  const leave = env.enter();
  await eventually(() => assert.equal(env.requests()[1], 1));
  await leave();
  env.candidates = [second];
  env.details.set(mrKey(first), { ...first, pipeline: 'passed' });
  const unwatch = env.enter(true);
  try {
    await eventually(() => assert.equal(env.current()?.links[0]?.pipeline, 'passed'));
    assert.deepEqual(env.requests(), [1, 2]);
  } finally {
    await unwatch();
  }
});

test('overlapping saved-link reads preserve the successful refresh after an earlier failure', async () => {
  const env = fixture();
  const leave = env.enter();
  await eventually(() => assert.equal(env.requests()[1], 1));
  await leave();
  env.details.set(mrKey(first), { ...first, state: 'merged' });
  let fail = true;
  env.onDetails = async () => {
    if (fail) {
      fail = false;
      throw new Error('offline');
    }
    await older;
  };
  const older = env.refreshLinks();
  await Promise.all([older, env.refreshLinks()]);
  assert.equal(env.current()?.links[0].state, 'merged');
  assert.equal(env.current()?.links[0].stale, false);
});
