import { groupKeySchema, type SoloStateView } from './solo-state';

export const soloActionEvent = 'sidebar-solo:action';

export type SoloActionDetail =
  | { type: 'setSolo'; groups: string[] }
  | { type: 'stopSolo' };

const sidebarSelector = '[data-testid="app-sidebar-body"]';
const topRowSelector = '[data-testid="app-sidebar-top-reserve-row"]';
const headerSlotSelector = `${topRowSelector} [data-testid="sidebar-header-slot"]`;
const threadListSelector = '[data-sidebar-visibility-group], [data-sidebar-sticky-group]';
const groupRootSelector = '[data-sidebar-section-id], [data-sidebar-project-id], [data-sidebar-visibility-group]';
const rowSelector = '[data-sidebar-rename-row]';

export const targetIconSvg =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="9"></circle>' +
  '<circle cx="12" cy="12" r="3" fill="currentColor"></circle></svg>';

interface GroupHeading {
  key: string;
  name: string;
  root: HTMLElement;
  row: HTMLElement;
}

function resolveGroupKey(root: HTMLElement): string | null {
  const candidate = root.dataset.sidebarSectionId
    ? `section:${root.dataset.sidebarSectionId}`
    : root.dataset.sidebarProjectId
      ? `project:${root.dataset.sidebarProjectId}`
      : root.dataset.sidebarVisibilityGroup;
  return candidate && groupKeySchema.safeParse(candidate).success ? candidate : null;
}

