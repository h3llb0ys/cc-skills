import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
const dom=new JSDOM('<!doctype html><html><body></body></html>',{url:'http://localhost'});
Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,MutationObserver:dom.window.MutationObserver});
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
dom.window.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
dom.window.HTMLDialogElement.prototype.close=function(){this.removeAttribute('open');};

async function mount(rpc: Record<string, (...args:any[])=>any>) {
 const {loadPluginApp,renderSlot}=await import('@get-bb/plugin-sdk/testing/app');
 const app=await loadPluginApp(()=>import('../app'));
 const section=app.settingsSections.find(s=>s.id==='sidebar-color');assert.ok(section);
 const slot=renderSlot(section,{}, {rpc:{
   workflowScopes:()=>({instance:null,boards:[],projects:[],activeBoardId:null}),
   workflowStatuses:()=>({instance:null,statuses:[],complete:false}),
   ...rpc,
 }});
 await slot.findByRole('button',{name:'#8b5cf6'});
 return slot;
}

test('palette, custom color and reset save immediately without action buttons',async()=>{
 const {fireEvent,waitFor}=await import('@testing-library/react');
 const saved:unknown[]=[];
 const slot=await mount({sidebarAppearance:()=>({color:null}),saveSidebarAppearance:(input)=>{saved.push(input);return input;}});
 try {
  assert.equal(Boolean(slot.queryByRole('button',{name:'Сохранить'})),false);
  assert.equal(Boolean(slot.queryByRole('button',{name:'Отменить изменения'})),false);
  assert.equal(Boolean(slot.queryByRole('dialog')),false);
  fireEvent.click(slot.getByRole('button',{name:'#8b5cf6'}));
  await waitFor(()=>assert.equal(slot.container.querySelector('fieldset')!.disabled,false));
  assert.deepEqual(saved,[{color:'#8b5cf6'}]);
  fireEvent.change(slot.getByLabelText('Произвольный цвет'),{target:{value:'#123456'}});
  await waitFor(()=>assert.equal(slot.container.querySelector('fieldset')!.disabled,false));
  assert.deepEqual(saved[1],{color:'#123456'});
  fireEvent.click(slot.getByRole('button',{name:'По умолчанию'}));
  await waitFor(()=>assert.equal(slot.container.querySelector('fieldset')!.disabled,false));
  assert.deepEqual(saved[2],{color:null});
  fireEvent.click(slot.getByRole('button',{name:'По умолчанию'}));
  assert.equal(saved.length,3);
 }finally{slot.lifecycle.unmount();}
});

test('failed save restores the latest remote color and allows retry',async()=>{
 const {fireEvent,waitFor,act}=await import('@testing-library/react');
 let stored={color:null as string|null};let rejectSave:(error:Error)=>void=()=>{};
 let fail=true;
 const slot=await mount({sidebarAppearance:()=>stored,saveSidebarAppearance:(input)=>fail?new Promise((_,reject)=>{rejectSave=reject;}):input});
 try {
  fireEvent.click(slot.getByRole('button',{name:'#8b5cf6'}));
  assert.equal(slot.container.querySelector('fieldset')!.disabled,true);
  assert.equal(slot.getByRole('button',{name:'#8b5cf6'}).getAttribute('aria-pressed'),'true');
  stored={color:'#22c55e'};
  await act(async()=>{slot.behavior.emitRealtime('sidebar-appearance-changed',{});});
  await act(async()=>{rejectSave(new Error('offline'));});
  assert.equal(slot.getByRole('button',{name:'#22c55e'}).getAttribute('aria-pressed'),'true');
  assert.match(slot.getByRole('alert').textContent!,/offline/);
  fail=false;
  fireEvent.click(slot.getByRole('button',{name:'#8b5cf6'}));
  await waitFor(()=>assert.equal(slot.container.querySelector('fieldset')!.disabled,false));
  assert.equal(Boolean(slot.queryByRole('alert')),false);
  assert.equal(slot.getByRole('button',{name:'#8b5cf6'}).getAttribute('aria-pressed'),'true');
 }finally{slot.lifecycle.unmount();}
});

test('successful immediate save ignores an older read and follows later remote updates',async()=>{
 const {fireEvent,act}=await import('@testing-library/react');
 let reads=0;let finishRead:(value:{color:null})=>void=()=>{};
 const slot=await mount({sidebarAppearance:()=>{reads++;if(reads===1)return {color:null};if(reads===2)return new Promise(resolve=>{finishRead=resolve;});return {color:'#ef4444'};},saveSidebarAppearance:input=>input});
 try {
  await act(async()=>{slot.behavior.emitRealtime('sidebar-appearance-changed',{});});
  await act(async()=>{fireEvent.click(slot.getByRole('button',{name:'#8b5cf6'}));});
  await act(async()=>{finishRead({color:null});});
  assert.equal(reads,2);
  assert.equal(slot.getByRole('button',{name:'#8b5cf6'}).getAttribute('aria-pressed'),'true');
  await act(async()=>{slot.behavior.emitRealtime('sidebar-appearance-changed',{});});
  assert.equal(slot.getByRole('button',{name:'#ef4444'}).getAttribute('aria-pressed'),'true');
 }finally{slot.lifecycle.unmount();}
});

