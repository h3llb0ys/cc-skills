import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountSidebarSolo, soloActionEvent, type SoloActionDetail } from '../lib/sidebar-solo';
import type { SoloStateView } from '../lib/solo-state';

function createSidebarDom() {
  const dom = new JSDOM(`<!DOCTYPE html><body>
    <div data-testid="app-sidebar-body">
      <div data-testid="app-sidebar-top-reserve-row">
        <div data-testid="sidebar-header-slot">
          <div data-section-style-collapse="">
            <button type="button">Collapse</button>
          </div>
        </div>
      </div>
      <div data-sidebar-visibility-group="section:s1" data-sidebar-section-id="s1">
        <div data-sidebar-rename-row="">
          <button type="button" class="text-left"><span class="truncate">Fraudcore</span></button>
          <button type="button" aria-haspopup="menu" aria-controls="menu-s1">...</button>
        </div>
      </div>
      <div data-sidebar-visibility-group="section:s2" data-sidebar-section-id="s2">
        <div data-sidebar-rename-row="">
          <button type="button" class="text-left"><span class="truncate">Payments</span></button>
          <button type="button" aria-haspopup="menu" aria-controls="menu-s2">...</button>
        </div>
      </div>
    </div>
    <div id="menu-s1" role="menu" data-state="open">
      <button type="button" role="menuitem" data-section-style-menu="">Оформление…</button>
      <button type="button" role="menuitem">Скрыть из списка</button>
    </div>
  </body>`);
  return dom;
}

const inactiveState: SoloStateView = {
  active: false,
  soloGroups: [],
  lastSoloGroups: [],
  organizationMode: 'chronological',
  availableGroups: [
    { key: 'section:s1', name: 'Fraudcore', kind: 'section' },
    { key: 'section:s2', name: 'Payments', kind: 'section' },
  ],
  hiddenGroups: [],
};

test('mounts trigger beside section-style collapse and picks groups via target dots', () => {
  const dom = createSidebarDom();
  const doc = dom.window.document;
  const actions: SoloActionDetail[] = [];
  dom.window.addEventListener(soloActionEvent, event => {
    actions.push((event as CustomEvent<SoloActionDetail>).detail);
  });

  const controller = mountSidebarSolo(doc);
  controller.update(inactiveState);

  const header = doc.querySelector('[data-testid="sidebar-header-slot"]')!;
  assert.ok(header.querySelector('[data-section-style-collapse]'));
  const trigger = header.querySelector<HTMLButtonElement>('[data-sidebar-solo-trigger]')!;
  assert.ok(trigger);

  // Enter pick mode
  trigger.click();
  const banner = doc.querySelector('[data-sidebar-solo-banner]');
  assert.ok(banner);
  assert.match(banner.textContent ?? '', /Выбор Solo/);

  const dots = doc.querySelectorAll<HTMLButtonElement>('[data-sidebar-solo-dot]');
  assert.equal(dots.length, 2);

  // Pick first section
  dots[0].click();
  assert.equal(dots[0].getAttribute('aria-pressed'), 'true');
  assert.equal(doc.querySelector('[data-sidebar-section-id="s1"]')?.getAttribute('data-sidebar-solo-state'), 'picked');
  assert.equal(doc.querySelector('[data-sidebar-section-id="s2"]')?.getAttribute('data-sidebar-solo-state'), 'dimmed');

  // Click Done
  const doneBtn = banner.querySelector<HTMLButtonElement>('.bb-solo-btn-primary')!;
  assert.equal(doneBtn.disabled, false);
  doneBtn.click();

  assert.deepEqual(actions, [{ type: 'setSolo', groups: ['section:s1'] }]);
  assert.equal(doc.querySelectorAll('[data-sidebar-solo-dot]').length, 0);

  controller.dispose();
  assert.equal(doc.querySelector('[data-sidebar-solo-trigger]'), null);
  assert.equal(doc.querySelector('[data-sidebar-solo-banner]'), null);
});

test('inserts Solo menu item after section-style menu item without clobbering it', async () => {
  const dom = createSidebarDom();
  const doc = dom.window.document;
  const controller = mountSidebarSolo(doc);
  controller.update(inactiveState);

  const menuTrigger = doc.querySelector<HTMLButtonElement>('button[aria-controls="menu-s1"]')!;
  menuTrigger.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }));
  controller.update(inactiveState);

  const menu = doc.getElementById('menu-s1')!;
  const items = [...menu.querySelectorAll('[role="menuitem"]')];
  assert.equal(items[0].hasAttribute('data-section-style-menu'), true);
  assert.equal(items[1].hasAttribute('data-sidebar-solo-menu'), true);
  assert.match(items[1].textContent ?? '', /Solo/);

  controller.dispose();
  assert.equal(menu.querySelector('[data-sidebar-solo-menu]'), null);
  assert.ok(menu.querySelector('[data-section-style-menu]'));
});