function isThreadRow(row: HTMLElement): boolean {
  const link = row.querySelector<HTMLElement>('[data-sidebar-thread-id]');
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

  const title = row.querySelector<HTMLElement>('span.truncate');
  if (root.querySelector('[data-sidebar-rename-editor]')?.contains(title ?? row)) return null;

  return { key, name: title?.textContent?.trim() || key, root, row };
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
  let picking = false;
  let picked = new Set<string>();
  let busy = false;
  let disposed = false;
  let queued = false;
  let lastBannerKey = '';
  let activeMenu: { key: string; name: string; trigger: HTMLElement } | null = null;

  const dots = new Map<HTMLElement, HTMLButtonElement>();
  const markedRoots = new Set<HTMLElement>();
  const menuItems = new Set<HTMLElement>();

  const triggerBtn = doc.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.dataset.sidebarSoloTrigger = '';
  triggerBtn.title = 'Solo-режим (выбрать секции)';
  triggerBtn.setAttribute('aria-label', 'Solo-режим');
  triggerBtn.innerHTML = targetIconSvg;
  triggerBtn.addEventListener('click', () => {
    if (!busy) picking ? cancelPicking() : enterPicking();
  });

  const banner = doc.createElement('div');
  banner.dataset.sidebarSoloBanner = '';
  banner.setAttribute('role', 'region');
  banner.setAttribute('aria-label', 'Solo-режим сайдбара');

  function dispatchAction(detail: SoloActionDetail) {
    if (!disposed) win.dispatchEvent(new win.CustomEvent<SoloActionDetail>(soloActionEvent, { detail }));
  }

  function enterPicking() {
    picking = true;
    picked = new Set(state?.active ? state.soloGroups : []);
    refresh();
  }

  function cancelPicking() {
    picking = false;
    picked.clear();
    refresh();
  }

  function applyPicking() {
    const groups = [...picked];
    if (groups.length === 0) return;
    picking = false;
    picked.clear();
    dispatchAction({ type: 'setSolo', groups });
    refresh();
  }

  function clearPickDecorations() {
    for (const [row, dot] of dots) {
      dot.remove();
      dots.delete(row);
    }
    for (const root of markedRoots) {
      root.removeAttribute('data-sidebar-solo-state');
      markedRoots.delete(root);
    }
  }

  function renderBanner(sidebar: HTMLElement) {
    const topRow = sidebar.querySelector<HTMLElement>(topRowSelector);
    if (!topRow || (!picking && !state?.active)) {
      lastBannerKey = '';
      banner.remove();
      return;
    }

    const count = picking ? picked.size : (state?.soloGroups.length ?? 0);
    const total = Math.max(state?.availableGroups.length ?? 0, collectVisibleGroups(sidebar).length, count);
    const showInlinePicker = picking && Boolean(state?.active) && (state?.availableGroups.length ?? 0) > 0;
    const pickedSig = showInlinePicker ? [...picked].sort().join(',') : '';
    const groupsSig = showInlinePicker ? (state?.availableGroups.map(g => g.key).join(',') ?? '') : '';
    const nextKey = `${picking}|${Boolean(state?.active)}|${count}|${total}|${busy}|${pickedSig}|${groupsSig}`;

    if (nextKey !== lastBannerKey) {
      const focusedPickerKey =
        doc.activeElement instanceof win.HTMLElement && banner.contains(doc.activeElement)
          ? doc.activeElement.dataset.pickerKey
          : undefined;

      lastBannerKey = nextKey;
      banner.innerHTML = '';

      const head = doc.createElement('div');
      head.className = 'bb-solo-banner-head';

      const left = doc.createElement('div');
      left.className = 'bb-solo-banner-left';

      const icon = doc.createElement('span');
      icon.className = 'bb-solo-banner-icon';
      icon.innerHTML = targetIconSvg;

      const label = doc.createElement('span');
      label.className = 'bb-solo-banner-label';
      label.textContent = picking ? 'Выбор Solo' : 'Soloing';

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
        actions.append(
          createButton(doc, 'Настроить', 'bb-solo-btn', busy, enterPicking),
          createButton(doc, 'Stop Soloing', 'bb-solo-btn', busy, () => dispatchAction({ type: 'stopSolo' })),
        );
      }
      head.append(left, actions);
      banner.append(head);

      if (showInlinePicker && state) {
        const list = doc.createElement('div');
        list.className = 'bb-solo-picker-list';
        for (const group of state.availableGroups) {
          const isPicked = picked.has(group.key);
          const rowBtn = doc.createElement('button');
          rowBtn.type = 'button';
          rowBtn.className = 'bb-solo-picker-item';
          rowBtn.dataset.pickerKey = group.key;
          rowBtn.setAttribute('aria-pressed', isPicked ? 'true' : 'false');
          rowBtn.disabled = busy;
          rowBtn.innerHTML = `<span class="bb-solo-picker-dot">${targetIconSvg}</span>`;
          const nameSpan = doc.createElement('span');
          nameSpan.className = 'bb-solo-picker-name';
          nameSpan.textContent = group.name;
          rowBtn.append(nameSpan);
          rowBtn.addEventListener('click', () => {
            picked.has(group.key) ? picked.delete(group.key) : picked.add(group.key);
            refresh();
          });
          list.append(rowBtn);
        }
        banner.append(list);

        if (focusedPickerKey) {
          const restored = [...list.querySelectorAll<HTMLButtonElement>('[data-picker-key]')].find(
            el => el.dataset.pickerKey === focusedPickerKey,
          );
          restored?.focus();
        }
      }
    }

    if (banner.previousElementSibling !== topRow) topRow.after(banner);
  }

  function renderPickDots(sidebar: HTMLElement) {
    if (!picking || state?.active) {
      clearPickDecorations();
      return;
    }

    const liveRows = new Set<HTMLElement>();
    const liveRoots = new Set<HTMLElement>();

    for (const group of collectVisibleGroups(sidebar)) {
      liveRows.add(group.row);
      liveRoots.add(group.root);

      const isPicked = picked.has(group.key);
      const nextState = isPicked ? 'picked' : 'dimmed';
      if (group.root.dataset.sidebarSoloState !== nextState) group.root.dataset.sidebarSoloState = nextState;
      markedRoots.add(group.root);

      let dot = dots.get(group.row);
      if (!dot || !group.row.contains(dot)) {
        dot = doc.createElement('button');
        dot.type = 'button';
        dot.dataset.sidebarSoloDot = '';
        dot.setAttribute('aria-label', `Выбрать «${group.name}» для Solo`);
        dot.innerHTML = targetIconSvg;
        dot.addEventListener('click', event => {
          event.preventDefault();
          event.stopPropagation();
          const key = dot!.dataset.soloGroupKey;
          if (!key) return;
          picked.has(key) ? picked.delete(key) : picked.add(key);
          refresh();
        });
        group.row.prepend(dot);
        dots.set(group.row, dot);
      }

      dot.dataset.soloGroupKey = group.key;
      dot.setAttribute('aria-pressed', isPicked ? 'true' : 'false');
    }

    for (const [row, dot] of dots) {
      if (!liveRows.has(row)) {
        dot.remove();
        dots.delete(row);
      }
    }
    for (const root of markedRoots) {
      if (!liveRoots.has(root)) {
        root.removeAttribute('data-sidebar-solo-state');
        markedRoots.delete(root);
      }
    }
  }

  function renderContextMenu() {
    for (const item of menuItems) {
      if (!item.isConnected) menuItems.delete(item);
    }
    if (!activeMenu?.trigger.isConnected) return;

    const menuId = activeMenu.trigger.getAttribute('aria-controls');
    const menu = menuId ? doc.getElementById(menuId) : null;
    if (!menu || menu.getAttribute('role') !== 'menu' || menu.dataset.state !== 'open') return;
    if (menu.querySelector('[data-sidebar-solo-menu]')) return;

    const targetKey = activeMenu.key;
    const soloList = state?.active ? state.soloGroups : [];
    const inSolo = soloList.includes(targetKey);

    const item = doc.createElement('button');
    item.type = 'button';
    item.role = 'menuitem';
    item.tabIndex = 0;
    item.dataset.sidebarSoloMenu = '';
    item.className = menu.querySelector<HTMLElement>('[role="menuitem"]')?.className ?? '';

    const icon = doc.createElement('span');
    icon.className = 'bb-solo-menu-icon';
    icon.innerHTML = targetIconSvg;

    const text = doc.createElement('span');
    text.textContent = inSolo && soloList.length === 1
      ? 'Stop Soloing'
      : inSolo
        ? 'Убрать из Solo'
        : state?.active
          ? 'Solo только эту'
          : 'Solo';

    item.append(icon, text);
    item.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      menu.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
      win.requestAnimationFrame(() => {
        if (disposed) return;
        if (inSolo && soloList.length === 1) dispatchAction({ type: 'stopSolo' });
        else if (inSolo) dispatchAction({ type: 'setSolo', groups: soloList.filter(k => k !== targetKey) });
        else dispatchAction({ type: 'setSolo', groups: [targetKey] });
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
      lastBannerKey = '';
      banner.remove();
      clearPickDecorations();
      return;
    }

    const active = picking || Boolean(state?.active);
    triggerBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
    triggerBtn.dataset.soloActive = active ? 'true' : 'false';
    triggerBtn.disabled = busy;
    if (triggerBtn.parentElement !== header) header.append(triggerBtn);

    renderBanner(sidebar);
    renderPickDots(sidebar);
    renderContextMenu();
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

    const root = node.closest<HTMLElement>(groupRootSelector);
    if (!root || node.closest('[data-sidebar-thread-id]')) return;

    const found = findGroupHeading(root);
    if (!found || !found.row.contains(node)) return;
    if (node !== found.row && node.closest(rowSelector) !== found.row) return;

    const trigger = node.closest<HTMLElement>('button[aria-haspopup="menu"]');
    if (trigger) activeMenu = { key: found.key, name: found.name, trigger };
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
    if (node === banner || node === triggerBtn || banner.contains(node)) return true;
    return node instanceof win.Element && (node.matches('[data-sidebar-solo-dot]') || node.matches('[data-sidebar-solo-menu]'));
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
    ],
  });

  refresh();

  return {
    update(next: SoloStateView | null, isBusy = false) {
      state = next;
      busy = isBusy;
      refresh();
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      doc.removeEventListener('keydown', onKeyDown, true);
      for (const name of ['pointerdown', 'click', 'contextmenu']) doc.removeEventListener(name, trackMenuTrigger, true);
      triggerBtn.remove();
      banner.remove();
      clearPickDecorations();
      for (const item of menuItems) item.remove();
      menuItems.clear();
    },
  };
}
