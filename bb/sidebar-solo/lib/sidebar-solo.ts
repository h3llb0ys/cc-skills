import {
  groupKeySchema,
  visibleSoloThreads,
  pickState,
  resolveKeepGroupsForThreads,
  type PickState,
  type SidebarThreadIndex,
  type SoloStateView,
} from './solo-state';

export const soloActionEvent = 'sidebar-solo:action';

export type SoloActionDetail =
  | { type: 'setSolo'; threadIds: string[]; keepGroups: string[] }
  | { type: 'stopSolo' }
  | { type: 'toggleDim'; dimInactive: boolean }
  | { type: 'toggleHideCompleted'; hideCompleted: boolean };

const sidebarSelector = '[data-testid="app-sidebar-body"]';
const topRowSelector = '[data-testid="app-sidebar-top-reserve-row"]';
const headerSlotSelector = `${topRowSelector} [data-testid="sidebar-header-slot"]`;
const threadListSelector = '[data-sidebar-visibility-group], [data-sidebar-sticky-group]';
const groupRootSelector = '[data-sidebar-section-id], [data-sidebar-project-id], [data-sidebar-visibility-group]';
const pinnedSelector = '[data-sidebar-visibility-group="pinned"]';
const rowSelector = '[data-sidebar-rename-row]';
const threadAnchorSelector = '[data-sidebar-thread-id]';
const windowedItemSelector = '[data-sidebar-windowed-item]';

const targetIcons: Record<PickState, string> = {
  all:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
    '<circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="3.2" fill="currentColor"></circle></svg>',
  partial:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
    '<circle cx="12" cy="12" r="9"></circle><line x1="8" y1="12" x2="16" y2="12" stroke-width="2.2" stroke-linecap="round"></line></svg>',
  none:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">' +
    '<circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="2.2" fill="currentColor" opacity="0.45"></circle></svg>',
};

const zapIconSvg =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>';

const hideCompletedIconSvg =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="9"></circle>' +
  '<path d="m9 12 2 2 4-4"></path></svg>';

const emptyIndex: SidebarThreadIndex = {
  totalThreads: 0,
  threads: [],
  byGroup: new Map(),
  groupOfThread: new Map(),
  parentOfThread: new Map(),
};

interface GroupHeading {
  key: string;
  name: string;
  root: HTMLElement;
  row: HTMLElement;
  dotHost: HTMLElement;
  labelContainer: HTMLElement | null;
}

interface ThreadRowRef {
  id: string;
  row: HTMLElement;
  dotHost: HTMLElement;
}

type ActiveMenuTarget =
  | { kind: 'group'; key: string; name: string; trigger: HTMLElement }
  | { kind: 'thread'; threadId: string; trigger: HTMLElement };

function resolveGroupKey(root: HTMLElement): string | null {
  const candidate = root.dataset.sidebarSectionId
    ? `section:${root.dataset.sidebarSectionId}`
    : root.dataset.sidebarProjectId
      ? `project:${root.dataset.sidebarProjectId}`
      : root.dataset.sidebarVisibilityGroup;
  return candidate && groupKeySchema.safeParse(candidate).success ? candidate : null;
}

function isThreadRow(row: HTMLElement): boolean {
  const link = row.querySelector<HTMLElement>(threadAnchorSelector);
  return Boolean(link && link.closest(rowSelector) === row);
}

function findGroupHeading(root: HTMLElement): GroupHeading | null {
  const key = resolveGroupKey(root);
  if (!key) return null;

  const row = root.matches(rowSelector)
    ? root
    : [...root.querySelectorAll<HTMLElement>(rowSelector)].find(
        el => el.closest(groupRootSelector) === root && !isThreadRow(el),
      );
  if (!row || isThreadRow(row)) return null;

  const title = [...row.querySelectorAll<HTMLElement>('span.truncate')].find(
    el => el.parentElement?.classList.contains('text-left') && !isThreadRow(el.closest<HTMLElement>(rowSelector) ?? row),
  ) ?? row.querySelector<HTMLElement>('span.truncate');
  if (root.querySelector('[data-sidebar-rename-editor]')?.contains(title ?? row)) return null;

  const labelContainer = title?.parentElement?.classList.contains('text-left') ? title.parentElement : null;
  const dotHost = labelContainer?.parentElement && row.contains(labelContainer.parentElement)
    ? labelContainer.parentElement
    : row;

  return { key, name: title?.textContent?.trim() || key, root, row, dotHost, labelContainer };
}

function collectVisibleGroups(sidebar: HTMLElement): GroupHeading[] {
  const seen = new Set<string>();
  const groups: GroupHeading[] = [];
  for (const root of sidebar.querySelectorAll<HTMLElement>(groupRootSelector)) {
    const found = findGroupHeading(root);
    if (!found || seen.has(found.key)) continue;
    seen.add(found.key);
    groups.push(found);
  }
  return groups;
}

