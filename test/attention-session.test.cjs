const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../frontend/pages/attention/session.js');

test('分组只生成候选，保留原始输入与用户次序',()=>{
  const items=model.entries('  写大纲\n\n参考资料\n稍后问同学');
  assert.deepEqual(model.suggest(items),['主线','材料','旁支']);
  assert.deepEqual(items.map(x=>x.group),['待整理','待整理','待整理']);
  assert.equal(items[0].raw,'  写大纲');
});

test('三种模式都可以暂存和续接，已保存报告独立于锚点',()=>{
  for (const mode of Object.keys(model.modes)) {
    const data=new Map();const storage={getItem:k=>data.get(k),setItem:(k,v)=>data.set(k,v)};
    const session=model.start({mode,goal:'目标',step:'读一段',success:'写出解释',items:[{group:'旁支',raw:'查原图'}]},10);
    model.write(storage,{reports:[{goal:'上一轮'}]});
    model.write(storage,{anchor:model.anchor(session,'读完图注','解释图例',20)});
    const saved=model.read(storage);
    assert.equal(saved.anchor.step,'解释图例');assert.equal(saved.anchor.previous,'读完图注');
    assert.deepEqual(saved.anchor.branches,['查原图']);assert.equal(saved.anchor.mode,mode);
    model.write(storage,{anchor:null});assert.deepEqual(model.read(storage).reports,[{goal:'上一轮'}]);
  }
});

test('活动采样需要执行中的会话与用户开启',()=>{
  for(const screen of ['inbox','plan','check','help','pause','anchor','recall','end'])
    assert.equal(model.sampleAllowed({},screen,true),false);
  assert.equal(model.sampleAllowed(null,'work',true),false);
  assert.equal(model.sampleAllowed({},'work',false),false);
  assert.equal(model.sampleAllowed({},'work',true),true);
});

test('工作台出现或权限拒绝都不制造外部切换，同一应用换窗口仍计数',()=>{
  const activity={attempts:7,valid:0,switches:0,workbench:0};
  let prior=null;
  function sample(result,focused=false){
    const seen=model.observe(activity,prior,result,focused);
    prior=seen.previous;
    return seen.kind;
  }
  const browser={status:'ok',app:'Safari',title:'private material'};
  assert.equal(sample(browser),'external');
  assert.equal(sample({status:'ok',app:'traceattention',title:'工作台'}),'workbench');
  assert.equal(sample({status:'ok',app:'TraceAttention Native',title:'工作台'}),'workbench');
  assert.equal(sample({status:'ok',app:'Electron',title:'traceattention · 注意力工作台'}),'workbench');
  assert.equal(sample({status:'ok',app:'另类宿主',title:'工作台'},true),'workbench');
  assert.equal(sample({status:'denied'}),'empty');
  assert.equal(sample(browser),'external');
  assert.equal(sample({...browser,title:'other private title'}),'switch');
  assert.deepEqual(activity,{attempts:7,valid:7,switches:1,workbench:4});
});

test('恢复及报告保留累计观察和用户自述，不写入系统返回的应用名或标题',()=>{
  const session=model.start({mode:'deliver',goal:'提交',step:'绘图',success:'图例清楚',items:[]});
  session.activity.attempts++;
  model.observe(session.activity,null,{status:'ok',app:'PrivateApp',title:'secret title'});
  session.checks.push('需要帮助');session.progress='完成草图';
  const resumed=model.restore(model.anchor(session,'画草图','加图例'));
  assert.deepEqual(resumed.activity,session.activity);
  resumed.activity.attempts++;
  model.observe(resumed.activity,null,{status:'ok',app:'PrivateApp',title:'different secret'});
  const report=model.report(resumed,'回顾',50);
  assert.equal(report.activity.valid,2);
  assert.equal(report.activity.switches,0);
  assert.equal(report.progress,'完成草图');
  assert.deepEqual(report.checks,['需要帮助']);
  assert.doesNotMatch(JSON.stringify([resumed,report]),/secret|PrivateApp/);
  delete session.activity; delete session.checks;
  assert.deepEqual(model.restore(session).activity,{attempts:0,valid:0,switches:0,workbench:0});
});

