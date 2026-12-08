import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>');
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  MutationObserver: dom.window.MutationObserver,
});
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });

test('a status refresh waits for the current sidebar scan to reach every page', async () => {
  const { loadPluginApp, renderSlot } = await import('@get-bb/plugin-sdk/testing/app');
  const { act } = await import('@testing-library/react');
  const app = await loadPluginApp(() => import('../app'));
  const overlay = app.appOverlays.find(slot => slot.id === 'jira-sidebar-badges');
  assert.ok(overlay);
  const threads = Array.from({ length: 201 }, (_, index) => ({ id: `thr_${String(index).padStart(3, '0')}` }));
  const calls: Array<{ threadIds: string[]; refreshStatuses: boolean }> = [];
  let finishPage!: () => void;
  const firstPage = new Promise<void>(resolve => { finishPage = resolve; });
  const slot = renderSlot(overlay, {}, {
    sidebarThreads: { threads },
    rpc: {
      sidebarAppearance: () => ({ color: null }),
      sidebarLinks: async input => {
        calls.push(input);
        if (calls.length === 1) await firstPage;
        return {};
      },
    },
  });
  try {
    await act(async () => { await slot.behavior.emitRealtime('sidebar-status-refreshed', {}); });
    assert.equal(calls.length, 1);
    await act(async () => { finishPage(); });
    assert.deepEqual(calls.map(call => [call.threadIds.length, call.refreshStatuses]), [
      [200, true], [1, true], [200, false], [1, false],
    ]);
    assert.deepEqual(calls[1].threadIds, ['thr_200']);
  } finally { slot.lifecycle.unmount(); }
});
