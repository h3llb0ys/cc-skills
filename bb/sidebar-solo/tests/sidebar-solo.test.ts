import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { mountSidebarSolo, soloActionEvent, type SoloActionDetail } from '../lib/sidebar-solo';
import { buildSidebarThreadIndex, type SoloStateView } from '../lib/solo-state';

const sampleIndex = buildSidebarThreadIndex(
  [
    { id: 't1', displayTitle: 'Auth event', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false },
    { id: 't2', displayTitle: 'Decision history', projectId: 'p1', sectionId: 's1', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false },
    { id: 't3', displayTitle: 'Deposit pilot', projectId: 'p2', sectionId: 's2', parentThreadId: null, isPinned: false, isHidden: false, isArchived: false },
  ],
  'chronological',
);

function createSidebarDom() {
  return new JSDOM(`<!DOCTYPE html><body>
    <div data-testid="app-sidebar-body">
      <div data-testid="app-sidebar-top-reserve-row">
        <div data-testid="sidebar-header-slot">
          <div data-section-style-collapse=""><button type="button">Collapse</button></div>
        </div>
      </div>
      <div data-sidebar-visibility-group="section:s1" data-sidebar-sticky-group="" data-sidebar-section-id="s1" data-sidebar-rename-row="">
        <div class="flex items-center">
          <button type="button" class="text-left"><span class="truncate">Fraudcore</span></button>
          <button type="button" aria-haspopup="menu" aria-controls="menu-s1">...</button>
        </div>
        <div data-sidebar-rename-row=""><div class="flex"><a data-sidebar-thread-id="t1">Auth event</a><button type="button" aria-haspopup="menu" aria-controls="menu-t1">...</button></div></div>
        <div data-sidebar-rename-row=""><div class="flex"><a data-sidebar-thread-id="t2">Decision history</a></div></div>
      </div>
      <div data-sidebar-visibility-group="section:s2" data-sidebar-section-id="s2" data-sidebar-rename-row="">
        <div class="flex items-center">
          <button type="button" class="text-left"><span class="truncate">Payments</span></button>
          <button type="button" aria-haspopup="menu" aria-controls="menu-s2">...</button>
        </div>
        <div data-sidebar-rename-row=""><div class="flex"><a data-sidebar-thread-id="t3">Deposit pilot</a></div></div>
      </div>
    </div>
    <div id="menu-s1" role="menu" data-state="open">
      <button type="button" role="menuitem" data-section-style-menu="">Оформление…</button>
      <button type="button" role="menuitem">Скрыть из списка</button>
    </div>
    <div id="menu-t1" role="menu" data-state="open">
      <button type="button" role="menuitem">Архивировать</button>
    </div>
  </body>`);
}

const inactiveState: SoloStateView = {
  active: false,
  soloThreads: [],
  lastSoloThreads: [],
  dimInactive: false,
  activeThreadColor: null,
  dimIncludeUnread: true,
  dimIncludeSubthreads: true,
  hideCompleted: false,
  organizationMode: 'chronological',
  availableGroups: [
    { key: 'section:s1', name: 'Fraudcore', kind: 'section' },
    { key: 'section:s2', name: 'Payments', kind: 'section' },
  ],
  hiddenGroups: [],
};

