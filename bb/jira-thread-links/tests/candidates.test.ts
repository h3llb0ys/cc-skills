import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectCandidates } from '../lib/candidates';
import { createFakePluginHost, makeThreadResponse } from '@get-bb/plugin-sdk/testing';
import plugin from '../server';

test('extracts keys and URLs, deduplicates case, ignores numbers and key fragments', () => {
 const found = new Map();
 collectCandidates(`PRGROW-589 https://jira.example/browse/prgrow-589, AFT-12; 123 2026 xPRGROW-0 _AFT-3 AFT-4-extra KEY-1 ${'A'.repeat(100)}-1`,found);
 assert.deepEqual([...found.keys()],['PRGROW-589','AFT-12']);
 assert.match(found.get('PRGROW-589').context,/PRGROW-589/);
});

test('discovery pages through conversation, includes title, and does not change bindings', async () => {
 const calls: unknown[]=[];
 const {bb,harness}=createFakePluginHost({pluginId:'jira-thread-links',sdk:{threads:{
   get:async ({threadId})=>makeThreadResponse({id:threadId,title:'PRGROW-589'}),
   timeline:async (args:any)=>{
     calls.push(args);
     return {rows:args.beforeAnchorId ? [{kind:'conversation',role:'user',initiator:'user',text:'https://jira.example/browse/AFT-2'}] : [
       {kind:'turn',children:[{kind:'conversation',role:'assistant',text:'PRGROW-588, PRGROW-589'}]},
       {kind:'work',text:'IGNORE-1'}, {kind:'conversation',role:'user',initiator:'system',text:'IGNORE-2'}],
       timelinePage:{olderCursor:args.beforeAnchorId ? null : {anchorId:'old',anchorSeq:5}}} as any;
   }
 }}});
 plugin(bb);
 try {
   const result=await harness.behavior.callRpc('candidates',{threadId:'thr_test'}) as any;
   assert.deepEqual(result.candidates.map((c:any)=>c.key),['PRGROW-589','PRGROW-588','AFT-2']);
   assert.equal(result.truncated,false);
   assert.equal(calls.length,2);
   const view=await harness.behavior.callRpc('list',{threadIds:['thr_test']}) as any;
   assert.equal(view.thr_test.revision,0);
   assert.deepEqual(view.thr_test.keys,[]);
 } finally {await harness.lifecycle.dispose();}
});

const instance = 'https://jira.example';
const binding = { instance, revision: 1, updatedAt: 1, reason: 'test' };

function setupDiscovery(t: import('node:test').TestContext, ids: string[]) {
  const timelines: string[] = [];
  const failures = { tree: false, timeline: false };
  const { bb, harness } = createFakePluginHost({
    pluginId: 'jira-thread-links',
    sdk: {
      plugins: { getSettings: async () => ({ values: { baseUrl: instance } }) },
      threads: {
        get: async ({ threadId }) => makeThreadResponse({ id: threadId, title: 'AFT-1' }),
        experimental_listDescendants: async () => {
          if (failures.tree) throw new Error('unavailable');
          return { threads: [{ threadId: 'thr_parent', descendantIds: ids }] };
        },
        timeline: async ({ threadId }) => {
          if (failures.timeline) throw new Error('unavailable');
          timelines.push(threadId);
          return {
            rows: [{ kind: 'conversation', role: 'assistant', text: 'AFT-2 AFT-4' }],
            timelinePage: { olderCursor: null },
          };
        },
      },
    },
  });
  plugin(bb);
  t.after(() => harness.lifecycle.dispose());
  const scan = () => harness.behavior.callRpc('candidates', { threadId: 'thr_parent' }) as
    Promise<{ candidates: { key: string; context: string }[]; truncated: boolean }>;
  return { kv: bb.storage.kv, scan, timelines, failures };
}

test('suggests descendant links once, without reading child messages or saving links', async t => {
  const { kv, scan, timelines } = setupDiscovery(t, ['thr_child', 'thr_nested', 'thr_other']);
  await kv.set('binding:thr_child', { ...binding, keys: ['AFT-2', 'AFT-3'] });
  await kv.set('binding:thr_nested', { ...binding, keys: ['AFT-3', 'AFT-5'] });
  await kv.set('binding:thr_other', { ...binding, instance: 'https://other.example', keys: ['AFT-6'] });
  const result = await scan();
  assert.deepEqual(result.candidates.map(c => c.key), ['AFT-1', 'AFT-2', 'AFT-3', 'AFT-5', 'AFT-4']);
  assert.match(result.candidates[1].context, /сабтред/);
  assert.equal(result.truncated, false);
  assert.deepEqual(timelines, ['thr_parent']);
  assert.equal(await kv.get('binding:thr_parent'), undefined);
});

test('one broken binding does not hide other suggestions', async t => {
  const { kv, scan } = setupDiscovery(t, ['thr_bad', 'thr_child']);
  await kv.set('binding:thr_bad', {});
  await kv.set('binding:thr_child', { ...binding, keys: ['AFT-3'] });
  const result = await scan();
  assert.deepEqual(result.candidates.map(c => c.key), ['AFT-1', 'AFT-3', 'AFT-2', 'AFT-4']);
  assert.equal(result.truncated, true);
});

test('keeps suggestions when either discovery source fails', async t => {
  const { kv, scan, failures } = setupDiscovery(t, ['thr_child']);
  await kv.set('binding:thr_child', { ...binding, keys: ['AFT-3'] });
  failures.tree = true;
  const parent = await scan();
  assert.deepEqual(parent.candidates.map(c => c.key), ['AFT-1', 'AFT-2', 'AFT-4']);
  assert.equal(parent.truncated, true);
  failures.tree = false;
  failures.timeline = true;
  const child = await scan();
  assert.deepEqual(child.candidates.map(c => c.key), ['AFT-1', 'AFT-3']);
  assert.equal(child.truncated, true);
});

test('stops before reading history at the shared 100-key limit', async t => {
  const ids = Array.from({ length: 5 }, (_, i) => 'thr_' + i);
  const { kv, scan, timelines } = setupDiscovery(t, ids);
  for (const [i, id] of ids.entries()) {
    const keys = Array.from({ length: 20 }, (_, j) => 'AFT-' + (20 * i + j + 2));
    await kv.set('binding:' + id, { ...binding, keys });
  }
  const result = await scan();
  assert.equal(result.candidates.length, 100);
  assert.equal(result.truncated, true);
  assert.deepEqual(timelines, []);
});
