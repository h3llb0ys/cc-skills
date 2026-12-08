import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFakePluginHost} from '@get-bb/plugin-sdk/testing';
import plugin from '../server';
test('sidebar color is persisted, validated, reset and broadcast without changing bindings',async()=>{
 const {bb,harness}=createFakePluginHost({pluginId:'jira-thread-links'});
 plugin(bb);
 try {
  assert.deepEqual(await harness.behavior.callRpc('sidebarAppearance',null),{color:null,revision:0});
  await harness.behavior.callRpc('saveSidebarAppearance',{color:'#8b5cf6'});
  assert.deepEqual(await harness.behavior.callRpc('sidebarAppearance',null),{color:'#8b5cf6',revision:1});
  assert.deepEqual(await bb.storage.kv.get('sidebar-appearance'),{color:'#8b5cf6',revision:1});
  await assert.rejects(harness.behavior.callRpc('saveSidebarAppearance',{color:'red; display:none'}));
  await harness.behavior.callRpc('saveSidebarAppearance',{color:null});
  assert.deepEqual(await harness.behavior.callRpc('sidebarAppearance',null),{color:null,revision:2});
 }finally{await harness.lifecycle.dispose();}
});

test('catalog uses Jira status IDs and colors survive renames without crossing Jira instances', async () => {
 const first = 'https://jira.example/jira';
 let instance = first;
 let name = 'Waiting for product';
 const {bb,harness}=createFakePluginHost({
   pluginId:'jira-thread-links',
   sdk:{plugins:{
     getSettings:async()=>({values:{baseUrl:instance}}),
     callRpc:async ({method,input})=>{
       assert.equal(method, 'workflow_statuses');
       assert.equal(input, null);
       return [{id:'10001',name,category:'indeterminate'}, {id:'10002',name:'Shipped',category:'done'}];
     },
   }},
 });
 plugin(bb);
 try {
   const catalog = await harness.behavior.callRpc('workflowStatuses',null);
   assert.deepEqual(catalog, {instance:first, complete:true, statuses:[
     {id:'10002',name:'Shipped',category:'done'}, {id:'10001',name,category:'indeterminate'},
   ]});
   const change = (color: string | null) => harness.behavior.callRpc('saveStatusColor',{instance:first,statusId:'10001',color});
   await assert.rejects(change('red; display:none'));
   await change('#12abef');
   await harness.behavior.callRpc('saveSidebarAppearance',{color:'#112233'});
   name = 'Product review';
   const renamed = await harness.behavior.callRpc('workflowStatuses',null);
   assert.deepEqual(renamed, {instance:first, complete:true, statuses:[
     {id:'10001',name,category:'indeterminate'}, {id:'10002',name:'Shipped',category:'done'},
   ]});
   assert.deepEqual(await harness.behavior.callRpc('sidebarAppearance',null),{
     color:'#112233', revision:2, instance:first, statusColors:{'10001':'#12ABEF'},
   });
   instance = 'https://other-jira.example';
   assert.deepEqual(await harness.behavior.callRpc('sidebarAppearance',null),{color:'#112233',revision:2});
   await assert.rejects(change('#123456'),/Подключение к Jira изменилось/);
   instance = first;
   await change(null);
   assert.deepEqual(await harness.behavior.callRpc('sidebarAppearance',null),{
     color:'#112233', revision:3, instance:first, statusColors:{},
   });
 } finally {await harness.lifecycle.dispose();}
});

test('workflow scopes page through boards and resolve board and project statuses independently', async () => {
 const instance = 'https://jira.example/jira';
 const boardStatus = {id:'8',name:'Review',category:'indeterminate'};
 const projectStatus = {id:'9',name:'Release ready',category:'done'};
 const offsets: number[] = [];
 let catalogAvailable = true;
 const {bb,harness}=createFakePluginHost({
   pluginId:'jira-thread-links',
   sdk:{plugins:{
     getSettings:async()=>({values:{baseUrl:instance}}),
     callRpc:async ({method,input})=>{
       switch (method) {
         case 'boards': {
           const {startAt} = input as {startAt:number};
           offsets.push(startAt);
           return startAt === 0
             ? {boards:[{id:4,name:'Zebra'}],next:1}
             : {boards:[{id:2,name:'Application'}],next:null};
         }
         case 'view_state': return {boardId:2};
         case 'projects': return [{key:'APP',name:'Application'}];
         case 'columns':
           assert.deepEqual(input,{boardId:2});
           return [{statusIds:['8','8']}];
         case 'workflow_statuses':
           if (!catalogAvailable) throw new Error('Jira catalog unavailable');
           return [boardStatus,projectStatus];
         case 'project_workflow_statuses':
           assert.deepEqual(input,{projectKey:'APP'});
           return [projectStatus];
         default: throw new Error(method);
       }
     },
   }},
 });
 plugin(bb);
 try {
   assert.deepEqual(await harness.behavior.callRpc('workflowScopes',null),{
     instance,activeBoardId:2,boards:[{id:2,name:'Application'},{id:4,name:'Zebra'}],projects:[{key:'APP',name:'Application'}],
   });
   assert.deepEqual(offsets,[0,1]);
   for (const [scope, status] of [
     [{kind:'board',boardId:2},boardStatus], [{kind:'project',projectKey:'APP'},projectStatus],
   ] as const) {
     assert.deepEqual(await harness.behavior.callRpc('workflowStatuses',{instance,scope}),{
       instance,complete:true,statuses:[status],
     });
   }
   catalogAvailable = false;
   await bb.storage.kv.set(`issue:${instance}:APP-1`,{
     checkedAt:1,issue:{key:'APP-1',summary:'An issue',url:`${instance}/browse/APP-1`,workflowStatus:boardStatus},
   });
   assert.deepEqual(await harness.behavior.callRpc('workflowStatuses',{instance,scope:{kind:'board',boardId:2}}),{
     instance,complete:true,statuses:[boardStatus],
   });
   await assert.rejects(harness.behavior.callRpc('workflowStatuses',{
     instance:'https://other-jira.example',scope:{kind:'board',boardId:2},
   }),/Подключение к Jira изменилось/);
 } finally { await harness.lifecycle.dispose(); }
});
