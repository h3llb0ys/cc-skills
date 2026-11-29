import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakePluginHost, makeThreadResponse } from '@get-bb/plugin-sdk/testing';
import plugin from '../server';
test('wire edit validates Jira, caches details, scopes tool and refuses stale writes', async () => {
 let calls=0;
 const {bb,harness} = createFakePluginHost({pluginId:'jira-thread-links', settings:{projectPrefixes:'{"proj_test":"AFT"}'}, sdk:{threads:{get:async ({threadId})=>makeThreadResponse({id:threadId,projectId:'proj_test'})}, plugins:{getSettings:async()=>({values:{baseUrl:'https://jira.example'}}), callRpc:async ({input})=>{calls++;const key=(input as {key:string}).key;if(key==='AFT-404')throw new Error('not found');return {issue:{key,summary:'Task',url:`https://jira.example/browse/${key}`}};}}}});
 plugin(bb);
 try {
   const edit=(keys:string[],expectedRevision:number)=>harness.behavior.callRpc('edit',{threadId:'thr_test',keys,expectedRevision,operation:'replace',reason:'manual'});
   await edit(['1196'],0);
   assert.equal(calls,1);
   await assert.rejects(edit(['AFT-404'],1),/not found/);
   await edit([],1);
   await assert.rejects(edit(['AFT-1196'],1),/changed/);
   const result = await harness.behavior.callRpc('list',{threadIds:['thr_test']}) as any;
   assert.equal(result.thr_test.revision,2);
   assert.deepEqual(result.thr_test.keys,[]);
   await harness.behavior.callAgentTool('jira_thread_tasks',{operation:'add',keys:['AFT-2'],expectedRevision:0,reason:'user asked'}, {threadId:'thr_other'});
   const other = await harness.behavior.callRpc('list',{threadIds:['thr_other','thr_test']}) as any;
   assert.deepEqual(other.thr_other.keys,['AFT-2']);
   assert.deepEqual(other.thr_test.keys,[]);
 } finally {await harness.lifecycle.dispose();}
});
test('expired issue cache refreshes the title and URL', async () => {
 let calls=0;
 const {bb,harness}=createFakePluginHost({pluginId:'jira-thread-links',sdk:{threads:{get:async ({threadId})=>makeThreadResponse({id:threadId})},plugins:{getSettings:async()=>({values:{baseUrl:'https://jira.example'}}), callRpc:async()=>{calls++;return {issue:{key:'AFT-1',summary:'New title',url:'https://jira.example/browse/AFT-1'}};}}}});
 plugin(bb);
 try {
   await bb.storage.kv.set('binding:thr_test',{keys:['AFT-1'],revision:1,reason:'test',updatedAt:1,instance:'https://jira.example'});
   await bb.storage.kv.set('issue:AFT-1',{key:'AFT-1',summary:'Old title',url:'https://jira.example/browse/AFT-1'});
   const result = await harness.behavior.callRpc('list',{threadIds:['thr_test']}) as any;
   assert.equal(calls,1);
   assert.equal(result.thr_test.issues[0].summary,'New title');
 } finally {await harness.lifecycle.dispose();}
});