function collectVisibleThreads(sidebar: HTMLElement, index: SidebarThreadIndex): ThreadRowRef[] {
  const seen = new Set<string>();
  const rows: ThreadRowRef[] = [];
  for (const anchor of sidebar.querySelectorAll<HTMLElement>(threadAnchorSelector)) {
    const id = anchor.dataset.sidebarThreadId;
    if (!id || seen.has(id)) continue;
    const row = anchor.closest<HTMLElement>(rowSelector);
    if (!row || row.closest(pinnedSelector)) continue;
    if (!index.groupOfThread.has(id)) continue;
    seen.add(id);
    const dotHost = anchor.parentElement && row.contains(anchor.parentElement) ? anchor.parentElement : row;
    rows.push({ id, row, dotHost });
  }
  return rows;
}

function getWindowedItemRawThreadIds(item: HTMLElement): string[] {
  const rawIds: string[] = [];
  if (item.dataset.sidebarSelectionThreadIds) {
    rawIds.push(...item.dataset.sidebarSelectionThreadIds.split(/\s+/));
  }
  for (const el of item.querySelectorAll<HTMLElement>('[data-sidebar-thread-id], [data-sidebar-selection-thread-ids]')) {
    if (el.dataset.sidebarThreadId) rawIds.push(el.dataset.sidebarThreadId);
    if (el.dataset.sidebarSelectionThreadIds) rawIds.push(...el.dataset.sidebarSelectionThreadIds.split(/\s+/));
  }
  return [...new Set(rawIds.filter(Boolean))];
}

function expandVisibleSoloThreads(soloThreads: readonly string[], index: SidebarThreadIndex): Set<string> {
  const visible = new Set(soloThreads);
  for (const id of soloThreads) {
    let curr = index.parentOfThread.get(id) ?? null;
    const guard = new Set<string>([id]);
    while (curr && !guard.has(curr)) {
      guard.add(curr);
      visible.add(curr);
      curr = index.parentOfThread.get(curr) ?? null;
    }
  }
  return visible;
}

function pruneMap<K, V extends HTMLElement>(map: Map<K, V>, live?: Set<K>) {
  for (const [key, node] of map) {
    if (!live || !live.has(key)) {
      node.remove();
      map.delete(key);
    }
  }
}

function pruneAttrSet(set: Set<HTMLElement>, attr: string, live?: Set<HTMLElement>) {
  for (const node of set) {
    if (!live || !live.has(node)) {
      node.removeAttribute(attr);
      set.delete(node);
    }
  }
}

function createButton(
  doc: Document,
  label: string,
  className: string,
  disabled: boolean,
  onClick: () => void,
): HTMLButtonElement {
  const btn = doc.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  btn.disabled = disabled;
  btn.addEventListener('click', onClick);
  return btn;
}

