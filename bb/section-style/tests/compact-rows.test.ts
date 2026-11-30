import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { threadRowWorkspace, workspaceRowDetails } from '../../shared-ui/thread-row';
import { mountCompactRows } from '../lib/compact-rows';

test('groups all fitting links below the title and puts the overflow and colored workspace in one menu', async () => {
 const dom = new JSDOM(`<style>
   .section-style-compact-links { column-gap:7px; margin-inline-start:7px; }
   .section-style-compact-group { column-gap:3px; }
  </style><div data-testid="app-sidebar-body"><div data-sidebar-rename-row>
   <span id="content"><a data-sidebar-thread-id="t" href="/thread/t"></a>
    <span><span class="bb-thread-title" title="Реализация консьюмера AuthEvent">AuthEvent</span>
     <span data-bb-thread-row-links="jira" data-bb-thread-row-color="#4488ff">
      <a href="https://jira.example/AFT-1346">AFT-1346</a><a href="https://jira.example/AFT-863">AFT-863</a>
     </span>
    </span>
    <span data-bb-thread-row-links="mr">
     <a href="https://git.example/mr/629">!629</a><a href="https://git.example/mr/628">!628</a>
    </span>
    <span><span data-thread-row-metadata><span>✓</span><span data-bb-plugin="workspace-labels"><span id="workspace"></span></span></span></span>
   </span>
 </div></div>`, { pretendToBeVisual: true });
 const doc = dom.window.document;
 const source = doc.getElementById('workspace')!;
 source.setAttribute(threadRowWorkspace, workspaceRowDetails([
  { kind: 'worktree', text: 'fraudcore/AFT-1346', title: '/local/fraudcore/AFT-1346', color: '#d9bb72' },
  { kind: 'branch', text: 'feature/auth', color: '#6bd598' },
 ])[threadRowWorkspace]);
 const anchor = doc.querySelector<HTMLAnchorElement>('a[data-sidebar-thread-id]')!;
 const content = doc.getElementById('content')!;
 let contentWidth = 330;
 Object.defineProperty(content, 'clientWidth', { get: () => contentWidth });
 const metadata = doc.querySelector<HTMLElement>('[data-thread-row-metadata]')!;
 const rect = (width: number) => new dom.window.DOMRect(0, 0, width, 14);
 metadata.getBoundingClientRect = () => rect(20);
 const originalRect = dom.window.HTMLElement.prototype.getBoundingClientRect;
 dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  if (this.closest('.section-style-compact-measure')) return rect(this.tagName === 'A' ? 50 : 18);
  return originalRect.call(this);
 };
 const dispose = mountCompactRows(doc, { firstKind: 'mr' });
 const inline = () => [...doc.querySelectorAll('.section-style-compact-links > .section-style-compact-group > a')].map(a => a.textContent);
 const extra = () => [...doc.querySelectorAll('.section-style-compact-popup a')].map(a => a.textContent);
 const more = () => doc.querySelector('.section-style-compact-more')?.textContent;

 try {
  assert.deepEqual(inline(), ['!629', '!628', 'AFT-1346', 'AFT-863']);
  assert.deepEqual(extra(), []);
  assert.equal(more(), '···');
  assert.ok(content.hasAttribute('data-section-style-compact-stacked'));
  assert.ok(metadata.nextElementSibling?.classList.contains('section-style-compact-links'));
  assert.deepEqual([...doc.querySelectorAll('.section-style-compact-links > .section-style-compact-group')].map(group => group.getAttribute('aria-label')),
   ['GitLab MR', 'Jira']);
  assert.equal(anchor.title, 'Реализация консьюмера AuthEvent');
  assert.equal(doc.querySelector('.section-style-compact-popup-title')?.textContent, anchor.title);
  const button = doc.querySelector<HTMLButtonElement>('.section-style-compact-more')!;
  button.getBoundingClientRect = () => new dom.window.DOMRect(173, 710, 24, 20);
  button.click();
  const popup = doc.querySelector<HTMLElement>('.section-style-compact-popup')!;
  assert.equal(popup.style.maxWidth, '320px');
  assert.equal(popup.style.left, '173px');
  assert.equal(popup.style.bottom, `${dom.window.innerHeight - 706}px`);
  const worktree = popup.querySelector<HTMLElement>('[data-kind="worktree"] > span')!;
  const branch = popup.querySelector<HTMLElement>('[data-kind="branch"] > span')!;
  assert.equal(worktree.textContent, 'fraudcore/AFT-1346');
  assert.equal(worktree.title, '/local/fraudcore/AFT-1346');
  assert.ok(source.parentElement?.hasAttribute('data-section-style-compact-transferred'));
  assert.equal(worktree.style.color, 'rgb(217, 187, 114)');
  assert.equal(branch.textContent, 'feature/auth');
  assert.equal(branch.style.color, 'rgb(107, 213, 152)');
  const activeBadge = doc.querySelector<HTMLAnchorElement>('.section-style-compact-links .section-style-compact-group a[href$="AFT-863"]')!;
  activeBadge.focus();
  assert.equal(doc.activeElement, activeBadge);
  contentWidth = 175;
  source.setAttribute(threadRowWorkspace, source.getAttribute(threadRowWorkspace)! + ' ');
  await new Promise(resolve => dom.window.setTimeout(resolve, 35));
  assert.deepEqual(inline(), ['!629', '!628']);
  assert.deepEqual(extra(), ['AFT-1346', 'AFT-863']);
  assert.equal(more(), '+2');
  assert.equal(doc.activeElement, button);

  doc.querySelector('[data-bb-thread-row-links="mr"]')!.remove();
  await new Promise(resolve => dom.window.setTimeout(resolve, 35));
  assert.deepEqual(inline(), ['AFT-1346', 'AFT-863']);
  assert.deepEqual(extra(), []);
  assert.equal(more(), '···');
  assert.equal(doc.querySelector('.section-style-compact-more'), button);
  assert.equal(doc.querySelector('.section-style-compact-popup'), popup);

  doc.querySelector('.bb-thread-title')!.setAttribute('title', 'Новое полное название треда');
  await new Promise(resolve => dom.window.setTimeout(resolve, 35));
  assert.equal(anchor.title, 'Новое полное название треда');
  assert.equal(doc.querySelector('.section-style-compact-popup-title')?.textContent, anchor.title);

  contentWidth = 60;
  source.setAttribute(threadRowWorkspace, workspaceRowDetails([
   { kind: 'branch', text: 'feature/auth', color: '#5588ff' },
  ])[threadRowWorkspace]);
  await new Promise(resolve => dom.window.setTimeout(resolve, 35));
  assert.deepEqual(inline(), []);
  assert.deepEqual(extra(), ['AFT-1346', 'AFT-863']);
  assert.equal(doc.querySelector<HTMLElement>('.section-style-compact-workspace [data-kind="branch"] > span')?.style.color,
   'rgb(85, 136, 255)');

  button.focus();
  contentWidth = 330;
  doc.querySelector('[href="https://jira.example/AFT-863"]')!.remove();
  await new Promise(resolve => dom.window.setTimeout(resolve, 35));
  assert.deepEqual(inline(), ['AFT-1346']);
  assert.ok(!content.hasAttribute('data-section-style-compact-stacked'));
  assert.ok(content.querySelector('[data-section-style-compact-title] + .section-style-compact-links'));
  assert.equal(doc.activeElement, button);

  button.focus();
  assert.equal(doc.activeElement, button);
  source.remove();
  doc.querySelector('[data-bb-thread-row-links="jira"]')!.remove();
  await new Promise(resolve => dom.window.setTimeout(resolve, 35));
  assert.equal(doc.activeElement, anchor);
  assert.equal(doc.querySelector('.section-style-compact-popup'), null);
 } finally {
  dispose();
  assert.equal(doc.querySelector('.section-style-compact-links'), null);
  assert.equal(doc.querySelector('[data-section-style-compact-transferred]'), null);
  assert.equal(anchor.hasAttribute('title'), false);
  assert.equal(doc.querySelector('[data-bb-compact-thread-row]'), null);

  dom.window.close();
 }
});