test('picking a section selects all its threads, picking a single thread shows partial state and counts', () => {
  const dom = createSidebarDom();
  const doc = dom.window.document;
  const actions: SoloActionDetail[] = [];
  dom.window.addEventListener(soloActionEvent, event => {
    actions.push((event as CustomEvent<SoloActionDetail>).detail);
  });

  const controller = mountSidebarSolo(doc);
  controller.update(inactiveState, sampleIndex);

  const trigger = doc.querySelector<HTMLButtonElement>('[data-sidebar-solo-trigger]')!;
  trigger.click();

  const groupDots = doc.querySelectorAll<HTMLButtonElement>('[data-sidebar-solo-dot="group"]');
  const threadDots = doc.querySelectorAll<HTMLButtonElement>('[data-sidebar-solo-dot="thread"]');
  assert.equal(groupDots.length, 2);
  assert.equal(threadDots.length, 3);
  // Dot sits inside the horizontal flex container of the heading, not the outer block root.
  assert.equal(groupDots[0].parentElement?.classList.contains('flex'), true);
  // Count badge sits immediately after the heading label container.
  const firstLabel = doc.querySelector('[data-sidebar-section-id="s1"] .text-left')!;
  assert.equal(firstLabel.nextElementSibling?.hasAttribute('data-sidebar-solo-count'), true);

  // Pointerdown and click on thread dot must not bubble to the thread row.
  let bubbled = false;
  const rowT1 = doc.querySelector('a[data-sidebar-thread-id="t1"]')!.closest('[data-sidebar-rename-row]')!;
  rowT1.addEventListener('pointerdown', () => { bubbled = true; });
  rowT1.addEventListener('click', () => { bubbled = true; });
  threadDots[0].dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }));
  // Pick single thread t1 -> Fraudcore becomes partial (1/2)
  threadDots[0].click();
  assert.equal(bubbled, false);
  assert.equal(groupDots[0].dataset.pickState, 'partial');
  const counts = [...doc.querySelectorAll('[data-sidebar-solo-count]')].map(el => el.textContent);
  assert.deepEqual(counts, ['1/2', '0/1']);

  // Pick entire Payments section -> total 2/3
  groupDots[1].click();
  assert.equal(groupDots[1].dataset.pickState, 'all');
  const banner = doc.querySelector('[data-sidebar-solo-banner]')!;
  assert.match(banner.textContent ?? '', /2\/3/);

  banner.querySelector<HTMLButtonElement>('.bb-solo-btn-primary')!.click();
  assert.deepEqual(actions, [{ type: 'setSolo', threadIds: ['t1', 't3'], keepGroups: ['section:s1', 'section:s2'] }]);

  controller.dispose();
  assert.equal(doc.querySelector('[data-sidebar-solo-trigger]'), null);
  assert.equal(doc.querySelector('[data-sidebar-solo-count]'), null);
});

test('active Solo collapses non-selected thread rows and displays section counts', () => {
  const dom = createSidebarDom();
  const doc = dom.window.document;
  const controller = mountSidebarSolo(doc);

  controller.update(
    { ...inactiveState, active: true, soloThreads: ['t1'], lastSoloThreads: ['t1'], hiddenGroups: ['section:s2'] },
    sampleIndex,
  );

  const banner = doc.querySelector('[data-sidebar-solo-banner]')!;
  assert.match(banner.textContent ?? '', /Soloing/);
  assert.match(banner.textContent ?? '', /1\/3/);

  const rowT1 = doc.querySelector('a[data-sidebar-thread-id="t1"]')!.closest('[data-sidebar-rename-row]')!;
  const rowT2 = doc.querySelector('a[data-sidebar-thread-id="t2"]')!.closest('[data-sidebar-rename-row]')!;
  assert.equal(rowT1.getAttribute('data-sidebar-solo-hidden'), null);
  assert.equal(rowT2.getAttribute('data-sidebar-solo-hidden'), 'true');

  // Stop cleans up hidden attributes
  controller.update(inactiveState, sampleIndex);
  assert.equal(rowT2.getAttribute('data-sidebar-solo-hidden'), null);
  controller.dispose();
});

test('does not hide pinned thread when index becomes empty after archiving solo thread', () => {
  const dom = new JSDOM(`<!DOCTYPE html><body>
    <div data-testid="app-sidebar-body">
      <div data-testid="app-sidebar-top-reserve-row">
        <div data-testid="sidebar-header-slot"></div>
      </div>
      <div data-sidebar-sticky-group="">
        <div data-sidebar-rename-row=""><div class="flex"><a data-sidebar-thread-id="t_pin">Pinned</a></div></div>
      </div>
    </div>
  </body>`);
  const doc = dom.window.document;
  const emptyIdx = buildSidebarThreadIndex([], 'chronological');
  const controller = mountSidebarSolo(doc);
  controller.update(
    { ...inactiveState, active: true, soloThreads: ['t_archived'], lastSoloThreads: ['t_archived'] },
    emptyIdx,
  );

  const pinRow = doc.querySelector('a[data-sidebar-thread-id="t_pin"]')!.closest('[data-sidebar-rename-row]')!;
  assert.equal(pinRow.getAttribute('data-sidebar-solo-hidden'), null);
  controller.dispose();
});