test('cancelCandidates aborts an in-flight server candidates timeline scan', async () => {
  let pagesRead = 0;
  let timelineSignal: AbortSignal | undefined;
  let releaseFirstPage!: () => void;
  const firstPageGate = new Promise<void>(resolve => { releaseFirstPage = resolve; });
  const { bb, harness } = createFakePluginHost({
    pluginId: 'jira-thread-links',
    sdk: {
      threads: {
        get: async ({ threadId }) => makeThreadResponse({ id: threadId, title: 'AFT-1' }),
        timeline: async ({ signal }) => {
          pagesRead++;
          timelineSignal = signal;
          await firstPageGate;
          return {
            rows: [{ kind: 'conversation', role: 'user', initiator: 'user', text: 'AFT-2' }],
            timelinePage: { olderCursor: { anchorId: 'a1', anchorSeq: pagesRead } },
          };
        },
      },
    },
  });
  plugin(bb);
  try {
    const scanPromise = harness.behavior.callRpc('candidates', { threadId: 'thr_scan', scanId: 'scan_1' });
    await new Promise(resolve => setTimeout(resolve, 10));
    const cancelled = await harness.behavior.callRpc('cancelCandidates', { scanId: 'scan_1' }) as { cancelled: boolean };
    assert.equal(cancelled.cancelled, true);
    assert.equal(timelineSignal?.aborted, true);
    releaseFirstPage();
    await scanPromise;
    assert.equal(pagesRead, 1);
  } finally { await harness.lifecycle.dispose(); }
});
test('saved badges survive a Jira outage and explicit refresh reports it', async () => {
 const {bb,harness}=createFakePluginHost({pluginId:'jira-thread-links',sdk:{threads:{get:async ({threadId})=>makeThreadResponse({id:threadId})},plugins:{getSettings:async()=>({values:{baseUrl:'https://jira.example'}}), callRpc:async()=>{throw new Error('Jira offline');}}}});
 plugin(bb);
 try {
   await bb.storage.kv.set('binding:thr_test',{keys:['AFT-1'],revision:1,reason:'test',updatedAt:1,instance:'https://jira.example'});
   await bb.storage.kv.set('issue:AFT-1',{issue:{key:'AFT-1',summary:'Saved title',url:'https://jira.example/browse/AFT-1'},checkedAt:0});
   const result=await harness.behavior.callRpc('list',{threadIds:['thr_test']}) as any;
   assert.equal(result.thr_test.issues[0].summary,'Saved title');
   await assert.rejects(harness.behavior.callRpc('refresh',{threadId:'thr_test'}),/offline/);
   await harness.behavior.callRpc('edit',{threadId:'thr_test',expectedRevision:1,operation:'replace',keys:[],reason:'manual'});
 } finally {await harness.lifecycle.dispose();}
});

test('imported Codex thread IDs work alongside native threads', async () => {
 const imported = 'thr_cdx_c79cd1ce30ad51ddbcbd1e9415444562';
 const {bb,harness} = createFakePluginHost({pluginId:'jira-thread-links',sdk:{threads:{get:async ({threadId})=>makeThreadResponse({id:threadId})}}});
 plugin(bb);
 try {
   await harness.behavior.callRpc('edit',{threadId:imported,expectedRevision:0,operation:'replace',keys:[],reason:'manual'});
   const result = await harness.behavior.callRpc('list',{threadIds:['thr_test',imported]}) as any;
   assert.equal(result[imported].revision,1);
   assert.deepEqual(result[imported].keys,[]);
   assert.equal(result.thr_test.revision,0);
   const refreshed = await harness.behavior.callRpc('refresh',{threadId:imported}) as any;
   assert.equal(refreshed.revision,1);
   await assert.rejects(harness.behavior.callRpc('list',{threadIds:['../thr_bad']}),/validation/);
 } finally {await harness.lifecycle.dispose();}
});

test('batch reads isolate failed threads and keep bindings with unavailable details editable', async () => {
 const {bb,harness} = createFakePluginHost({
   pluginId:'jira-thread-links',
   sdk:{
     threads:{get:async ({threadId})=>{
       if (threadId === 'thr_missing') throw new Error('Thread missing');
       return makeThreadResponse({id:threadId});
     }},
     plugins:{callRpc:async()=>{throw new Error('Jira offline');}},
   },
 });
 plugin(bb);
 try {
   await bb.storage.kv.set('binding:thr_test',{keys:['AFT-1','AFT-2'],revision:1,reason:'test',updatedAt:1});
   const result = await harness.behavior.callRpc('list',{threadIds:['thr_missing','thr_test']}) as Record<string, {keys:string[]; issues:unknown[]}>;
   assert.deepEqual(Object.keys(result), ['thr_test']);
   assert.deepEqual(result.thr_test.keys, ['AFT-1','AFT-2']);
   assert.deepEqual(result.thr_test.issues, []);
   await assert.rejects(harness.behavior.callRpc('list',{threadIds:['thr_missing']}),/Thread missing/);
   const updated = await harness.behavior.callRpc('edit',{
     threadId:'thr_test',expectedRevision:1,operation:'remove',keys:['AFT-1'],reason:'manual',
   }) as {keys:string[]; revision:number};
   assert.deepEqual(updated.keys, ['AFT-2']);
   assert.equal(updated.revision, 2);
 } finally {await harness.lifecycle.dispose();}
});