test('候选提醒需要真实切换后连续观察一分钟，中断及漏采清除候选',()=>{
  const candidate=model.sustainedCandidate(null,'switch',100);
  assert.equal(model.sustainedCandidate(candidate,'workbench',101),null);
  assert.equal(model.sustainedCandidate(candidate,'external',30000),null);
  assert.equal(model.sustainedCandidate(null,'external',100),null);
  let current=candidate;
  for(let t=10100;t<=60100;t+=10000)current=model.sustainedCandidate(current,'external',t);
  assert.equal(current.ready,true);
  assert.equal(model.sustainedCandidate(current,'switch',60200).ready,false);
});

test('锚点和回顾保留提醒与回应次数，旧记录恢复为零',()=>{
  const session=model.start({mode:'explore',goal:'a',step:'b',success:'',items:[]});
  session.reminders={timed:2,activity:1,answered:2};session.settings={minutes:5,sustained:true};
  const resumed=model.restore(model.anchor(session,'上一步','下一步'));
  assert.deepEqual(resumed.settings,session.settings);
  assert.deepEqual(model.report(resumed,'').reminders,session.reminders);
  delete session.reminders;
  assert.deepEqual(model.restore(session).reminders,{timed:0,activity:0,answered:0});
});

test('宿主时钟和页面时钟同时触发只提醒一次，打开并回应后同步小猫且不发送任务/窗口文本',async()=>{
  const vm=require('node:vm'),fs=require('node:fs');
  const sent=[],handlers={},elements=new Map();
  let onClock,onOpen,pageClock,now=1000;
  const element={innerHTML:'',textContent:'',insertAdjacentHTML(){}};
  const document={
    querySelector:()=>element,
    getElementById:id=>elements.get(id),
    addEventListener:(event,fn)=>{handlers[event]=fn;},
    hasFocus:()=>false
  };
  const bridge={
    onTick:fn=>{onClock=fn;},onOpenReminder:fn=>{onOpen=fn;},
    publishStatus:payload=>{sent.push({...payload});}
  };
  const sandbox=vm.createContext({window:{traceattention:bridge},document,AttentionSession:model,
    Date:class extends Date { static now(){return now;} },localStorage:{getItem:()=>null},
    structuredClone,setInterval:fn=>{pageClock=fn;}});
  vm.runInContext(fs.readFileSync(require.resolve('../frontend/pages/attention/attention.js'),'utf8'),sandbox);
  assert.equal(sent.at(-1).state,'idle');
  vm.runInContext("session=M.start({mode:'recall',goal:'PRIVATE_GOAL',step:'PRIVATE_STEP',success:'',items:[]});interval=1;goto('work');",sandbox);
  assert.equal(sent.at(-1).state,'off');
  now+=60001;onClock();pageClock();
  assert.equal(vm.runInContext('session.reminders.timed',sandbox),1);
  assert.equal(sent.at(-1).reminder,true);
  onOpen();assert.equal(vm.runInContext('screen',sandbox),'check');
  await handlers.click({target:{closest:()=>({dataset:{action:'continuing'}})}});
  assert.equal(vm.runInContext('session.reminders.answered',sandbox),1);
  assert.equal(sent.at(-1).reminder,false);
  assert.equal(sent.at(-1).reaction,undefined);
  vm.runInContext("issueReminder('visual')",sandbox);
  assert.equal(sent.at(-1).reminderReason,'visual');
  assert.equal(sent.at(-1).reaction,undefined);
  onOpen();
  assert.match(element.innerHTML,/我刚走神了/);
  await handlers.click({target:{closest:()=>({dataset:{action:'distracted'}})}});
  assert.equal(sent.at(-1).reminder,false);
  assert.equal(sent.at(-1).reaction,'distracted');
  assert.equal(vm.runInContext('screen',sandbox),'work');
  assert.equal(vm.runInContext('session.checks.length',sandbox),0);
  now+=4001;onClock();
  assert.equal(sent.at(-1).reaction,undefined);
  assert.doesNotMatch(JSON.stringify(sent),/PRIVATE/);
});