test('renders active Solo banner with Stop Soloing and Настроить actions', () => {
  const dom = createSidebarDom();
  const doc = dom.window.document;
  const actions: SoloActionDetail[] = [];
  dom.window.addEventListener(soloActionEvent, event => {
    actions.push((event as CustomEvent<SoloActionDetail>).detail);
  });

  const controller = mountSidebarSolo(doc);
  controller.update({
    ...inactiveState,
    active: true,
    soloGroups: ['section:s1'],
    lastSoloGroups: ['section:s1'],
    hiddenGroups: ['section:s2'],
  });

  const banner = doc.querySelector('[data-sidebar-solo-banner]')!;
  assert.match(banner.textContent ?? '', /Soloing/);
  assert.match(banner.textContent ?? '', /1\/2/);

  const buttons = [...banner.querySelectorAll<HTMLButtonElement>('button')];
  const stopBtn = buttons.find(btn => btn.textContent === 'Stop Soloing')!;

  // Repeated refresh with unchanged state must keep the same banner button DOM node.
  controller.update({
    ...inactiveState,
    active: true,
    soloGroups: ['section:s1'],
    lastSoloGroups: ['section:s1'],
    hiddenGroups: ['section:s2'],
  });
  const stopBtnAfter = [...banner.querySelectorAll<HTMLButtonElement>('button')].find(
    btn => btn.textContent === 'Stop Soloing',
  );
  assert.equal(stopBtnAfter, stopBtn);

  stopBtn.click();
  assert.deepEqual(actions, [{ type: 'stopSolo' }]);

  controller.dispose();
});

test('attaches dot to section root rename-row and ignores thread rows in BB 0.51 layout', () => {
  const dom = new JSDOM(`<!DOCTYPE html><body>
    <div data-testid="app-sidebar-body">
      <div data-testid="app-sidebar-top-reserve-row">
        <div data-testid="sidebar-header-slot"></div>
      </div>
      <div data-sidebar-visibility-group="section:s1" data-sidebar-section-id="s1" data-sidebar-rename-row="">
        <button type="button" class="text-left"><span class="truncate">Fraudcore</span></button>
        <div data-sidebar-rename-row="">
          <a data-sidebar-thread-id="thr_1">Thread row</a>
        </div>
      </div>
    </div>
  </body>`);
  const doc = dom.window.document;
  const controller = mountSidebarSolo(doc);
  controller.update(inactiveState);

  doc.querySelector<HTMLButtonElement>('[data-sidebar-solo-trigger]')!.click();
  const dots = doc.querySelectorAll('[data-sidebar-solo-dot]');
  assert.equal(dots.length, 1);
  assert.equal(dots[0].parentElement?.getAttribute('data-sidebar-section-id'), 's1');
  assert.equal(doc.querySelector('a[data-sidebar-thread-id="thr_1"]')?.parentElement?.querySelector('[data-sidebar-solo-dot]'), null);

  controller.dispose();
});

test('Настроить opens inline group picker from availableGroups without mutating hiddenGroups', () => {
  const dom = createSidebarDom();
  const doc = dom.window.document;
  const actions: SoloActionDetail[] = [];
  dom.window.addEventListener(soloActionEvent, event => {
    actions.push((event as CustomEvent<SoloActionDetail>).detail);
  });

  const controller = mountSidebarSolo(doc);
  controller.update({
    ...inactiveState,
    active: true,
    soloGroups: ['section:s1'],
    lastSoloGroups: ['section:s1'],
    hiddenGroups: ['section:s2'],
  });

  const banner = doc.querySelector('[data-sidebar-solo-banner]')!;
  const editBtn = [...banner.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Настроить')!;
  editBtn.click();

  assert.equal(actions.length, 0);
  const pickerItems = banner.querySelectorAll<HTMLButtonElement>('.bb-solo-picker-item');
  assert.equal(pickerItems.length, 2);
  pickerItems[1].click();

  const doneBtn = banner.querySelector<HTMLButtonElement>('.bb-solo-btn-primary')!;
  doneBtn.click();
  assert.deepEqual(actions, [{ type: 'setSolo', groups: ['section:s1', 'section:s2'] }]);

  controller.dispose();
});