test('edit returns the committed revision without rereading the thread', async () => {
 let reads = 0;
 const {bb,harness} = createFakePluginHost({
   pluginId:'jira-thread-links',
   sdk:{threads:{get:async ({threadId})=>{
     if (++reads > 1) throw new Error('Thread temporarily unavailable');
     return makeThreadResponse({id:threadId});
   }}},
 });
 plugin(bb);
 try {
   const updated = await harness.behavior.callRpc('edit',{
     threadId:'thr_test',expectedRevision:0,operation:'replace',keys:[],reason:'manual',
   }) as {revision:number};
   assert.equal(updated.revision, 1);
   assert.equal(reads, 1);
 } finally {await harness.lifecycle.dispose();}
});

test('simultaneous cache misses for a shared issue make one Jira request', async () => {
 let calls = 0;
 const {bb,harness} = createFakePluginHost({
   pluginId:'jira-thread-links',
   sdk:{
     threads:{get:async ({threadId})=>makeThreadResponse({id:threadId})},
     plugins:{
       getSettings:async()=>({values:{baseUrl:'https://jira.example'}}),
       callRpc:async()=>{
       calls++;
       await new Promise(resolve=>setImmediate(resolve));
       return {issue:{key:'AFT-1',summary:'Task',url:'https://jira.example/browse/AFT-1'}};
     }},
   },
 });
 plugin(bb);
 try {
   const binding = {keys:['AFT-1'],revision:1,reason:'test',updatedAt:1,instance:'https://jira.example'};
   await bb.storage.kv.set('binding:thr_one',binding);
   await bb.storage.kv.set('binding:thr_two',binding);
   await harness.behavior.callRpc('list',{threadIds:['thr_one','thr_two']});
   assert.equal(calls, 1);
 } finally {await harness.lifecycle.dispose();}
});

test('sidebarLinks is cache-only and never calls threads.get or Jira', async () => {
 let threadGets = 0;
 let jiraCalls = 0;
 const { bb, harness } = createFakePluginHost({
   pluginId: 'jira-thread-links',
   sdk: {
     threads: { get: async ({ threadId }) => { threadGets++; return makeThreadResponse({ id: threadId }); } },
     plugins: {
       getSettings: async () => ({ values: { baseUrl: 'https://jira.example/app' } }),
       callRpc: async () => { jiraCalls++; throw new Error('unexpected Jira call'); },
     },
   },
 });
 plugin(bb);
 try {
   await bb.storage.kv.set('binding:thr_a', { keys: ['AFT-1', 'AFT-2'], revision: 1, reason: 'test', updatedAt: 1, instance: 'https://jira.example/app' });
   await bb.storage.kv.set('issue:https://jira.example/app:AFT-1', {
     issue: { key: 'AFT-1', summary: 'Cached', url: 'https://jira.example/app/browse/AFT-1' },
     checkedAt: Date.now(),
     instance: 'https://jira.example/app',
   });
   const rows = await harness.behavior.callRpc('sidebarLinks', { threadIds: ['thr_a', 'thr_empty'] }) as Record<string, unknown[]>;
   assert.equal(threadGets, 0);
   assert.equal(jiraCalls, 0);
   assert.equal(rows.thr_a.length, 1);
   assert.deepEqual(rows.thr_empty, []);
 } finally { await harness.lifecycle.dispose(); }
});