export function mountSidebarSolo(doc: Document) {
  const win = doc.defaultView!;
  let state: SoloStateView | null = null;
  let threadIndex: SidebarThreadIndex = emptyIndex;
  let activeThreadIds: ReadonlySet<string> = new Set();
  let completedThreadIds: ReadonlySet<string> = new Set();
  let currentThreadId: string | null = null;
  let picking = false;
  let picked = new Set<string>();
  let busy = false;
  let disposed = false;
  let queued = false;
  let lastBannerKey = '';
  let activeMenu: ActiveMenuTarget | null = null;

  const groupDots = new Map<HTMLElement, HTMLButtonElement>();
  const threadDots = new Map<HTMLElement, HTMLButtonElement>();
  const groupCounts = new Map<HTMLElement, HTMLSpanElement>();
  const markedRoots = new Set<HTMLElement>();
  const markedThreadRows = new Set<HTMLElement>();
  const hiddenTargets = new Set<HTMLElement>();
  const dimmedRows = new Set<HTMLElement>();
  const dimmedGroups = new Set<HTMLElement>();
  const menuItems = new Set<HTMLElement>();

  const triggerBtn = doc.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.dataset.sidebarSoloTrigger = '';
  triggerBtn.title = 'Solo-режим (выбрать секции и треды)';
  triggerBtn.setAttribute('aria-label', 'Solo-режим');
  triggerBtn.innerHTML = targetIcons.all;
  triggerBtn.addEventListener('click', () => {
    if (!busy) picking ? cancelPicking() : enterPicking();
  });

  const dimBtn = doc.createElement('button');
  dimBtn.type = 'button';
  dimBtn.dataset.sidebarSoloDimTrigger = '';
  dimBtn.title = 'Затенять неактивные треды';
  dimBtn.setAttribute('aria-label', 'Затенять неактивные треды');
  dimBtn.innerHTML = zapIconSvg;
  dimBtn.addEventListener('click', () => {
    if (!busy) dispatchAction({ type: 'toggleDim', dimInactive: !state?.dimInactive });
  });

  const hideCompletedBtn = doc.createElement('button');
  hideCompletedBtn.type = 'button';
  hideCompletedBtn.dataset.sidebarSoloHideCompletedTrigger = '';
  hideCompletedBtn.title = 'Скрывать завершённые задачи и смерженные MR';
  hideCompletedBtn.setAttribute('aria-label', 'Скрывать завершённые задачи и смерженные MR');
  hideCompletedBtn.innerHTML = hideCompletedIconSvg;
  hideCompletedBtn.addEventListener('click', () => {
    if (!busy) dispatchAction({ type: 'toggleHideCompleted', hideCompleted: !state?.hideCompleted });
  });

  const banner = doc.createElement('div');
  banner.dataset.sidebarSoloBanner = '';
  banner.setAttribute('role', 'region');
  banner.setAttribute('aria-label', 'Solo-режим сайдбара');

  function dispatchAction(detail: SoloActionDetail) {
    if (!disposed) win.dispatchEvent(new win.CustomEvent<SoloActionDetail>(soloActionEvent, { detail }));
  }

  function liveSoloThreads(): string[] {
    return visibleSoloThreads(state, threadIndex);
  }

  function submitSoloThreads(threadIds: readonly string[]): boolean {
    const keepGroups = resolveKeepGroupsForThreads(threadIds, threadIndex);
    if (threadIds.length === 0 || keepGroups.length === 0) return false;
    dispatchAction({ type: 'setSolo', threadIds: [...new Set(threadIds)], keepGroups });
    return true;
  }

  function getGroupThreadIds(groupKey: string, sidebar?: HTMLElement): string[] {
    const fromIndex = threadIndex.byGroup.get(groupKey);
    if (fromIndex && fromIndex.length > 0) return fromIndex.map(t => t.id);
    if (!sidebar) return [];
    const root = collectVisibleGroups(sidebar).find(g => g.key === groupKey)?.root;
    if (!root) return [];
    return [...root.querySelectorAll<HTMLElement>(threadAnchorSelector)]
      .map(el => el.dataset.sidebarThreadId)
      .filter((id): id is string => Boolean(id));
  }

  function toggleGroupSelection(groupKey: string, sidebar?: HTMLElement) {
    const ids = getGroupThreadIds(groupKey, sidebar);
    if (ids.length === 0) return;
    const allPicked = ids.every(id => picked.has(id));
    for (const id of ids) allPicked ? picked.delete(id) : picked.add(id);
    refresh();
  }

  function enterPicking() {
    picking = true;
    picked = new Set(liveSoloThreads());
    refresh();
  }

  function cancelPicking() {
    picking = false;
    picked.clear();
    refresh();
  }

  function applyPicking() {
    const ids = [...picked];
    if (!submitSoloThreads(ids)) return;
    picking = false;
    picked.clear();
    refresh();
  }

  function clearPickDecorations() {
    pruneMap(groupDots);
    pruneMap(threadDots);
    pruneAttrSet(markedRoots, 'data-sidebar-solo-state');
    pruneAttrSet(markedThreadRows, 'data-sidebar-solo-thread-state');
  }

  function buildBannerHead(count: number, total: number): HTMLElement {
    const head = doc.createElement('div');
    head.className = 'bb-solo-banner-head';

    const left = doc.createElement('div');
    left.className = 'bb-solo-banner-left';

    const icon = doc.createElement('span');
    icon.className = 'bb-solo-banner-icon';
    icon.innerHTML = targetIcons.all;

    const label = doc.createElement('span');
    label.className = 'bb-solo-banner-label';
    label.textContent = picking ? 'Выбор Solo' : state?.treeOwner ? 'Solo · ' + state.treeOwner.split('/').pop() : 'Soloing';

    const counter = doc.createElement('span');
    counter.className = 'bb-solo-banner-count';
    counter.textContent = total > 0 ? `${count}/${total}` : `${count}`;

    left.append(icon, label, counter);

    const actions = doc.createElement('div');
    actions.className = 'bb-solo-banner-actions';
    if (picking) {
      actions.append(
        createButton(doc, 'Готово', 'bb-solo-btn bb-solo-btn-primary', picked.size === 0 || busy, applyPicking),
        createButton(doc, 'Отмена', 'bb-solo-btn', busy, cancelPicking),
      );
    } else {
      if (!state?.treeOwner) actions.append(createButton(doc, 'Настроить', 'bb-solo-btn', busy, enterPicking));
      actions.append(
        createButton(doc, 'Stop Soloing', 'bb-solo-btn', busy, () => dispatchAction({ type: 'stopSolo' })),
      );
    }
    head.append(left, actions);
    return head;
  }

  function buildInlinePicker(): HTMLElement | null {
    if (!state) return null;
    const list = doc.createElement('div');
    list.className = 'bb-solo-picker-list';

    for (const group of state.availableGroups) {
      const threads = threadIndex.byGroup.get(group.key) ?? [];
      if (threads.length === 0) continue;
      const pickedInGroup = threads.filter(t => picked.has(t.id)).length;
      const gState = pickState(pickedInGroup, threads.length);

      const groupBtn = doc.createElement('button');
      groupBtn.type = 'button';
      groupBtn.className = 'bb-solo-picker-item bb-solo-picker-group';
      groupBtn.dataset.pickerKey = `group:${group.key}`;
      groupBtn.dataset.pickState = gState;
      groupBtn.setAttribute('aria-pressed', gState === 'all' ? 'true' : 'false');
      groupBtn.disabled = busy;
      groupBtn.innerHTML = `<span class="bb-solo-picker-dot">${targetIcons[gState]}</span>`;

      const gName = doc.createElement('span');
      gName.className = 'bb-solo-picker-name';
      gName.textContent = group.name;

      const gCnt = doc.createElement('span');
      gCnt.className = 'bb-solo-picker-cnt';
      gCnt.textContent = `${pickedInGroup}/${threads.length}`;

      groupBtn.append(gName, gCnt);
      groupBtn.addEventListener('click', () => toggleGroupSelection(group.key));
      list.append(groupBtn);

      for (const thread of threads) {
        const tState: PickState = picked.has(thread.id) ? 'all' : 'none';
        const tBtn = doc.createElement('button');
        tBtn.type = 'button';
        tBtn.className = 'bb-solo-picker-item bb-solo-picker-thread';
        tBtn.dataset.pickerKey = `thread:${thread.id}`;
        tBtn.setAttribute('aria-pressed', tState === 'all' ? 'true' : 'false');
        tBtn.disabled = busy;
        tBtn.innerHTML = `<span class="bb-solo-picker-dot">${targetIcons[tState]}</span>`;
        const tName = doc.createElement('span');
        tName.className = 'bb-solo-picker-name';
        tName.textContent = thread.title;
        tBtn.append(tName);
        tBtn.addEventListener('click', () => {
          picked.has(thread.id) ? picked.delete(thread.id) : picked.add(thread.id);
          refresh();
        });
        list.append(tBtn);
      }
    }

    return list;
  }

  function renderBanner(sidebar: HTMLElement) {
    const topRow = sidebar.querySelector<HTMLElement>(topRowSelector);
    if (!topRow || (!picking && !state?.active)) {
      lastBannerKey = '';
      banner.remove();
      return;
    }

    const total = Math.max(threadIndex.totalThreads, collectVisibleThreads(sidebar, threadIndex).length);
    const count = picking ? picked.size : liveSoloThreads().length;
    const showInlinePicker = picking && Boolean(state?.active) && (state?.availableGroups.length ?? 0) > 0;
    const pickedSig = showInlinePicker ? [...picked].sort().join(',') : '';
    const groupsSig = showInlinePicker ? (state?.availableGroups.map(g => g.key).join(',') ?? '') : '';
    const nextKey = `${state?.treeOwner}|${picking}|${Boolean(state?.active)}|${count}|${total}|${busy}|${pickedSig}|${groupsSig}`;

    if (nextKey !== lastBannerKey) {
      const focusedKey =
        doc.activeElement instanceof win.HTMLElement && banner.contains(doc.activeElement)
          ? doc.activeElement.dataset.pickerKey
          : undefined;

      lastBannerKey = nextKey;
      banner.innerHTML = '';
      banner.append(buildBannerHead(count, total));
      if (showInlinePicker) {
        const picker = buildInlinePicker();
        if (picker) {
          banner.append(picker);
          if (focusedKey) {
            const restored = [...picker.querySelectorAll<HTMLButtonElement>('[data-picker-key]')].find(
              el => el.dataset.pickerKey === focusedKey,
            );
            restored?.focus();
          }
        }
      }
    }

    if (banner.previousElementSibling !== topRow) topRow.after(banner);
  }

  function renderGroupCounts(sidebar: HTMLElement) {
    if (!picking && !state?.active) {
      pruneMap(groupCounts);
      return;
    }

    const activeSet = picking ? picked : new Set(liveSoloThreads());
    const liveHosts = new Set<HTMLElement>();

    for (const group of collectVisibleGroups(sidebar)) {
      const ids = getGroupThreadIds(group.key, sidebar);
      if (ids.length === 0) continue;
      liveHosts.add(group.dotHost);

      const selected = ids.filter(id => activeSet.has(id)).length;
      let badge = groupCounts.get(group.dotHost);
      if (!badge || !group.dotHost.contains(badge)) {
        badge = doc.createElement('span');
        badge.dataset.sidebarSoloCount = '';
        if (group.labelContainer && group.labelContainer.parentElement === group.dotHost) {
          group.labelContainer.after(badge);
        } else {
          group.dotHost.append(badge);
        }
        groupCounts.set(group.dotHost, badge);
      }

      const nextText = `${selected}/${ids.length}`;
      if (badge.textContent !== nextText) badge.textContent = nextText;
      badge.dataset.hasSelected = selected > 0 ? 'true' : 'false';
    }

    pruneMap(groupCounts, liveHosts);
  }

  function syncDot(
    map: Map<HTMLElement, HTMLButtonElement>,
    host: HTMLElement,
    kind: 'group' | 'thread',
    ariaLabel: string,
    pState: PickState,
    onClick: () => void,
  ): HTMLButtonElement {
    let dot = map.get(host);
    if (!dot || !host.contains(dot)) {
      dot = doc.createElement('button');
      dot.type = 'button';
      dot.dataset.sidebarSoloDot = kind;
      dot.setAttribute('aria-label', ariaLabel);
      for (const type of ['pointerdown', 'mousedown', 'dblclick']) {
        dot.addEventListener(type, event => {
          event.preventDefault();
          event.stopPropagation();
        });
      }
      dot.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
      });
      dot.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        onClick();
      });
      host.prepend(dot);
      map.set(host, dot);
    }
    dot.dataset.pickState = pState;
    dot.setAttribute('aria-pressed', pState === 'all' ? 'true' : 'false');
    if (dot.innerHTML !== targetIcons[pState]) dot.innerHTML = targetIcons[pState];
    return dot;
  }

  function renderPickDots(sidebar: HTMLElement) {
    if (!picking || state?.active) {
      clearPickDecorations();
      return;
    }

    const liveGroupHosts = new Set<HTMLElement>();
    const liveRoots = new Set<HTMLElement>();

    for (const group of collectVisibleGroups(sidebar)) {
      const ids = getGroupThreadIds(group.key, sidebar);
      liveGroupHosts.add(group.dotHost);
      liveRoots.add(group.root);

      const selected = ids.filter(id => picked.has(id)).length;
      const gState = pickState(selected, ids.length);
      const nextState = selected > 0 ? 'picked' : 'dimmed';
      if (group.root.dataset.sidebarSoloState !== nextState) group.root.dataset.sidebarSoloState = nextState;
      markedRoots.add(group.root);

      const dot = syncDot(
        groupDots,
        group.dotHost,
        'group',
        `Выбрать все треды «${group.name}» для Solo`,
        gState,
        () => {
          const key = dot.dataset.soloGroupKey;
          if (key) toggleGroupSelection(key, sidebar);
        },
      );
      dot.dataset.soloGroupKey = group.key;
    }

    const liveThreadHosts = new Set<HTMLElement>();
    const liveThreadRows = new Set<HTMLElement>();

    for (const item of collectVisibleThreads(sidebar, threadIndex)) {
      liveThreadHosts.add(item.dotHost);
      liveThreadRows.add(item.row);

      const tState: PickState = picked.has(item.id) ? 'all' : 'none';
      const nextState = tState === 'all' ? 'picked' : 'dimmed';
      if (item.row.dataset.sidebarSoloThreadState !== nextState) item.row.dataset.sidebarSoloThreadState = nextState;
      markedThreadRows.add(item.row);

      const dot = syncDot(threadDots, item.dotHost, 'thread', 'Выбрать тред для Solo', tState, () => {
        const id = dot.dataset.soloThreadId;
        if (!id) return;
        picked.has(id) ? picked.delete(id) : picked.add(id);
        refresh();
      });
      dot.dataset.soloThreadId = item.id;
    }

    pruneMap(groupDots, liveGroupHosts);
    pruneMap(threadDots, liveThreadHosts);
    pruneAttrSet(markedRoots, 'data-sidebar-solo-state', liveRoots);
    pruneAttrSet(markedThreadRows, 'data-sidebar-solo-thread-state', liveThreadRows);
  }

  function renderActiveFilter(sidebar: HTMLElement) {
    const soloIds = liveSoloThreads();
    const filterBySolo = Boolean(state?.active) && !picking && soloIds.length > 0;
    const filterByCompleted = Boolean(state?.hideCompleted) && !picking && completedThreadIds.size > 0;

    if (!filterBySolo && !filterByCompleted) {
      pruneAttrSet(hiddenTargets, 'data-sidebar-solo-hidden');
      return;
    }

    const visibleSolo = filterBySolo ? expandVisibleSoloThreads(soloIds, threadIndex) : null;
    const shouldHideThread = (id: string) =>
      threadIndex.groupOfThread.has(id) &&
      ((visibleSolo !== null && !visibleSolo.has(id)) || (filterByCompleted && completedThreadIds.has(id)));

    const liveHidden = new Set<HTMLElement>();
    const markHidden = (target: HTMLElement) => {
      if (target.dataset.sidebarSoloHidden !== 'true') target.dataset.sidebarSoloHidden = 'true';
      liveHidden.add(target);
      hiddenTargets.add(target);
    };

    // Hide entire windowed wrappers (mounted or unmounted placeholders) when every thread inside them is hidden.
    for (const item of sidebar.querySelectorAll<HTMLElement>(windowedItemSelector)) {
      if (item.closest(pinnedSelector) || item.parentElement?.closest('[data-sidebar-solo-hidden="true"]')) continue;
      const ids = getWindowedItemRawThreadIds(item);
      if (ids.length > 0 && ids.every(shouldHideThread)) {
        markHidden(item);
      }
    }

    // Fallback for standalone thread rows not wrapped in their own hidden windowed item (e.g. mixed env groups or tests).
    for (const item of collectVisibleThreads(sidebar, threadIndex)) {
      if (!shouldHideThread(item.id)) continue;
      if (item.row.closest('[data-sidebar-solo-hidden="true"]')) continue;
      markHidden(item.row);
    }

    pruneAttrSet(hiddenTargets, 'data-sidebar-solo-hidden', liveHidden);
  }

  function clearDimDecorations(sidebar?: HTMLElement | null) {
    pruneAttrSet(dimmedRows, 'data-sidebar-solo-dim');
    pruneAttrSet(dimmedGroups, 'data-sidebar-solo-dim-group');
    sidebar?.style.removeProperty('--bb-solo-active-color');
  }

  function renderDimInactive(sidebar: HTMLElement) {
    if (!state?.dimInactive || picking) {
      clearDimDecorations(sidebar);
      return;
    }

    const color = state.activeThreadColor;
    if (color) {
      if (sidebar.style.getPropertyValue('--bb-solo-active-color') !== color) {
        sidebar.style.setProperty('--bb-solo-active-color', color);
      }
    } else {
      sidebar.style.removeProperty('--bb-solo-active-color');
    }

    const liveRows = new Set<HTMLElement>();
    const activeGroupRoots = new Set<HTMLElement>();

    for (const anchor of sidebar.querySelectorAll<HTMLElement>(threadAnchorSelector)) {
      const id = anchor.dataset.sidebarThreadId;
      if (!id) continue;
      const row = anchor.closest<HTMLElement>(rowSelector);
      if (!row || row.closest('[data-sidebar-solo-hidden="true"]')) continue;

      const isActive = activeThreadIds.has(id);
      const isCurrent = currentThreadId !== null && id === currentThreadId;

      if (isActive || isCurrent) {
        const groupRoot = row.closest<HTMLElement>(groupRootSelector);
        if (groupRoot) activeGroupRoots.add(groupRoot);
      }

      const dimValue = isActive ? (color ? 'active-colored' : 'active') : isCurrent ? null : 'inactive';
      if (dimValue) {
        if (row.dataset.sidebarSoloDim !== dimValue) row.dataset.sidebarSoloDim = dimValue;
        liveRows.add(row);
        dimmedRows.add(row);
      }
    }

    const liveGroups = new Set<HTMLElement>();
    const soloSet = state.active ? new Set(liveSoloThreads()) : null;
    const hideCompletedOn = Boolean(state.hideCompleted);
    for (const group of collectVisibleGroups(sidebar)) {
      const hasIndexedActive = (threadIndex.byGroup.get(group.key) ?? []).some(
        t =>
          activeThreadIds.has(t.id) &&
          (!soloSet || soloSet.has(t.id)) &&
          (!hideCompletedOn || !completedThreadIds.has(t.id)),
      );
      if (activeGroupRoots.has(group.root) || hasIndexedActive) continue;
      if (group.dotHost.dataset.sidebarSoloDimGroup !== 'inactive') {
        group.dotHost.dataset.sidebarSoloDimGroup = 'inactive';
      }
      liveGroups.add(group.dotHost);
      dimmedGroups.add(group.dotHost);
    }

    pruneAttrSet(dimmedRows, 'data-sidebar-solo-dim', liveRows);
    pruneAttrSet(dimmedGroups, 'data-sidebar-solo-dim-group', liveGroups);
  }

  function renderContextMenu(sidebar: HTMLElement) {
    for (const item of menuItems) if (!item.isConnected) menuItems.delete(item);
    if (state?.treeOwner || !activeMenu?.trigger.isConnected) return;

    const menuId = activeMenu.trigger.getAttribute('aria-controls');
    const menu = menuId ? doc.getElementById(menuId) : null;
    if (!menu || menu.getAttribute('role') !== 'menu' || menu.dataset.state !== 'open') return;
    if (menu.querySelector('[data-sidebar-solo-menu]')) return;

    const currentSolo = liveSoloThreads();
    const target = activeMenu;
    let label = 'Solo';
    let onClickAction: () => void;

    if (target.kind === 'group') {
      const ids = getGroupThreadIds(target.key, sidebar);
      if (ids.length === 0) return;
      const allInSolo = currentSolo.length > 0 && ids.every(id => currentSolo.includes(id));
      const remaining = currentSolo.filter(id => !ids.includes(id));
      label = allInSolo && remaining.length === 0
        ? 'Stop Soloing'
        : allInSolo
          ? 'Убрать секцию из Solo'
          : state?.active
            ? 'Solo только эту секцию'
            : 'Solo';
      onClickAction = () => {
        if (allInSolo && remaining.length === 0) dispatchAction({ type: 'stopSolo' });
        else if (allInSolo) submitSoloThreads(remaining);
        else submitSoloThreads(ids);
      };
    } else {
      if (!threadIndex.groupOfThread.has(target.threadId)) return;
      const inSolo = currentSolo.includes(target.threadId);
      const remaining = currentSolo.filter(id => id !== target.threadId);
      label = inSolo && remaining.length === 0
        ? 'Stop Soloing'
        : inSolo
          ? 'Убрать тред из Solo'
          : state?.active
            ? 'Solo только этот тред'
            : 'Solo';
      onClickAction = () => {
        if (inSolo && remaining.length === 0) dispatchAction({ type: 'stopSolo' });
        else if (inSolo) submitSoloThreads(remaining);
        else submitSoloThreads([target.threadId]);
      };
    }

    const item = doc.createElement('button');
    item.type = 'button';
    item.role = 'menuitem';
    item.tabIndex = 0;
    item.dataset.sidebarSoloMenu = '';
    item.className = menu.querySelector<HTMLElement>('[role="menuitem"]')?.className ?? '';

    const icon = doc.createElement('span');
    icon.className = 'bb-solo-menu-icon';
    icon.innerHTML = targetIcons.all;

    const text = doc.createElement('span');
    text.textContent = label;

    item.append(icon, text);
    item.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      menu.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      win.requestAnimationFrame(() => {
        if (!disposed) onClickAction();
      });
    });

    const sectionStyleItem = menu.querySelector('[data-section-style-menu]');
    sectionStyleItem ? sectionStyleItem.after(item) : menu.prepend(item);
    menuItems.add(item);
  }

  function refresh() {
    queued = false;
    if (disposed) return;

    const sidebar = doc.querySelector<HTMLElement>(sidebarSelector);
    const header = sidebar?.querySelector<HTMLElement>(headerSlotSelector);
    if (!sidebar || !header || !sidebar.querySelector(threadListSelector)) {
      triggerBtn.remove();
      dimBtn.remove();
      hideCompletedBtn.remove();
      lastBannerKey = '';
      banner.remove();
      clearPickDecorations();
      pruneMap(groupCounts);
      pruneAttrSet(hiddenTargets, 'data-sidebar-solo-hidden');
      clearDimDecorations(sidebar);
      return;
    }

    const active = picking || Boolean(state?.active);
    triggerBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    triggerBtn.dataset.soloActive = active ? 'true' : 'false';
    triggerBtn.disabled = busy || !!state?.treeOwner;

    const collapseGroup = header.querySelector<HTMLElement>('[data-section-style-collapse]');
    if (collapseGroup) {
      if (triggerBtn.previousElementSibling !== collapseGroup) collapseGroup.after(triggerBtn);
    } else if (triggerBtn.parentElement !== header) {
      header.append(triggerBtn);
    }

    const dimOn = Boolean(state?.dimInactive);
    dimBtn.setAttribute('aria-pressed', dimOn ? 'true' : 'false');
    dimBtn.dataset.dimActive = dimOn ? 'true' : 'false';
    dimBtn.disabled = busy;
    if (state?.activeThreadColor) dimBtn.style.setProperty('--bb-solo-dim-accent', state.activeThreadColor);
    else dimBtn.style.removeProperty('--bb-solo-dim-accent');
    if (dimBtn.previousElementSibling !== triggerBtn) triggerBtn.after(dimBtn);

    const hideCompletedOn = Boolean(state?.hideCompleted);
    hideCompletedBtn.setAttribute('aria-pressed', hideCompletedOn ? 'true' : 'false');
    hideCompletedBtn.dataset.hideCompletedActive = hideCompletedOn ? 'true' : 'false';
    hideCompletedBtn.disabled = busy;
    if (hideCompletedBtn.previousElementSibling !== dimBtn) dimBtn.after(hideCompletedBtn);

    renderBanner(sidebar);
    renderGroupCounts(sidebar);
    renderPickDots(sidebar);
    renderActiveFilter(sidebar);
    renderDimInactive(sidebar);
    renderContextMenu(sidebar);
  }

  function schedule() {
    if (!queued && !disposed) {
      queued = true;
      win.queueMicrotask(refresh);
    }
  }

  function trackMenuTrigger(event: Event) {
    const node = event.target;
    if (!(node instanceof win.Element) || node.closest('[role="menu"]')) return;
    activeMenu = null;

    const trigger = node.closest<HTMLElement>('button[aria-haspopup="menu"]');
    const row = trigger?.closest<HTMLElement>(rowSelector);
    if (!trigger || !row || row.closest(pinnedSelector)) return;

    if (isThreadRow(row)) {
      const threadId = row.querySelector<HTMLElement>(threadAnchorSelector)?.dataset.sidebarThreadId;
      if (threadId) activeMenu = { kind: 'thread', threadId, trigger };
      return;
    }

    const root = row.closest<HTMLElement>(groupRootSelector);
    const found = root ? findGroupHeading(root) : null;
    if (found && found.row === row) activeMenu = { kind: 'group', key: found.key, name: found.name, trigger };
  }

  function onKeyDown(event: KeyboardEvent) {
    const menu = (event.target as Element | null)?.closest?.('[role="menu"]');
    const own = menu?.querySelector<HTMLElement>('[data-sidebar-solo-menu]');

    if (menu && own) {
      if (event.target === own && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        own.click();
        return;
      }
      if (menu.querySelector('[data-section-style-menu]')) return;

      const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter(
        el => el.closest('[role="menu"]') === menu && el.getAttribute('aria-disabled') !== 'true',
      );
      const index = items.indexOf(doc.activeElement as HTMLElement);
      const focus = event.key === 'End'
        ? items.at(-1)
        : event.key === 'Home'
          ? items[0]
          : event.key === 'ArrowDown'
            ? items[(index + 1) % items.length]
            : event.key === 'ArrowUp'
              ? items[(index - 1 + items.length) % items.length]
              : undefined;
      if (focus) {
        event.preventDefault();
        event.stopImmediatePropagation();
        focus.focus();
      }
      return;
    }

    if (picking && !busy && event.key === 'Escape') {
      const target = event.target instanceof win.Element ? event.target : null;
      const inEditable = Boolean(target?.closest('input, textarea, select, [contenteditable="true"]'));
      const sidebar = doc.querySelector<HTMLElement>(sidebarSelector);
      const inSidebarOrBody = !target || target === doc.body || Boolean(sidebar?.contains(target));
      if (!inEditable && inSidebarOrBody) {
        event.preventDefault();
        cancelPicking();
        return;
      }
    }

    if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) trackMenuTrigger(event);
  }

  function isOwnNode(node: Node): boolean {
    if (node === banner || node === triggerBtn || node === dimBtn || node === hideCompletedBtn || banner.contains(node)) return true;
    return node instanceof win.Element && (
      node.matches('[data-sidebar-solo-dot]') ||
      node.matches('[data-sidebar-solo-count]') ||
      node.matches('[data-sidebar-solo-menu]')
    );
  }

  doc.addEventListener('keydown', onKeyDown, true);
  for (const name of ['pointerdown', 'click', 'contextmenu']) doc.addEventListener(name, trackMenuTrigger, true);

  const observer = new win.MutationObserver(records => {
    const sidebar = doc.querySelector<HTMLElement>(sidebarSelector);
    const menuId = activeMenu?.trigger.getAttribute('aria-controls');
    const menu = menuId ? doc.getElementById(menuId) : null;

    const relevant = records.some(record => {
      if (isOwnNode(record.target)) return false;
      const changed = [...record.addedNodes, ...record.removedNodes];
      if (record.type === 'childList' && changed.length > 0 && changed.every(isOwnNode)) return false;
      const target = record.target instanceof win.Element ? record.target : record.target.parentElement;
      if ((sidebar && target && sidebar.contains(target)) || (menu && target && menu.contains(target))) return true;
      return changed.some(node => {
        if (!(node instanceof win.Element)) return false;
        return (
          node.matches(sidebarSelector) ||
          !!node.querySelector(sidebarSelector) ||
          node.matches(groupRootSelector) ||
          !!node.querySelector(groupRootSelector) ||
          (menu !== null && node.contains(menu)) ||
          node.matches('[role="menu"]')
        );
      });
    });

    if (relevant) schedule();
  });

  observer.observe(doc.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      'aria-controls',
      'data-state',
      'data-sidebar-section-id',
      'data-sidebar-project-id',
      'data-sidebar-visibility-group',
      'data-sidebar-thread-id',
      'data-sidebar-selection-thread-ids',
    ],
  });

  refresh();

  return {
    update(
      next: SoloStateView | null,
      index: SidebarThreadIndex = emptyIndex,
      isBusy = false,
      activeIds: ReadonlySet<string> = new Set(),
      openThreadId: string | null = null,
      completedIds: ReadonlySet<string> = new Set(),
    ) {
      state = next;
      if (state?.treeOwner) {
        picking = false;
        picked.clear();
        for (const item of menuItems) item.remove();
        menuItems.clear();
      }
      threadIndex = index;
      activeThreadIds = activeIds;
      currentThreadId = openThreadId;
      completedThreadIds = completedIds;
      busy = isBusy;
      refresh();
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      doc.removeEventListener('keydown', onKeyDown, true);
      for (const name of ['pointerdown', 'click', 'contextmenu']) doc.removeEventListener(name, trackMenuTrigger, true);
      triggerBtn.remove();
      dimBtn.remove();
      hideCompletedBtn.remove();
      banner.remove();
      clearPickDecorations();
      pruneMap(groupCounts);
      pruneAttrSet(hiddenTargets, 'data-sidebar-solo-hidden');
      clearDimDecorations(doc.querySelector<HTMLElement>(sidebarSelector));
      for (const item of menuItems) item.remove();
      menuItems.clear();
    },
  };
}