test('inserts Solo menu item on both section heading and thread row without breaking section-style', () => {
  const dom = createSidebarDom();
  const doc = dom.window.document;
  const controller = mountSidebarSolo(doc);
  controller.update(inactiveState, sampleIndex);

  // Section menu
  doc.querySelector<HTMLButtonElement>('button[aria-controls="menu-s1"]')!.dispatchEvent(
    new dom.window.MouseEvent('click', { bubbles: true }),
  );
  controller.update(inactiveState, sampleIndex);
  const secItems = [...doc.getElementById('menu-s1')!.querySelectorAll('[role="menuitem"]')];
  assert.equal(secItems[0].hasAttribute('data-section-style-menu'), true);
  assert.equal(secItems[1].hasAttribute('data-sidebar-solo-menu'), true);

  // Thread menu
  doc.querySelector<HTMLButtonElement>('button[aria-controls="menu-t1"]')!.dispatchEvent(
    new dom.window.MouseEvent('click', { bubbles: true }),
  );
  controller.update(inactiveState, sampleIndex);
  const thrItems = [...doc.getElementById('menu-t1')!.querySelectorAll('[role="menuitem"]')];
  assert.equal(thrItems[0].hasAttribute('data-sidebar-solo-menu'), true);

  controller.dispose();
});

test('task focus disables manual picking even if the picker was open when focus arrived', () => {
  const dom = createSidebarDom();
  const doc = dom.window.document;
  const controller = mountSidebarSolo(doc);
  controller.update(inactiveState, sampleIndex);
  const trigger = doc.querySelector<HTMLButtonElement>('[data-sidebar-solo-trigger]')!;
  trigger.click();
  controller.update({ ...inactiveState, active: true, soloThreads: ['t1'], treeOwner: 'scope/project/DEV-1' }, sampleIndex);
  assert.equal(trigger.disabled, true);
  trigger.click();
  const banner = doc.querySelector('[data-sidebar-solo-banner]')!;
  assert.match(banner.textContent ?? '', /DEV-1/);
  assert.doesNotMatch(banner.textContent ?? '', /Настроить|Готово/);
  assert.match(banner.textContent ?? '', /Stop Soloing/);
  controller.update(inactiveState, sampleIndex);
  assert.equal(trigger.disabled, false);
  controller.dispose();
});

test('dim inactive mode dims non-active threads, highlights active color, and stacks with Solo', () => {
  const dom = createSidebarDom();
  const doc = dom.window.document;
  const actions: SoloActionDetail[] = [];
  dom.window.addEventListener(soloActionEvent, event => {
    actions.push((event as CustomEvent<SoloActionDetail>).detail);
  });

  const controller = mountSidebarSolo(doc);
  controller.update(inactiveState, sampleIndex, false, new Set(['t1']));

  const dimBtn = doc.querySelector<HTMLButtonElement>('[data-sidebar-solo-dim-trigger]')!;
  assert.ok(dimBtn);
  dimBtn.click();
  assert.deepEqual(actions, [{ type: 'toggleDim', dimInactive: true }]);

  // Stack Solo (t1 + t2) with Dim Inactive (only t1 active), open thread t2 stays bright without active color
  controller.update(
    {
      ...inactiveState,
      active: true,
      soloThreads: ['t1', 't2'],
      dimInactive: true,
      activeThreadColor: '#22c55e',
    },
    sampleIndex,
    false,
    new Set(['t1']),
    't2',
  );

  const sidebar = doc.querySelector<HTMLElement>('[data-testid="app-sidebar-body"]')!;
  assert.equal(sidebar.style.getPropertyValue('--bb-solo-active-color'), '#22c55e');

  const rowT1 = doc.querySelector('a[data-sidebar-thread-id="t1"]')!.closest('[data-sidebar-rename-row]')!;
  const rowT2 = doc.querySelector('a[data-sidebar-thread-id="t2"]')!.closest('[data-sidebar-rename-row]')!;
  const rowT3 = doc.querySelector('a[data-sidebar-thread-id="t3"]')!.closest('[data-sidebar-rename-row]')!;

  assert.equal(rowT1.getAttribute('data-sidebar-solo-dim'), 'active-colored');
  assert.equal(rowT2.getAttribute('data-sidebar-solo-dim'), null);
  assert.equal(rowT3.getAttribute('data-sidebar-solo-hidden'), 'true');
  assert.equal(rowT3.getAttribute('data-sidebar-solo-dim'), null);

  // Collapsed section (no thread rows in DOM) with an active thread in index stays bright; keep color set for dispose check
  doc.querySelector('[data-sidebar-section-id="s2"] [data-sidebar-rename-row]')?.remove();
  controller.update(
    { ...inactiveState, dimInactive: true, activeThreadColor: '#22c55e' },
    sampleIndex,
    false,
    new Set(['t3']),
  );
  const s2Header = doc.querySelector('[data-sidebar-section-id="s2"] .flex')!;
  const s1Header = doc.querySelector('[data-sidebar-section-id="s1"] .flex')!;
  assert.equal(s2Header.getAttribute('data-sidebar-solo-dim-group'), null);
  assert.equal(s1Header.getAttribute('data-sidebar-solo-dim-group'), 'inactive');
  assert.equal(rowT2.getAttribute('data-sidebar-solo-dim'), 'inactive');

  controller.dispose();
  assert.equal(doc.querySelector('[data-sidebar-solo-dim-trigger]'), null);
  assert.equal(rowT2.getAttribute('data-sidebar-solo-dim'), null);
  assert.equal(sidebar.style.getPropertyValue('--bb-solo-active-color'), '');
});

