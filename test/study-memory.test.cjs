'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createScreenVision}=require('../backend/services/focus/api/screen-vision.cjs');
const {createAttentionVision}=require('../frontend/pages/attention/vision-ui.js');
const task={started:1797447600000,goal:'复习任务分析',step:'看 HTA 案例',memory:true};
const config={endpoint:'https://vision.example.test',protocol:'openai',model:'fixture',key:'test-private-key'};
function directory(t){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'study-journal-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  return folder;
}
function disk(folder){
  return require('../backend/services/focus/api/screen-memory.cjs').createScreenMemory(folder);
}
function setup(memory,protocol='openai'){
  let now=task.started,answer,body;
  const vision=createScreenVision({desktopCapturer:{getSources:async()=>[{display_id:'1',thumbnail:{
    isEmpty:()=>false,toJPEG:()=>Buffer.from('screenshot fixture')
  }}]}},{platform:'win32',getDisplay:()=>({id:1}),now:()=>now,memory,request:async input=>{
    body=input.body;
    const reply=await answer;
    return {statusCode:200,data:protocol==='openai'?{choices:[{message:{content:reply}}]}:{content:[{type:'text',text:reply}]}};
  }});
  vision.configure({...config,protocol});
  return {vision,send(value,progress){now+=60000;answer=value;return vision.analyze(progress)},body:()=>body};
}
test('同一轮逐条写 Markdown，重新打开可读取，跳转步骤不串档',async t=>{
  const folder=directory(t),x=setup(disk(folder));
  assert.equal(x.vision.start(task).status,'ok');
  const reply=await x.send('{"assessment":"aligned","summary":"第64页：泡茶任务的 Plan 0"}');
  assert.equal(reply.memory,'saved');
  assert.match(x.body().messages[0].content,/summary/);
  assert.deepEqual(JSON.parse(x.body().messages[1].content[0].text),{goal:task.goal,step:task.step});
  const next={started:task.started,step:'复述分解过程'};
  await x.send('{"assessment":"mixed","summary":"笔记中整理层级"}',next);
  assert.equal(JSON.parse(x.body().messages[1].content[0].text).step,next.step);
  x.vision.stop();
  const again=disk(folder),doc=await again.read(task.started);
  assert.equal(doc.goal,task.goal);assert.equal(doc.entries.length,2);
  assert.equal(doc.entries[0].summary,'第64页：泡茶任务的 Plan 0');
  assert.equal(doc.entries[1].step,next.step);
  assert.deepEqual(await again.list(),[task.started]);
  const files=fs.readdirSync(folder);assert.equal(files.length,1);assert.match(files[0],/\.md$/);
  const raw=fs.readFileSync(path.join(folder,files[0]),'utf8');
  assert.match(raw,/^# .*注意力回顾/);assert.match(raw,/第64页/);
  assert.doesNotMatch(raw,/screenshot fixture|test-private-key|image\/jpeg|vision\.example|data:|base64/);
  fs.writeFileSync(path.join(folder,files[0]),raw.replace(/^# 注意力回顾/,'# 学习记忆'));
  const legacy=disk(folder).read(task.started);
  assert.equal(legacy.goal,doc.goal);
  assert.deepEqual(legacy.entries,doc.entries);
});
test('无关内容和不可确认画面只留分类，超长、敏感或结构异常的摘要不写入',async t=>{
  const folder=directory(t),journal=disk(folder),x=setup(journal,'anthropic');
  x.vision.start(task);
  for(const [assessment,summary] of [['off_task','私聊内容'],['uncertain','未确认'],['mixed','https://private.test'],['aligned','test-private-key'],['aligned','x'.repeat(600)]]){
    const result=await x.send(JSON.stringify({assessment,summary}));
    assert.equal(result.assessment,assessment);
  }
  const doc=await journal.read(task.started);
  assert.equal(doc.entries.length,5);
  assert.doesNotMatch(JSON.stringify(doc),/私聊内容|未确认|private|xxxxx/);
  assert.equal((await x.send('plain private text')).status,'invalid_response');
  assert.equal((await journal.read(task.started)).entries.length,5);
});
test('未授权记忆时沿用单分类，写入失败可见且不假报服务错误',async()=>{
  let writes=0;const x=setup({append(){writes++;throw Error('disk full')}});
  x.vision.start({...task,memory:false});
  assert.deepEqual(await x.send('aligned'),{status:'ok',assessment:'aligned'});
  assert.equal(writes,0);
  x.vision.start(task);
  const result=await x.send('aligned');
  assert.equal(writes,1);assert.equal(result.memory,'failed');
  assert.equal(result.assessment,'aligned');assert.equal(x.vision.status().verification,'ok');
});
test('停止、取消帧和跨任务的旧请求不会写入',async()=>{
  let writes=0;const x=setup({append(){writes++}});
  x.vision.start(task);
  assert.equal((await x.send('aligned',{started:task.started+1,step:'别的任务'})).status,'invalid_task');
  for(const cancel of ['cancelFrame','stop']){
    let done;const p=x.send(new Promise(r=>{done=r}));
    await new Promise(r=>setImmediate(r));x.vision[cancel]();done('aligned');
    assert.ok(['panel_open','inactive'].includes((await p).status));
  }
  assert.equal(writes,0);
});
test('按时间间隔采样，面板打开时不发，跨步骤携带正确的任务标识',async()=>{
  let now=0,started;const calls=[];
  const bridge={visionStatus:async()=>({configured:true,revision:2,displayId:'d'}),
    visionStart:async a=>{started=a;return {status:'ok'}},visionConfigure(){},visionClear(){},visionStop(){},
    visionAnalyze:async p=>{calls.push(p);return {status:'ok',assessment:'aligned',memory:'saved',summary:'第 64 页'}}};
  const ui=createAttentionVision(bridge,{clock:()=>now,result(){},changed(){},remind(){}});
  await ui.load();await ui.start(task,true,{memory:true,minutes:3});
  assert.equal(started.started,task.started);
  now=179999;await ui.tick(false,task);now++;await ui.tick(true,task);assert.equal(calls.length,0);
  await ui.tick(false,task);await ui.tick(false,task);
  assert.deepEqual(calls,[{started:task.started,step:task.step}]);assert.match(ui.state().message,/已记入/);
  now+=180000;await ui.tick(false,{...task,step:'写笔记'});
  assert.equal(calls[1].step,'写笔记');
  now+=180000;await ui.tick(false,{...task,started:777});assert.equal(calls.length,2);
  assert.equal(ui.state().active,false);
});
test('两轮文件独立，路径受限，读档只取末尾，内容不能插入新行或链接',async t=>{
  const folder=directory(t),journal=disk(folder);
  for(const started of [task.started,task.started+100]){
    await journal.append({...task,started,step:'表格 | \n 第一步',assessment:'aligned',summary:'第 64 页',at:started});
  }
  assert.deepEqual(await journal.list(),[task.started+100,task.started]);
  assert.equal((await journal.read(task.started)).entries.length,1);
  assert.equal((await journal.read('../outside')).status,'invalid_task');
  assert.equal((await journal.read(task.started+1)).status,'empty');
  const file=path.join(folder,fs.readdirSync(folder).sort()[0]);
  const line=fs.readFileSync(file,'utf8').trimEnd().split('\n').at(-1);
  fs.appendFileSync(file,(line+'\n').repeat(4000));
  const last=await journal.read(task.started);assert(last.truncated);assert(last.entries.length>0 && last.entries.length<=100);
});
test('本轮授权在完成与核对时暂挂，休息、结束和单步模式必须停止',()=>{
  const vm=require('node:vm'),view={innerHTML:'',insertAdjacentHTML(){}};
  const document={getElementById:()=>null,addEventListener(){},querySelector:()=>view,hasFocus:()=>false};
  let id=task.started,stops=0;
  const ctx=vm.createContext({document,window:{addEventListener(){}},Date,structuredClone,setInterval(){},
    AttentionSession:require('../frontend/pages/attention/session.js'),localStorage:{getItem:()=>null,setItem(){}},
    createAttentionVision:()=>({state:()=>({active:true,memoryId:id,minutes:1}),stop:()=>{stops++}})});
  const run=src=>vm.runInContext(src,ctx);
  run(fs.readFileSync(require.resolve('../frontend/pages/attention/attention.js'),'utf8'));
  run('session=M.start({...M.starters[0],items:[]},'+id+');goto("work");goto("complete");goto("work");goto("check");goto("work")');
  assert.equal(stops,0);
  run('goto("pause")');assert.equal(stops,1);
  run('goto("work");goto("complete");goto("end")');assert.equal(stops,2);
  id=null;run('goto("work");goto("check")');assert.equal(stops,3);
});