test('issue cache is namespaced by Jira baseUrl with context path and thread.deleted removes bindings', async () => {
 let baseUrl = 'https://jira.example/one';
 let calls = 0;
 const { bb, harness } = createFakePluginHost({
   pluginId: 'jira-thread-links',
   sdk: {
     threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) },
     plugins: {
       getSettings: async () => ({ values: { baseUrl } }),
       callRpc: async ({ input }) => {
         calls++;
         const key = (input as { key: string }).key;
         return { issue: { key, summary: `From ${baseUrl}`, url: `${baseUrl}/browse/${key}` } };
       },
     },
   },
 });
 plugin(bb);
 try {
   await harness.behavior.callRpc('edit', {
     threadId: 'thr_a', expectedRevision: 0, operation: 'replace', keys: ['AFT-1'], reason: 'manual',
   });
   assert.equal(calls, 1);
   baseUrl = 'https://jira.example/two';
   const next = await harness.behavior.callRpc('edit', {
     threadId: 'thr_b', expectedRevision: 0, operation: 'replace', keys: ['AFT-1'], reason: 'manual',
   }) as { issues: { url: string }[] };
   assert.equal(calls, 2);
   assert.equal(next.issues[0].url, 'https://jira.example/two/browse/AFT-1');

   await harness.behavior.emitThreadEvent('thread.deleted', { thread: makeThreadResponse({ id: 'thr_a' }) });
   await new Promise(resolve => setImmediate(resolve));
   const afterDelete = await harness.behavior.callRpc('sidebarLinks', { threadIds: ['thr_a'] }) as Record<string, unknown[]>;
   assert.deepEqual(afterDelete.thr_a, []);
   await assert.rejects(
     harness.behavior.callRpc('edit', {
       threadId: 'thr_a', expectedRevision: 0, operation: 'replace', keys: ['AFT-1'], reason: 'manual',
     }),
     /deleted/i,
   );
 } finally { await harness.lifecycle.dispose(); }
});

test('edit rejects new bindings when Jira returns 404 even with stale cache and isolates root vs context-path URLs', async () => {
 const { bb, harness } = createFakePluginHost({
   pluginId: 'jira-thread-links',
   sdk: {
     threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) },
     plugins: {
       getSettings: async () => ({ values: { baseUrl: 'https://jira.example' } }),
       callRpc: async () => { throw new Error('404 not found'); },
     },
   },
 });
 plugin(bb);
 try {
   // Legacy cache from a different context path must NOT match root https://jira.example.
   await bb.storage.kv.set('issue:AFT-9', {
     issue: { key: 'AFT-9', summary: 'Other context', url: 'https://jira.example/jira/browse/AFT-9' },
     checkedAt: 0,
   });
   await bb.storage.kv.set('binding:thr_legacy', { keys: ['AFT-9'], revision: 1, reason: 'old', updatedAt: 1 });
   const sidebar = await harness.behavior.callRpc('sidebarLinks', { threadIds: ['thr_legacy'] }) as Record<string, unknown[]>;
   assert.deepEqual(sidebar.thr_legacy, []);

   // Stale cached issue on the same instance must NOT allow a NEW binding after Jira 404.
   await bb.storage.kv.set('issue:https://jira.example:AFT-8', {
     issue: { key: 'AFT-8', summary: 'Deleted in Jira', url: 'https://jira.example/browse/AFT-8' },
     checkedAt: 0,
   });
   await assert.rejects(
     harness.behavior.callRpc('edit', {
       threadId: 'thr_new', expectedRevision: 0, operation: 'replace', keys: ['AFT-8'], reason: 'manual',
     }),
     /404/,
   );
 } finally { await harness.lifecycle.dispose(); }
});

test('does not fall back to old instance cache when Jira baseUrl changes mid-request', async () => {
 let baseUrl = 'https://jira-a.example';
 const { bb, harness } = createFakePluginHost({
   pluginId: 'jira-thread-links',
   sdk: {
     threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) },
     plugins: {
       getSettings: async () => ({ values: { baseUrl } }),
       callRpc: async ({ input }) => {
         const key = (input as { key: string }).key;
         const returnedUrl = `${baseUrl}/browse/${key}`;
         // Switch configured instance while the network request is in flight.
         baseUrl = 'https://jira-b.example';
         return { issue: { key, summary: 'Old instance', url: returnedUrl } };
       },
     },
   },
 });
 plugin(bb);
 try {
   await bb.storage.kv.set('binding:thr_switch', { keys: ['AFT-1'], revision: 1, reason: 'old', updatedAt: 1 });
   await bb.storage.kv.set('issue:https://jira-a.example:AFT-1', {
     issue: { key: 'AFT-1', summary: 'Cached A', url: 'https://jira-a.example/browse/AFT-1' },
     checkedAt: 0,
     instance: 'https://jira-a.example',
   });
   const result = await harness.behavior.callRpc('list', { threadIds: ['thr_switch'] }) as Record<string, { issues: { url: string }[] }>;
   assert.deepEqual(result.thr_switch.issues, []);
 } finally { await harness.lifecycle.dispose(); }
});