test('拆解任务支持修改、跳过和提前结束，续接兼容旧锚点',()=>{
  const base=model.start({mode:'deliver',goal:'交稿',step:'列纲',success:'',items:[],queue:['找图','写一段','校对']});
  const next=model.completeStep(base,'写引言',1,'replace');
  assert.deepEqual(next.completed,['列纲']);assert.deepEqual(next.skipped,['找图']);
  assert.equal(next.step,'写引言');assert.deepEqual(next.queue,['校对']);
  const resumed=model.restore(model.anchor(next,'整理大纲','写引言'));
  const ended=model.completeStep(resumed,'');
  assert.deepEqual(model.report(ended,'').queue,['校对']);
  assert.deepEqual(base.completed,[]);
  delete base.queue;delete base.skipped;
  assert.deepEqual(model.restore(base).queue,[]);
});

test('采样还未返回时按关闭立即同步关闭，迟到的结果不会亮起小猫', async()=>{
  const vm=require('node:vm'),fs=require('node:fs');
  const states=[],handlers={};
  let finishSample;
  const surface={innerHTML:'',insertAdjacentHTML(){}};
  const document={querySelector:()=>surface,getElementById:()=>null,hasFocus:()=>false,
    addEventListener:(type,fn)=>{handlers[type]=fn;}};
  const bridge={requestPermission:async()=>({status:'ok'}),
    sample:()=>new Promise(resolve=>{finishSample=resolve;}),
    publishStatus:payload=>{states.push(payload.state);}};
  const context=vm.createContext({window:{traceattention:bridge},document,AttentionSession:model,Date,
    localStorage:{getItem:()=>null},setInterval(){}});
  vm.runInContext(fs.readFileSync(require.resolve('../frontend/pages/attention/attention.js'),'utf8'),context);
  vm.runInContext("session=M.start({mode:'explore',goal:'目标',step:'当前',success:'',items:[]});goto('work');",context);
  const click=()=>handlers.click({target:{closest:()=>({dataset:{action:'sampling'}})}});
  const initial=click();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(typeof finishSample,'function');
  await click();
  assert.equal(states.at(-1),'off');
  finishSample({status:'ok',app:'Safari',title:'迟到的读数'});
  await initial;
  assert.equal(states.at(-1),'off');
  assert.equal(vm.runInContext('session.activity.valid',context),0);
});

test('逐条提醒可续接，未勾选只保留处理时间，重复回应不会改写历史',()=>{
  const session=model.start({mode:'deliver',goal:'目标',step:'步骤',success:'',items:[]});
  model.recordReminder(session,'timed',10);
  model.answerReminder(session,'私密选择',false,20);
  model.recordReminder(session,'activity',30);
  const resumed=model.restore(model.anchor(session,'已做','继续'));
  model.answerReminder(resumed,'相关，继续',true,40);
  model.answerReminder(resumed,'重复回应',true,50);
  const report=model.report(resumed,'');
  assert.deepEqual(report.reminderLog,[{reason:'timed',triggeredAt:10,answeredAt:20},
    {reason:'activity',triggeredAt:30,answeredAt:40,response:'相关，继续'}]);
  assert.doesNotMatch(JSON.stringify(report),/私密选择|重复回应/);
  assert.deepEqual(report.reminders,{timed:1,activity:1,answered:2});
  delete session.reminderLog;
  assert.deepEqual(model.restore(session).reminderLog,[]);
});

