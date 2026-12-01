import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { experimental_createHostEntryHarness } from '@get-bb/plugin-sdk/testing/host';
import { openWorkspaceRpc } from '../contract.ts';
import host from '../host.ts';

test('the browser can send only the thread and a known application', () => {
  const { input } = openWorkspaceRpc.open;
  const request = { threadId: 'thr_example', application: 'cursor' };
  assert.deepEqual(input.parse(request), request);
  assert.equal(input.safeParse({ ...request, path: '/tmp/other' }).success, false);
  assert.equal(input.safeParse({ ...request, application: 'arbitrary-app' }).success, false);
});

test('the host rejects a file and relative paths before opening an application', {
  skip: process.platform !== 'darwin',
}, async t => {
  const harness = experimental_createHostEntryHarness(host);
  t.after(() => harness.experimental_dispose());

  for (const path of ['.', fileURLToPath(import.meta.url)]) {
    await assert.rejects(harness.experimental_call('open', { path, application: 'finder' }), /недоступна/);
  }
});