test('unparseable workspace payload and unknown link groups stay visible until transferred', () => {
 const dom = new JSDOM(`<div data-testid="app-sidebar-body"><div data-sidebar-rename-row>
   <span id="content"><a data-sidebar-thread-id="t" href="/thread/t"></a>
    <span><span class="bb-thread-title">Thread</span></span>
    <span id="unknown-links" data-bb-thread-row-links="future"><a href="https://example.test/1">#1</a></span>
    <span id="valid-links" data-bb-thread-row-links="jira"><a href="https://jira.example/AFT-1">AFT-1</a></span>
    <span><span data-thread-row-metadata><span id="bad-ws" data-bb-thread-row-workspace="{broken json"></span></span></span>
   </span>
  </div></div>`, { pretendToBeVisual: true });
 const doc = dom.window.document;
 const dispose = mountCompactRows(doc);
 try {
  assert.equal(doc.getElementById('valid-links')!.hasAttribute('data-section-style-compact-transferred'), true);
  assert.equal(doc.getElementById('unknown-links')!.hasAttribute('data-section-style-compact-transferred'), false);
  assert.equal(doc.getElementById('bad-ws')!.hasAttribute('data-section-style-compact-transferred'), false);
  assert.equal(doc.querySelector('.section-style-compact-workspace'), null);
 } finally {
  dispose();
  assert.equal(doc.getElementById('valid-links')!.hasAttribute('data-section-style-compact-transferred'), false);
  dom.window.close();
 }
});

test('compact row CSS hides transferred badges and keeps native metadata visible', () => {
 const dom = new JSDOM(`<div data-bb-compact-thread-row>
  <div data-section-style-compact-content>
   <span id="mr" data-section-style-compact-transferred>!629</span>
   <div id="line"><div data-thread-row-metadata>
    <span data-section-style-compact-transferred>Worktree</span>
    <span id="status">✓</span>
   </div></div>
  </div>
 </div>`);
 const { window } = dom;
 try {
  const sheet = new window.CSSStyleSheet();
  sheet.replaceSync(readFileSync(new URL('../app.css', import.meta.url), 'utf8'));
  const doc = window.document;
  doc.adoptedStyleSheets = [sheet];

  const line = doc.getElementById('line')!;
  const status = doc.getElementById('status')!;
  assert.equal(window.getComputedStyle(doc.getElementById('mr')!).display, 'none');
  assert.notEqual(window.getComputedStyle(line).display, 'none');
  status.remove();
  assert.equal(window.getComputedStyle(line).display, 'none');
 } finally {
  window.close();
 }
});