test('从系统设置返回只读复查；取消等待使迟到的授权失效，空标题及工作台读数可用',async()=>{
 const vm=require('node:vm'),fs=require('node:fs'),handlers={},winEvents={};
 const pane={innerHTML:'',insertAdjacentHTML(_position,html){this.innerHTML+=html;},querySelector:()=>null};
 const document={querySelector:()=>pane,getElementById:()=>null,hasFocus:()=>true,visibilityState:'visible',
   addEventListener:(name,fn)=>{handlers[name]=fn;}};
 let requests=0,checks=0,reads=0,reveals=0,resolvePermission;
 const bridge={requestPermission:async()=>{requests++;return {status:'denied'};},
   permissionStatus:()=>{checks++;return new Promise(r=>{resolvePermission=r;});},
   openRecordingSettings:async()=>({status:'ok'}),revealCurrentApp:async()=>{reveals++;return {status:'ok'};},
   sample:async()=>{reads++;return {status:'ok',app:'TraceAttention',title:''};}};
 const ctx=vm.createContext({window:{traceattention:bridge,addEventListener:(name,fn)=>{winEvents[name]=fn;}},
   document,AttentionSession:model,Date,localStorage:{getItem:()=>null},setInterval(){}});
 vm.runInContext(fs.readFileSync(require.resolve('../frontend/pages/attention/attention.js'),'utf8'),ctx);
 const run=code=>vm.runInContext(code,ctx);
 run("session=M.start({mode:'explore',goal:'a',step:'b',success:'',items:[]});goto('work');");
 const click=action=>handlers.click({target:{closest:()=>({dataset:{action}})}});
 await click('sampling');assert.equal(run('detectionState()'),'denied');assert.match(pane.innerHTML,/定位当前应用/);
 await click('reveal-app');assert.equal(reveals,1);
 let pending=winEvents.focus();await handlers.visibilitychange();assert.equal(checks,1);
 await click('cancel-retry');resolvePermission({status:'ok'});await pending;
 assert.equal(reads,0);assert.equal(run('detectionState()'),'off');
 await click('sampling');pending=winEvents.focus();resolvePermission({status:'pending'});await pending;
 assert.equal(run('detectionState()'),'waiting');assert.equal(reads,0);
 pending=winEvents.focus();resolvePermission({status:'ok'});await pending;
 assert.equal(reads,1);assert.equal(requests,2);assert.equal(run('session.activity.workbench'),1);
 assert.equal(run('detectionState()'),'sampling');
 await click('sampling');await winEvents.focus();assert.equal(reads,1);
 bridge.requestPermission=async()=>{throw Error('bridge unavailable');};
 await click('sampling');assert.equal(run('detectionState()'),'unavailable');assert.match(pane.innerHTML,/重新检测/);
});

test('自动续接仅保存任务结构；旧报告可复用步骤，复用轮次重置权限和进度',()=>{
  const original=model.start({...model.starters[1],items:[{group:'待整理',raw:'未确认的原始担忧'}]},100);
  const advanced=model.completeStep(original,original.queue[0]);
  advanced.recall='未选择保存的回忆';advanced.corrections.push('private window');
  advanced.activity.valid=12;advanced.settings={minutes:15,sustained:true};
  const snapshot=model.activeTask(advanced);
  assert.doesNotMatch(JSON.stringify(snapshot),/未确认|未选择|private|minutes|activity/);
  const resumed=model.recover(snapshot);
  assert.equal(resumed.started,100);assert.deepEqual(resumed.completed,advanced.completed);
  assert.equal(resumed.step,advanced.step);assert.deepEqual(resumed.queue,advanced.queue);
  const previous=model.report(advanced,'',200);
  const template=model.recentTasks({reports:[previous]})[0];
  const fresh=model.start({...template,items:[]},300);
  assert.equal(fresh.started,300);assert.equal(fresh.step,original.step);
  assert.deepEqual(fresh.queue,original.queue);assert.deepEqual(fresh.completed,[]);
  assert.deepEqual(fresh.settings,{minutes:0,sustained:false});assert.equal(fresh.activity.valid,0);
});

