import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { decorateRows } from '../lib/rows.ts';
const issue = (key: string) => ({ key, summary: 'Task <script>', url: `https://jira.example/browse/${key}` });
function setup() {
 const dom = new JSDOM('<div data-sidebar-rename-row><span><a data-sidebar-thread-id="thr_a"></a><span><span><span class="bb-thread-title">Title</span></span></span></span></div>');
 return { doc: dom.window.document, dom };
}
test('single inline, multiple below, zero removes decoration; dispose cleans up', () => {
 const { doc } = setup();
 const decorate = decorateRows(doc);
 decorate.update({thr_a: [issue('AFT-1')]});
 assert.equal(doc.querySelectorAll('[data-jira-task-link]').length, 1);
 assert.ok(doc.querySelector('.jira-task-title-single'));
 decorate.update({thr_a: [issue('AFT-1'),issue('AFT-2')]});
 assert.ok(doc.querySelector('.jira-task-row-multiple'));
 assert.equal(doc.querySelectorAll('[data-jira-task-link]').length, 2);
 assert.equal(doc.querySelector('script'), null);
 decorate.update({});
 assert.equal(doc.querySelector('[data-jira-task-links]'), null);
 decorate.update({thr_a: [issue('AFT-1')]});
 decorate.dispose();
 assert.equal(doc.querySelector('[data-jira-task-links]'), null);
 assert.equal(doc.querySelector('[class*="jira-task-"]'), null);
});
test('links open Jira without activating the thread and unsafe URL is omitted', () => {
 const { doc, dom } = setup(); const decorate = decorateRows(doc);
 decorate.update({thr_a: [issue('AFT-1'), {...issue('AFT-2'), url:'javascript:alert(1)'}]});
 let clicks=0; doc.body.addEventListener('click', () => clicks++);
 doc.querySelector('[data-jira-task-link]')!.dispatchEvent(new dom.window.MouseEvent('click', {bubbles:true, cancelable:true}));
 assert.equal(clicks,0);
 assert.equal(doc.querySelectorAll('[data-jira-task-link]').length,1);
 decorate.dispose();
});
test('host rerender that resets row classes restores multiple-task layout', async () => {
 const { doc } = setup(); const decorate = decorateRows(doc);
 decorate.update({thr_a:[issue('AFT-1'),issue('AFT-2')]});
 const row=doc.querySelector('[data-sidebar-rename-row]')!;
 row.className='selected';
 await new Promise(resolve=>setTimeout(resolve,0));
 assert.ok(row.classList.contains('jira-task-row-multiple'));
 decorate.dispose();
});

test('moving a reused thread row restores its layout in the new host container', async () => {
 const { doc } = setup();
 const decorate = decorateRows(doc);
 try {
   decorate.update({thr_a:[issue('AFT-1'),issue('AFT-2')]});
   const oldRow = doc.querySelector('[data-sidebar-rename-row]')!;
   const newRow = doc.createElement('div');
   newRow.setAttribute('data-sidebar-rename-row', '');
   oldRow.after(newRow);
   newRow.append(oldRow.firstElementChild!);
   await new Promise(resolve=>setTimeout(resolve,0));
   assert.equal(oldRow.classList.contains('jira-task-row-multiple'), false);
   assert.equal(newRow.classList.contains('jira-task-row-multiple'), true);
   assert.equal(newRow.querySelectorAll('[data-jira-task-link]').length, 2);
 } finally { decorate.dispose(); }
});

test('colored status chips show the actual status and apply scoped overrides in place', () => {
  const { doc } = setup();
  const decorator = decorateRows(doc);
  try {
    decorator.update({thr_a:[{
      ...issue('AFT-1'),
      url:'https://jira.example/browse/AFT-1/?source=bb#activity',
      workflowStatus:{id:'8',name:'Product review',category:'in-flight'},
    }]});
    const link = doc.querySelector<HTMLAnchorElement>('[data-jira-task-link]')!;
    assert.match(link.title,/Product review/);
    assert.equal(link.style.getPropertyValue('--jira-status-color'),'#579AFF');
    decorator.setAppearance({color:null,instance:'https://jira.example',statusColors:{'8':'#8B5CF6'}});
    assert.equal(link.style.getPropertyValue('--jira-status-color'),'#8B5CF6');
    decorator.setAppearance({color:null,instance:'https://other-jira.example',statusColors:{'8':'#45B886'}});
    assert.equal(link.style.getPropertyValue('--jira-status-color'),'#579AFF');
  } finally { decorator.dispose(); }
});
test('sidebar color updates existing and new badges, resets, and never styles the widget',()=>{
 const {doc}=setup(); const decorate=decorateRows(doc);
 const widget=doc.createElement('a'); widget.textContent='AFT-1'; doc.body.append(widget);
 try {
  decorate.update({thr_a:[issue('AFT-1')]});
  decorate.setAppearance({ color: '#8b5cf6' });
  assert.equal((doc.querySelector('[data-jira-task-links]') as HTMLElement).style.getPropertyValue('--jira-task-color'),'#8b5cf6');
  assert.equal(widget.style.length,0);
  decorate.update({thr_a:[issue('AFT-1'),issue('AFT-2')]});
  assert.equal((doc.querySelector('[data-jira-task-links]') as HTMLElement).style.getPropertyValue('--jira-task-color'),'#8b5cf6');
  decorate.setAppearance({ color: null });
  assert.equal((doc.querySelector('[data-jira-task-links]') as HTMLElement).style.getPropertyValue('--jira-task-color'),'');
 }finally{decorate.dispose();}
});
