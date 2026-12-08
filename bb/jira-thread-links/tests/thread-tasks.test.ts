import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  CustomEvent: dom.window.CustomEvent,
  HTMLElement: dom.window.HTMLElement,
  MutationObserver: dom.window.MutationObserver,
});
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });

test('Jira sections show the current thread’s links and open its editor', async t => {
  const { loadPluginApp, renderSlot } = await import('@get-bb/plugin-sdk/testing/app');
  const { waitFor } = await import('@testing-library/react');
  const app = await loadPluginApp(() => import('../app'));
  assert.equal(app.composerCustomizations.length, 0);

  const card = app.threadContextCardSections.find(section => section.id === 'jira-task-links');
  const info = app.threadInfoSections.find(section => section.id === 'jira-task-links');
  assert.ok(card);
  assert.equal(card.title, 'Задачи Jira');
  assert.ok(info);

  for (const section of [card, info]) {
    await t.test(section === card ? 'context card' : 'Info tab', async () => {
      const props = { threadId: 'thr_one', projectId: 'proj_one', environment: null };
      let keys: string[] = [];
      let color: string | null = '#8b5cf6';
      let statusColors: Record<string, string> = {};
      let openedThread: string | undefined;
      const onEdit = (event: Event) => { openedThread = (event as CustomEvent<string>).detail; };
      window.addEventListener('jira-thread-links:edit', onEdit);
      const slot = renderSlot(section, props, {
        rpc: {
          sidebarAppearance: () => ({ color, instance: 'https://jira.example', statusColors }),
          list: ({ threadIds }: { threadIds: string[] }) => Object.fromEntries(threadIds.map(id => [
            id,
            { keys: id === props.threadId ? keys : [], issues: id === props.threadId ? keys.filter(key => key !== 'AFT-404').map(key => ({
              key,
              summary: `Task ${key}`,
              url: `https://jira.example/browse/${key}`,
              ...(key === 'AFT-1233' ? { workflowStatus: { id: '8', name: 'Product review', category: 'indeterminate' } } : {}),
            })) : [] },
          ])),
        },
      });

      try {
        assert.equal(slot.queryByRole('navigation'), null);
        keys = ['AFT-1196'];
        await slot.behavior.emitRealtime('bindings-changed', { threadId: 'thr_one' });
        const link = await slot.findByRole('link', { name: 'AFT-1196 · Task AFT-1196' });
        assert.equal(link.getAttribute('href'), 'https://jira.example/browse/AFT-1196');
        assert.equal(link.getAttribute('target'), '_blank');
        assert.equal(slot.getAllByRole('link').length, 1);
        const keyLabel = slot.getByText('AFT-1196');
        await waitFor(() => assert.equal(keyLabel.style.color, 'rgb(139, 92, 246)'));
        assert.equal(slot.getByText('Task AFT-1196').style.color, '');
        color = null;
        await slot.behavior.emitRealtime('sidebar-appearance-changed', {});
        assert.equal(keyLabel.style.color, '');
        slot.getByRole('button', { name: 'Изменить' }).click();
        assert.equal(openedThread, 'thr_one');

        keys.push('AFT-1233');
        await slot.behavior.emitRealtime('bindings-changed', { threadId: 'thr_one' });
        await slot.findByRole('link', { name: 'AFT-1233 · Task AFT-1233 · Product review' });
        assert.equal(slot.getAllByRole('link').length, 2);
        const status = slot.getByText('Product review');
        assert.equal(status.style.getPropertyValue('--jira-status-color'), '#579AFF');
        statusColors = { '8': '#8B5CF6' };
        await slot.behavior.emitRealtime('sidebar-appearance-changed', {});
        assert.equal(status.style.getPropertyValue('--jira-status-color'), '#8B5CF6');

        keys = ['AFT-404'];
        color = '#22c55e';
        await slot.behavior.emitRealtime('sidebar-appearance-changed', {});
        await slot.behavior.emitRealtime('bindings-changed', { threadId: 'thr_one' });
        assert.equal(slot.getByText('AFT-404').style.color, 'rgb(34, 197, 94)');
        assert.equal(slot.queryByRole('link'), null);
        assert.ok(slot.getByRole('button', { name: 'Изменить' }));

        keys = [];
        await slot.behavior.emitRealtime('bindings-changed', { threadId: 'thr_one' });
        assert.equal(slot.queryByRole('navigation'), null);
        assert.equal(slot.queryByRole('button', { name: 'Изменить' }), null);

        keys = ['AFT-1196'];
        await slot.behavior.emitRealtime('bindings-changed', { threadId: 'thr_one' });
        await slot.findByRole('link', { name: 'AFT-1196 · Task AFT-1196' });
        slot.lifecycle.rerender(createElement(section.component, { ...props, threadId: 'thr_two' }));
        assert.equal(slot.queryByRole('navigation'), null);
      } finally {
        window.removeEventListener('jira-thread-links:edit', onEdit);
        slot.lifecycle.unmount();
      }
    });
  }
});