test('edit rejects committing a new key if Jira baseUrl changes before store.save', async () => {
 let baseUrl = 'https://jira-a.example';
 let threadReads = 0;
 const { bb, harness } = createFakePluginHost({
   pluginId: 'jira-thread-links',
   sdk: {
     threads: {
       get: async ({ threadId }) => {
         threadReads++;
         if (threadReads === 2) baseUrl = 'https://jira-b.example';
         return makeThreadResponse({ id: threadId });
       },
     },
     plugins: {
       getSettings: async () => ({ values: { baseUrl } }),
       callRpc: async ({ input }) => {
         const key = (input as { key: string }).key;
         return { issue: { key, summary: 'Task A', url: `${baseUrl}/browse/${key}` } };
       },
     },
   },
 });
 plugin(bb);
 try {
   await assert.rejects(
     harness.behavior.callRpc('edit', {
       threadId: 'thr_race', expectedRevision: 0, operation: 'replace', keys: ['AFT-1'], reason: 'manual',
     }),
     /settings changed/i,
   );
   assert.equal(await bb.storage.kv.get('binding:thr_race'), undefined);
 } finally { await harness.lifecycle.dispose(); }
});

test('when jira-boards settings are unavailable, links are hidden, additions fail, and removals still work', async () => {
 const { bb, harness } = createFakePluginHost({
   pluginId: 'jira-thread-links',
   sdk: {
     threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) },
     plugins: {
       getSettings: async () => { throw new Error('jira-boards unavailable'); },
       callRpc: async ({ input }) => {
         const key = (input as { key: string }).key;
         return { issue: { key, summary: 'Task', url: `https://jira.example/browse/${key}` } };
       },
     },
   },
 });
 plugin(bb);
 try {
   await bb.storage.kv.set('binding:thr_unavail', { keys: ['AFT-1', 'AFT-2'], revision: 1, reason: 'old', updatedAt: 1 });
   await bb.storage.kv.set('issue:AFT-1', {
     issue: { key: 'AFT-1', summary: 'Legacy', url: 'https://jira.example/browse/AFT-1' },
     checkedAt: Date.now(),
   });
   const sidebar = await harness.behavior.callRpc('sidebarLinks', { threadIds: ['thr_unavail'] }) as Record<string, unknown[]>;
   assert.deepEqual(sidebar.thr_unavail, []);
   const listed = await harness.behavior.callRpc('list', { threadIds: ['thr_unavail'] }) as Record<string, { keys: string[]; issues: unknown[] }>;
   assert.deepEqual(listed.thr_unavail.keys, ['AFT-1', 'AFT-2']);
   assert.deepEqual(listed.thr_unavail.issues, []);

   await assert.rejects(
     harness.behavior.callRpc('edit', {
       threadId: 'thr_unavail', expectedRevision: 1, operation: 'add', keys: ['AFT-3'], reason: 'manual',
     }),
     /unavailable/i,
   );
   const removed = await harness.behavior.callRpc('edit', {
     threadId: 'thr_unavail', expectedRevision: 1, operation: 'remove', keys: ['AFT-1'], reason: 'manual',
   }) as { keys: string[]; issues: unknown[]; revision: number };
   assert.deepEqual(removed.keys, ['AFT-2']);
   assert.deepEqual(removed.issues, []);
   assert.equal(removed.revision, 2);
 } finally { await harness.lifecycle.dispose(); }
});