test('hideCompleted button toggles mode and hides completed threads (with subthreads) alongside Solo', () => {
  const dom = createSidebarDom();
  const doc = dom.window.document;
  const actions: SoloActionDetail[] = [];
  dom.window.addEventListener(soloActionEvent, event => {
    actions.push((event as CustomEvent<SoloActionDetail>).detail);
  });

  const controller = mountSidebarSolo(doc);
  controller.update(inactiveState, sampleIndex);

  const hideBtn = doc.querySelector<HTMLButtonElement>('[data-sidebar-solo-hide-completed-trigger]')!;
  assert.ok(hideBtn);
  hideBtn.click();
  assert.deepEqual(actions, [{ type: 'toggleHideCompleted', hideCompleted: true }]);

  controller.update(
    { ...inactiveState, hideCompleted: true },
    sampleIndex,
    false,
    new Set(),
    null,
    new Set(['t1', 't2']),
  );

  const rowT1 = doc.querySelector('a[data-sidebar-thread-id="t1"]')!.closest('[data-sidebar-rename-row]')!;
  const rowT2 = doc.querySelector('a[data-sidebar-thread-id="t2"]')!.closest('[data-sidebar-rename-row]')!;
  const rowT3 = doc.querySelector('a[data-sidebar-thread-id="t3"]')!.closest('[data-sidebar-rename-row]')!;
  assert.equal(rowT1.getAttribute('data-sidebar-solo-hidden'), 'true');
  assert.equal(rowT2.getAttribute('data-sidebar-solo-hidden'), 'true');
  assert.equal(rowT3.getAttribute('data-sidebar-solo-hidden'), null);

  controller.dispose();
  assert.equal(doc.querySelector('[data-sidebar-solo-hide-completed-trigger]'), null);
  assert.equal(rowT1.getAttribute('data-sidebar-solo-hidden'), null);
});

test('hides mounted and unmounted windowed wrappers without hiding mixed parent/env wrappers', () => {
  const dom = new JSDOM(`<!DOCTYPE html><body>
    <div data-testid="app-sidebar-body">
      <div data-testid="app-sidebar-top-reserve-row"><div data-testid="sidebar-header-slot"></div></div>
      <div data-sidebar-visibility-group="section:s1" data-sidebar-section-id="s1" data-sidebar-rename-row="">
        <div class="flex items-center"><button type="button" class="text-left"><span class="truncate">Fraudcore</span></button></div>
        <div id="env-outer" data-sidebar-windowed-item="">
          <div id="mounted-done" data-sidebar-windowed-item="">
            <div data-sidebar-rename-row=""><a data-sidebar-thread-id="t1">Done mounted</a></div>
          </div>
          <div id="unmounted-done" data-sidebar-windowed-item="" data-sidebar-selection-thread-ids="t2" style="height: 30px"></div>
          <div id="unmounted-live" data-sidebar-windowed-item="" data-sidebar-selection-thread-ids="t3" style="height: 30px"></div>
        </div>
      </div>
    </div>
  </body>`);
  const doc = dom.window.document;
  const controller = mountSidebarSolo(doc);

  controller.update(
    { ...inactiveState, hideCompleted: true },
    sampleIndex,
    false,
    new Set(),
    null,
    new Set(['t1', 't2']),
  );

  assert.equal(doc.getElementById('env-outer')!.getAttribute('data-sidebar-solo-hidden'), null);
  assert.equal(doc.getElementById('mounted-done')!.getAttribute('data-sidebar-solo-hidden'), 'true');
  assert.equal(doc.getElementById('unmounted-done')!.getAttribute('data-sidebar-solo-hidden'), 'true');
  assert.equal(doc.getElementById('unmounted-live')!.getAttribute('data-sidebar-solo-hidden'), null);

  controller.dispose();
  assert.equal(doc.getElementById('unmounted-done')!.getAttribute('data-sidebar-solo-hidden'), null);
});
