'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createStudyEngine}=require('../study/engine.cjs');
const {bindAIIPC}=require('../study/ai-ipc.cjs');
const {buildMessages}=require('../study/ai-contract.cjs');

const material={id:'5a06432d-f878-4ea1-be58-cf3835ebebc9',name:'网络协议课件.pdf',format:'pdf',kind:'pdf',originalPath:'C:\\private\\copy.pdf'};
const otherId='c13ee149-e879-4ed2-9760-dd2e073dd81b';
const goal={intent:'核对握手的三个阶段',title:'初稿目标',firstStep:'先读简介',materialMode:'external',materialLibraryId:material.id};
const plan={goal:'解释 CALICO 握手',why:'课件用四幅图解释时序',successCheck:'排列四条消息',
 steps:[{action:'阅读 CALICO 时序图',check:'找出请求和确认'},{action:'自己复述',check:'说明往返次数'}]};
async function setup(lookup=async()=>material){
 let persist;
 const make=()=>createStudyEngine({read:async()=>persist,write:async s=>{persist=structuredClone(s);},getMaterial:lookup});
 const engine=make();await engine.init();return{engine,make};
}
async function act(engine,action,payload={}) {
 const r=await engine.dispatch(action,payload);assert.equal(r.ok,true,r.error);return r.state;
}

test('AI 采用和计划确认原子地保留课件，任务可启动、暂停、恢复和回顾',async()=>{
 const {engine,make}=await setup();
 const d=await act(engine,'draft.startup',goal);
 const draftId=d.startupDraftId;
 assert.equal(d.intentDrafts[0].materialLibraryId,material.id);
 await act(engine,'draft.aiCandidate',{draftId,expected:goal,result:plan,source:{model:'deepseek-flash'}});
 const before=engine.snapshot();
 assert.equal(before.tasks.length,0);
 assert.deepEqual(before.intentDrafts[0].suggestions,['自己复述']);
 const state=await act(engine,'plan.confirm',{draftId});
 const task=state.tasks[0];
 assert.equal(task.material.libraryId,material.id);
 assert.equal(task.material.label,material.name);
 assert.equal(task.material.available,true);
 assert.equal(task.materialMode,'external');
 await act(engine,'round.start',{taskId:task.id});
 await act(engine,'round.pause',{taskId:task.id,materialId:'practice',position:'第 2 页'});
 const restarted=make();await restarted.init();
 assert.equal(restarted.snapshot().tasks[0].material.libraryId,material.id);
 assert.equal(restarted.snapshot().tasks[0].material.position,'第 2 页');
 await act(restarted,'round.start',{taskId:task.id});
 await act(restarted,'round.end',{taskId:task.id});
 await act(restarted,'reflection.draft',{taskId:task.id,text:'我核对了握手顺序',phase:'end'});
});

test('切换课件后旧候选无法覆盖，资料缺失时计划不生成任务',async()=>{
 const {engine}=await setup(async()=>null);
 const d=await act(engine,'draft.startup',goal);
 const draftId=d.startupDraftId;
 await act(engine,'draft.startup',{draftId,materialLibraryId:otherId});
 assert.equal((await engine.dispatch('draft.aiCandidate',{draftId,expected:goal,result:plan})).code,'AI_STALE');
 assert.equal((await engine.dispatch('plan.confirm',{draftId})).code,'MATERIAL_NOT_FOUND');
 assert.equal(engine.snapshot().tasks.length,0);
});

test('文件 IPC 在确认并匹配草稿后仅装载该资料，忽略来自渲染层的伪造附件',async()=>{
 const handlers=new Map();const loads=[],requests=[];
 const state={intentDrafts:[{id:'draft-1',status:'intent',materialLibraryId:material.id}]};
 bindAIIPC({ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},ownsPanel:e=>e.panel,settings:{},
  engine:{snapshot:()=>state},getMaterialForUpload:async id=>{loads.push(id);return material;},
  service:{request:async(...args)=>{requests.push(args);return {ok:true};}}});
 const invoke=handlers.get('study:ai-request'),event={panel:true};
 const input={kind:'plan',requestId:'plan-1',draftId:'draft-1',materialId:material.id,context:{intent:goal.intent},consent:true,
  material:{originalPath:'C:\\someone-else.pdf'},fileId:'forged'};
 assert.equal((await invoke(event,{...input,consent:false})).code,'AI_CONSENT_REQUIRED');
 assert.equal((await invoke(event,{...input,materialId:otherId})).code,'AI_STALE');
 assert.equal((await invoke(event,{...input,materialId:undefined})).code,'AI_STALE');
 assert.equal((await invoke({panel:false},input)).code,'SENDER_REJECTED');
 assert.deepEqual(loads,[]);
 assert.equal((await invoke(event,input)).ok,true);
 assert.deepEqual(loads,[material.id]);
 assert.deepEqual(requests[0][1],{material});
 assert.equal(requests[0][0].material,undefined);
 assert.equal(requests[0][0].fileId,undefined);
});

test('普通计划沿用现有提示，课件计划明确以文档与用户意向为依据',()=>{
 const ordinary=buildMessages({kind:'plan',context:{intent:'学习',materialMode:'external'}});
 const withDocument=buildMessages({kind:'plan',context:{intent:'学习',materialMode:'external'}},{material:true});
 assert.notEqual(ordinary[0].content,withDocument[0].content);
 assert.match(withDocument[0].content,/课件/);
 assert.match(withDocument[0].content,/页码/);
 assert.equal(JSON.parse(withDocument[1].content).intent,'学习');
});