test('removing a key filters response links against the latest Jira instance', async () => {
 let baseUrl = 'https://jira-a.example';
 let settingsReads = 0;
 const { bb, harness } = createFakePluginHost({
   pluginId: 'jira-thread-links',
   sdk: {
     threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) },
     plugins: {
       getSettings: async () => {
         settingsReads++;
         if (settingsReads >= 4) baseUrl = 'https://jira-b.example';
         return { values: { baseUrl } };
       },
     },
   },
 });
 plugin(bb);
 try {
   await bb.storage.kv.set('binding:thr_rem', { keys: ['AFT-1', 'AFT-2'], revision: 1, reason: 'old', updatedAt: 1 });
   await bb.storage.kv.set('issue:https://jira-a.example:AFT-2', {
     issue: { key: 'AFT-2', summary: 'Cached A', url: 'https://jira-a.example/browse/AFT-2' },
     checkedAt: Date.now(),
     instance: 'https://jira-a.example',
   });
   const removed = await harness.behavior.callRpc('edit', {
     threadId: 'thr_rem', expectedRevision: 1, operation: 'remove', keys: ['AFT-1'], reason: 'manual',
   }) as { keys: string[]; issues: { url: string }[] };
   assert.deepEqual(removed.keys, ['AFT-2']);
   assert.deepEqual(removed.issues, []);
 } finally { await harness.lifecycle.dispose(); }
});

test('binding stores its Jira instance and does not rebind keys to another server on read', async () => {
  let baseUrl = 'https://jira-a.example';
  const fetched: string[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: 'jira-thread-links',
    sdk: {
      threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) },
      plugins: {
        getSettings: async () => ({ values: { baseUrl } }),
        callRpc: async ({ input }) => {
          const key = (input as { key: string }).key;
          fetched.push(`${baseUrl}:${key}`);
          return { issue: { key, summary: `From ${baseUrl}`, url: `${baseUrl}/browse/${key}` } };
        },
      },
    },
  });
  plugin(bb);
  try {
    const savedA = await harness.behavior.callRpc('edit', {
      threadId: 'thr_inst', expectedRevision: 0, operation: 'replace', keys: ['AFT-1'], reason: 'manual',
    }) as { keys: string[]; instance?: string | null; issues: { url: string }[]; revision: number };
    assert.equal(savedA.instance, 'https://jira-a.example');
    assert.equal(savedA.issues[0]?.url, 'https://jira-a.example/browse/AFT-1');

    baseUrl = 'https://jira-b.example';
    fetched.length = 0;
    const listedB = await harness.behavior.callRpc('list', { threadIds: ['thr_inst'] }) as Record<string, {
      keys: string[]; instance?: string | null; issues: { url: string }[];
    }>;
    assert.deepEqual(listedB.thr_inst.keys, ['AFT-1']);
    assert.equal(listedB.thr_inst.instance, 'https://jira-a.example');
    assert.deepEqual(listedB.thr_inst.issues, []);
    assert.deepEqual(fetched, []);

    const sidebarB = await harness.behavior.callRpc('sidebarLinks', { threadIds: ['thr_inst'] }) as Record<string, unknown[]>;
    assert.deepEqual(sidebarB.thr_inst, []);
    await assert.rejects(
      harness.behavior.callRpc('refresh', { threadId: 'thr_inst' }),
      /другому инстансу Jira/i,
    );

    const savedB = await harness.behavior.callRpc('edit', {
      threadId: 'thr_inst', expectedRevision: 1, operation: 'replace', keys: ['AFT-1'], reason: 'reconfirm on B',
    }) as { instance?: string | null; issues: { url: string }[] };
    assert.equal(savedB.instance, 'https://jira-b.example');
    assert.equal(savedB.issues[0]?.url, 'https://jira-b.example/browse/AFT-1');
    assert.deepEqual(fetched, ['https://jira-b.example:AFT-1']);
  } finally { await harness.lifecycle.dispose(); }
});

test('legacy binding with only another instance namespaced cache does not query the new server on read', async () => {
  const fetched: string[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: 'jira-thread-links',
    sdk: {
      threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) },
      plugins: {
        getSettings: async () => ({ values: { baseUrl: 'https://jira-b.example' } }),
        callRpc: async ({ input }) => {
          const key = (input as { key: string }).key;
          fetched.push(key);
          return { issue: { key, summary: 'B', url: `https://jira-b.example/browse/${key}` } };
        },
      },
    },
  });
  plugin(bb);
  try {
    await bb.storage.kv.set('binding:thr_legacy', { keys: ['AFT-1', 'AFT-2'], revision: 1, reason: 'old', updatedAt: 1 });
    await bb.storage.kv.set('issue:https://jira-b.example:AFT-1', {
      issue: { key: 'AFT-1', summary: 'From another thread on B', url: 'https://jira-b.example/browse/AFT-1' },
      checkedAt: Date.now(),
      instance: 'https://jira-b.example',
    });
    const listed = await harness.behavior.callRpc('list', { threadIds: ['thr_legacy'] }) as Record<string, {
      keys: string[]; issues: unknown[];
    }>;
    assert.deepEqual(listed.thr_legacy.keys, ['AFT-1', 'AFT-2']);
    assert.deepEqual(listed.thr_legacy.issues, []);
    assert.deepEqual(fetched, []);
  } finally { await harness.lifecycle.dispose(); }
});