test('save response does not discard a newer in-flight read started during the save', async () => {
  const { fireEvent, act } = await import('@testing-library/react');
  let reads = 0;
  let resolveSave!: (value: { color: string; revision: number }) => void;
  let resolveNewerRead!: (value: { color: string; revision: number }) => void;
  const slot = await mount({
    sidebarAppearance: () => {
      reads++;
      if (reads === 1) return { color: null, revision: 0 };
      return new Promise(resolve => { resolveNewerRead = resolve; });
    },
    saveSidebarAppearance: () => new Promise(resolve => { resolveSave = resolve; }),
  });
  try {
    fireEvent.click(slot.getByRole('button', { name: '#ef4444' }));
    await act(async () => { slot.behavior.emitRealtime('sidebar-appearance-changed', {}); });
    await act(async () => { resolveSave({ color: '#ef4444', revision: 1 }); });
    assert.equal(slot.getByRole('button', { name: '#ef4444' }).getAttribute('aria-pressed'), 'true');
    await act(async () => { resolveNewerRead({ color: '#f97316', revision: 2 }); });
    assert.equal(slot.getByRole('button', { name: '#f97316' }).getAttribute('aria-pressed'), 'true');
  } finally { slot.lifecycle.unmount(); }
});

test('status settings use the shared palette and save or reset only the selected Jira status', async () => {
  const { fireEvent, waitFor, within } = await import('@testing-library/react');
  const instance = 'https://jira.example/jira';
  const saved: unknown[] = [];
  let rejectCustom = false;
  const slot = await mount({
    sidebarAppearance: () => ({color:null,revision:0}),
    workflowStatuses: () => ({
      instance, complete:true, statuses:[
        {id:'10001',name:'Waiting for product',category:'indeterminate'},
        {id:'10003',name:'Waiting for product',category:'new'},
        {id:'10002',name:'Shipped',category:'done'},
      ],
    }),
    saveStatusColor: input => {
      saved.push(input);
      if (rejectCustom) throw new Error('Custom color unavailable');
      return {color:null,revision:saved.length,instance,statusColors:input.color ? {[input.statusId]:input.color} : {}};
    },
  });
  try {
    const rule = await slot.findByRole('button',{name:/Waiting for product\s*ID\s*10001/});
    fireEvent.click(rule);
    const palette = within(slot.getByRole('group',{name:'Waiting for product'}));
    fireEvent.click(palette.getByRole('button',{name:'#8b5cf6'}));
    await waitFor(()=>assert.match(rule.textContent!,/#8b5cf6/i));
    fireEvent.click(palette.getByRole('button',{name:'По умолчанию'}));
    await waitFor(()=>assert.match(rule.textContent!,/Цвет категории/));
    assert.deepEqual(saved,[
      {instance,statusId:'10001',color:'#8b5cf6'},
      {instance,statusId:'10001',color:null},
    ]);
    rejectCustom = true;
    const custom = palette.getByLabelText('Цвет статуса «Waiting for product»') as HTMLInputElement;
    fireEvent.change(custom,{target:{value:'#123456'}});
    await slot.findByText(/Custom color unavailable/);
    assert.equal(custom.value,'#808080');
    assert.match(rule.textContent!,/Цвет категории/);
    fireEvent.change(slot.getByRole('searchbox',{name:'Поиск по статусам Jira'}),{target:{value:'ship'}});
    assert.equal(slot.queryByRole('button',{name:/Waiting for product/}),null);
    assert.ok(slot.getByRole('button',{name:/Shipped/}));
  } finally { slot.lifecycle.unmount(); }
});

test('an older appearance read at the same revision cannot overwrite the active Jira instance', async () => {
  const { act } = await import('@testing-library/react');
  let reads = 0;
  let finishPrevious!: (value: unknown) => void;
  const first = 'https://old-jira.example';
  const second = 'https://new-jira.example';
  const slot = await mount({
    sidebarAppearance: () => {
      reads++;
      if (reads === 1) return { color:null, revision:4, instance:first, statusColors:{'8':'#123456'} };
      if (reads === 2) return new Promise(resolve => { finishPrevious = resolve; });
      return { color:null, revision:4, instance:second, statusColors:{'8':'#654321'} };
    },
    workflowStatuses: () => ({ instance:second, complete:true, statuses:[{id:'8',name:'Shipped',category:'completed'}] }),
  });
  try {
    const rule = await slot.findByRole('button',{name:/Shipped/});
    await act(async()=>{ await slot.behavior.emitRealtime('sidebar-appearance-changed', {}); });
    await act(async()=>{ await slot.behavior.emitRealtime('sidebar-appearance-changed', {}); });
    assert.match(rule.textContent!,/#654321/);
    await act(async()=>{ finishPrevious({ color:null, revision:4, instance:first, statusColors:{'8':'#123456'} }); });
    assert.match(rule.textContent!,/#654321/);
  } finally { slot.lifecycle.unmount(); }
});

test('switching Jira instances clears old statuses even when the new catalog fails', async () => {
  const { act } = await import('@testing-library/react');
  let switched = false;
  const slot = await mount({
    sidebarAppearance: () => ({ color:null, revision:0 }),
    workflowStatuses: () => {
      if (switched) throw new Error('offline');
      return { instance:'https://old-jira.example', complete:true, statuses:[{id:'8',name:'Shipped'}] };
    },
  });
  try {
    await slot.findByRole('button',{name:/Shipped/});
    switched = true;
    await act(async()=>{ await slot.behavior.emitRealtime('jira-instance-changed', {}); });
    assert.equal(Boolean(slot.queryByRole('button',{name:/Shipped/})),false);
    assert.match(slot.getByRole('alert').textContent!,/offline/);
  } finally { slot.lifecycle.unmount(); }
});

test('the active board is the default and switching scopes preserves a status color', async () => {
  const { act, fireEvent } = await import('@testing-library/react');
  const instance = 'https://scoped-jira.example';
  const requests: unknown[] = [];
  let activeBoardId: number | null = 2;
  let projectsUnavailable = false;
  let finishAll!: () => void;
  const allPending = new Promise<void>(resolve => { finishAll = resolve; });
  const review = {id:'8',name:'On review',category:'indeterminate'};
  const release = {id:'9',name:'Ready to ship',category:'done'};
  const arch = {id:'10',name:'Archived',category:'done'};
  const rpc = {
    sidebarAppearance: () => ({color:null, revision:1,instance,statusColors:{'8':'#8B5CF6'}}),
    workflowScopes: () => ({
      instance,activeBoardId,boards:[{id:2,name:'Launch'}],projects:projectsUnavailable ? null : [{key:'APP',name:'Apps'}],
    }),
    workflowStatuses: async input => {
      requests.push(input);
      if (!input) await allPending;
      const statuses = input?.scope.kind === 'board' ? [review] : [review,release];
      return {instance,complete:true,statuses:input ? statuses : [...statuses,arch]};
    },
  };
  let slot = await mount(rpc);
  try {
    const select = await slot.findByRole('combobox',{name:'Показать статусы'}) as HTMLSelectElement;
    assert.equal(select.value,'board:2');
    assert.match((await slot.findByRole('button',{name:/On review/})).textContent!,/#8B5CF6/);
    assert.equal(slot.queryByRole('button',{name:/Ready to ship/}),null);
    fireEvent.change(select,{target:{value:'all'}});
    fireEvent.change(select,{target:{value:'project:APP'}});
    await slot.findByRole('button',{name:/Ready to ship/});
    assert.match(slot.getByRole('button',{name:/On review/}).textContent!,/#8B5CF6/);
    await act(async () => { finishAll(); });
    assert.equal(select.value,'project:APP');
    assert.equal(Boolean(slot.queryByRole('button',{name:/Archived/})),false);
    assert.deepEqual(requests,[
      {instance,scope:{kind:'board',boardId:2}}, null, {instance,scope:{kind:'project',projectKey:'APP'}},
    ]);
    projectsUnavailable = true;
    fireEvent.click(slot.getByRole('button',{name:'Обновить статусы'}));
    await slot.findByRole('button',{name:/Ready to ship/});
    assert.equal(select.value,'project:APP');
    assert.deepEqual(requests.at(-1),{instance,scope:{kind:'project',projectKey:'APP'}});
    slot.lifecycle.unmount();
    activeBoardId = null;
    projectsUnavailable = false;
    slot = await mount(rpc);
    await slot.findByRole('button',{name:/Ready to ship/});
    assert.equal((slot.getByRole('combobox',{name:'Показать статусы'}) as HTMLSelectElement).value,'project:APP');
  } finally {
    slot.lifecycle.unmount();
    dom.window.localStorage.removeItem(`jira-thread-links:workflow-scope:${instance}`);
  }
});