test('真正的活动提醒回应后仍在原任务、原轮次和原步骤，窗口恢复失败也能继续',async()=>{
  const vm=require('node:vm'),fs=require('node:fs'),handlers={},disk=new Map();
  const view={innerHTML:'',insertAdjacentHTML(_p,html){this.innerHTML+=html;}};
  const dom={querySelector:()=>view,getElementById:()=>null,addEventListener:(kind,fn)=>handlers[kind]=fn};
  let restores=0,hides=0;
  const storage={getItem:k=>disk.get(k),setItem:(k,v)=>disk.set(k,v)};
  const sandbox=vm.createContext({window:{traceattention:{hidePanel:()=>{hides++;},restoreTarget:async()=>{restores++;return {status:'unavailable'};}}},
    document:dom,localStorage:storage,AttentionSession:model,structuredClone,Date,setInterval(){}});
  const run=src=>vm.runInContext(src,sandbox);
  run(fs.readFileSync(require.resolve('../frontend/pages/attention/attention.js'),'utf8'));
  run("session=M.start({...M.starters[0],items:[]},123);goto('work');issueReminder('activity');goto('check');targetApp='Editor';");
  assert.match(view.innerHTML,/写一份初稿/);assert.match(view.innerHTML,/列出想表达的三个要点/);
  await handlers.click({target:{closest:()=>({dataset:{action:'refocus'}})}});
  assert.equal(restores,1);assert.equal(hides,0);assert.equal(run('screen'),'work');assert.equal(run('workPage'),'current');
  assert.equal(run('session.started'),123);assert.equal(run('session.reminders.answered'),1);
  const saved=model.read(storage);assert.equal(saved.active.step,model.starters[0].step);
  assert.deepEqual(saved.active.queue,model.starters[0].queue);
});

test('持续切换满一分钟才锁定切换前窗口；等待期间其他窗口不会替换，明确点击后才切回',async()=>{
  const vm=require('node:vm'),fs=require('node:fs'),handlers={},disk=new Map();
  const view={innerHTML:'',insertAdjacentHTML(_p,html){this.innerHTML+=html;}};
  const dom={querySelector:()=>view,getElementById:()=>null,hasFocus:()=>false,
    addEventListener:(kind,fn)=>handlers[kind]=fn};
  let now=10000,app='Editor',token='before-switch';
  const calls=[];
  const traceattention={hidePanel:()=>calls.push(['hide']),sample:async()=>({status:'ok',app,title:app+' private',targetToken:token}),
    lockSwitchOrigin:async id=>{calls.push(['lock',id]);return {status:'ok'};},
    restoreTarget:async id=>{calls.push(['restore',id]);return {status:'ok'};},
    clearSwitchOrigin:async id=>calls.push(['release',id])};
  const storage={getItem:k=>disk.get(k),setItem:(k,v)=>disk.set(k,v)};
  const sandbox=vm.createContext({window:{traceattention},document:dom,localStorage:storage,
    AttentionSession:model,structuredClone,Date:class extends Date{static now(){return now;}},setInterval(){}});
  const run=src=>vm.runInContext(src,sandbox);
  run(fs.readFileSync(require.resolve('../frontend/pages/attention/attention.js'),'utf8'));
  run("session=M.start({...M.starters[0],items:[]},123);session.settings.sustained=true;goto('work');startReads()");
  await run('poll()');
  app='Browser';token='after-switch';
  for(let i=0;i<6;i++){now+=10000;await run('poll()');}
  assert.deepEqual(calls,[]);
  now+=10000;await run('poll()');
  assert.deepEqual(calls,[['lock','before-switch']]);
  now+=31*60000;app='Mail';token='unrelated';await run('poll()');
  run("goto('check')");
  assert.match(view.innerHTML,/切回刚才的 Editor/);
  await handlers.click({target:{closest:()=>({dataset:{action:'refocus'}})}});
  assert.deepEqual(calls,[['lock','before-switch'],['restore','before-switch'],['hide'],['release','before-switch']]);
  assert.equal(run('reminderOrigin'),null);
  assert.equal(run('screen'),'work');
  assert.doesNotMatch([...disk.values()].join(''),/Editor|Browser|private|before-switch/);
  let finishRestore;
  traceattention.restoreTarget=()=>new Promise(resolve=>{finishRestore=resolve;});
  run("targetApp='Editor';goto('check')");
  const returning=handlers.click({target:{closest:()=>({dataset:{action:'refocus'}})}});
  run("goto('pause');goto('work')");
  finishRestore({status:'ok'});await returning;
  assert.equal(calls.filter(([kind])=>kind==='hide').length,1);
});