test('switching Jira instance between binding check and lookup does not dispatch old key to new server', async () => {
  let settingsCalls = 0;
  const dispatched: string[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: 'jira-thread-links',
    sdk: {
      threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) },
      plugins: {
        getSettings: async () => {
          settingsCalls++;
          return { values: { baseUrl: settingsCalls === 1 ? 'https://jira-a.example' : 'https://jira-b.example' } };
        },
        callRpc: async ({ input }) => {
          const key = (input as { key: string }).key;
          dispatched.push(key);
          return { issue: { key, summary: 'B', url: `https://jira-b.example/browse/${key}` } };
        },
      },
    },
  });
  plugin(bb);
  try {
    await bb.storage.kv.set('binding:thr_race', {
      keys: ['AFT-1'], revision: 1, reason: 'old', updatedAt: 1, instance: 'https://jira-a.example',
    });
    const listed = await harness.behavior.callRpc('list', { threadIds: ['thr_race'] }) as Record<string, { issues: unknown[] }>;
    assert.deepEqual(listed.thr_race.issues, []);
    assert.deepEqual(dispatched, []);
  } finally { await harness.lifecycle.dispose(); }
});

test('fresh cache does not bypass live validation for newly added keys and add refuses cross-instance rebind', async () => {
  let baseUrl = 'https://jira-a.example';
  const liveLookups: string[] = [];
  const { bb, harness } = createFakePluginHost({
    pluginId: 'jira-thread-links',
    sdk: {
      threads: { get: async ({ threadId }) => makeThreadResponse({ id: threadId }) },
      plugins: {
        getSettings: async () => ({ values: { baseUrl } }),
        callRpc: async ({ input }) => {
          const key = (input as { key: string }).key;
          liveLookups.push(`${baseUrl}:${key}`);
          if (key === 'AFT-404') throw new Error('404 Not Found');
          return { issue: { key, summary: 'Live', url: `${baseUrl}/browse/${key}` } };
        },
      },
    },
  });
  plugin(bb);
  try {
    await bb.storage.kv.set('issue:https://jira-a.example:AFT-404', {
      issue: { key: 'AFT-404', summary: 'Fresh cached', url: 'https://jira-a.example/browse/AFT-404' },
      checkedAt: Date.now(),
      instance: 'https://jira-a.example',
    });
    await assert.rejects(
      harness.behavior.callRpc('edit', {
        threadId: 'thr_strict', expectedRevision: 0, operation: 'add', keys: ['AFT-404'], reason: 'manual',
      }),
      /404/,
    );
    await harness.behavior.callRpc('edit', {
      threadId: 'thr_rebind', expectedRevision: 0, operation: 'replace', keys: ['AFT-1'], reason: 'manual',
    });
    baseUrl = 'https://jira-b.example';
    await assert.rejects(
      harness.behavior.callRpc('edit', {
        threadId: 'thr_rebind', expectedRevision: 1, operation: 'add', keys: ['AFT-2'], reason: 'manual',
      }),
      /другому инстансу Jira/i,
    );
    await assert.rejects(
      harness.behavior.callRpc('edit', {
        threadId: 'thr_rebind', expectedRevision: 1, operation: 'replace', keys: ['AFT-2'],
        reason: 'stale editor', expectedInstance: 'https://jira-a.example',
      }),
      /settings changed/i,
    );
    assert.deepEqual(liveLookups, ['https://jira-a.example:AFT-404', 'https://jira-a.example:AFT-1']);
  } finally { await harness.lifecycle.dispose(); }
});
