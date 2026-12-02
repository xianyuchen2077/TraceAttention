const test=require('node:test'),assert=require('node:assert/strict');
const {bindAIIPC}=require('../study/ai-ipc.cjs');
test('AI 桥只允许学习面板，过程线索由主进程筛选，不接受其他任务/隐藏/伪造内容',async()=>{
 const handlers=new Map();let sent,cancelled=0;
 const state={activeTaskId:'t',tasks:[{id:'t',title:'TCP',currentStepId:'s',steps:[{id:'s',text:'画图'}]}],events:[{id:'good',taskId:'t',observation:'切到练习',source:'simulation'},{id:'hidden',taskId:'t',hidden:true,observation:'private'},{id:'other',taskId:'other',observation:'other private'}]};
 bindAIIPC({ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},ownsPanel:e=>e.panel===true,engine:{snapshot:()=>state},settings:{publicState:()=>({hasKey:true}),save:async()=>({hasKey:true})},service:{request:async input=>{sent=input;return {ok:true};},cancel:()=>{cancelled++;}}});
 assert.equal((await handlers.get('study:ai-settings')({panel:false})).code,'SENDER_REJECTED');
 assert.equal((await handlers.get('study:ai-request')({panel:true},{kind:'review',taskId:'other',context:{},consent:true})).code,'AI_STALE');
 await handlers.get('study:ai-request')({panel:true},{kind:'review',taskId:'t',context:{phase:'stage',evidence:[{id:'good',observation:'forged'},{id:'hidden'},{id:'other'}]},consent:true});
 assert.equal(sent.context.goal,'TCP');assert.equal(sent.context.action,'画图');assert.equal(sent.context.evidence.length,1);assert.equal(sent.context.evidence[0].observation,'切到练习');assert.ok(!JSON.stringify(sent).includes('private'));
 state.reflectionDrafts={t:{id:'draft',taskId:'t',roundId:'first',contextGoal:'原来这一轮的目标',contextAction:'原来这一轮的小步',contextSuccessCheck:'原来的检验方式'}};state.events[0].roundId='first';state.events.push({id:'later',taskId:'t',roundId:'second',observation:'later private'});
 await handlers.get('study:ai-request')({panel:true},{kind:'review',taskId:'t',reflectionId:'draft',context:{phase:'end',evidence:[{id:'good'},{id:'later'}]},consent:true});assert.equal(sent.context.goal,'原来这一轮的目标');assert.equal(sent.context.action,'原来这一轮的小步');assert.equal(sent.context.evidence.length,1);assert.ok(!JSON.stringify(sent).includes('later private'));
 await handlers.get('study:ai-save-settings')({panel:true},{mode:'local'});assert.equal(cancelled,1);
});
test('文本请求必须收到布尔确认，内置案例的回顾继续留在本地',async()=>{
 const handlers=new Map();let calls=0;
 const state={activeTaskId:'case',tasks:[{id:'case',caseId:'hci',title:'HCI',steps:[]}],events:[]};
 bindAIIPC({ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},ownsPanel:()=>true,engine:{snapshot:()=>state},settings:{},service:{request:async()=>{calls++;return {ok:true};}}});
 const request=handlers.get('study:ai-request');
 const plan={kind:'plan',context:{intent:'学习 TCP'}};
 for(const consent of [undefined,false,'true',1,{}]){
  assert.equal((await request({}, {...plan,consent})).code,'AI_CONSENT_REQUIRED');
 }
 const review={kind:'review',taskId:'case',context:{phase:'stage'},consent:true};
 assert.equal((await request({},review)).code,'AI_SIMULATION_ONLY');
 assert.equal(calls,0);
 assert.equal((await request({},{...plan,consent:true})).ok,true);
 assert.equal(calls,1);
});
test('本地文件控制设置时，保存 IPC 只提示文件位置',async()=>{
 const handlers=new Map();let saves=0,cancellations=0;
 const settings={publicState:()=>({fileManaged:true,hasKey:true}),save:async()=>{saves++;}};
 bindAIIPC({ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},ownsPanel:()=>true,settings,service:{cancel:()=>{cancellations++;}}});
 const r=await handlers.get('study:ai-save-settings')({},{mode:'local'});
 assert.equal(r.ok,false);
 assert.match(r.error,/study-api\.local\.json/);
 assert.equal(r.settings.fileManaged,true);
 assert.equal(saves,0);
 assert.equal(cancellations,0);
});
