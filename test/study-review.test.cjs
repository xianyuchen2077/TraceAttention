'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createScreenMemory}=require('../backend/services/focus/api/screen-memory.cjs');
const {createScreenVision}=require('../backend/services/focus/api/screen-vision.cjs');
const started=1797447600000;
const config={endpoint:'https://vision.example.test',protocol:'openai',model:'fixture',key:'test-private-key'};
function sample(t){
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'trace-review-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const journal=createScreenMemory(folder);
  let count=0;
  function add(summary,assessment='aligned'){
    journal.append({started,goal:'测试目标',step:'内部步骤',at:started+60000*(count++),summary,assessment});
  }
  return {folder,journal,add,read:()=>journal.read(started),file:path.join(folder,'review-'+started+'.md')};
}
test('连续出现与隔页再现分开计数，无关画面和不可确认画面不算回看',t=>{
  const {read,add}=sample(t);
  add('私人邮件','off_task');add('未知','uncertain');
  assert.equal(read().review,null);
  add('第 64 页，泡茶');add('第64页 Plan 0','mixed');add('无','uncertain');add('第 64 页');
  let review=read().review;
  assert.equal(review.samples.length,3);
  assert.deepEqual(review.repeats.map(x=>[x.topic,x.count,x.returns]),[['第64页',3,0]]);
  add('第65页，时序');add('第 64 页，泡茶');
  review=read().review;
  assert.equal(review.repeats[0].returns,1);
  assert.match(review.overview,/64.*65/);
  assert.equal(review.question,'');
  assert.doesNotMatch(JSON.stringify(review),/私人邮件|已掌握|不会|分心/);
  assert.deepEqual(review.steps,[]);
});
test('同一主题可按文字聚合，自动复盘只取最后 20 条可用摘要',t=>{
  const {read,add}=sample(t);
  for(let i=0;i<22;i++)add('层次任务分析');
  add('https://private.example');
  const {samples,repeats}=read().review;
  assert.equal(samples.length,20);assert.deepEqual(samples.at(-1),{id:20,text:'层次任务分析'});
  assert.deepEqual(repeats.map(x=>[x.topic,x.count,x.returns]),[['层次任务分析',22,0]]);
});
test('复盘另存 Markdown，可离线还原编辑，原始记录不变，过期草稿不能覆盖',t=>{
  const {read,add,journal,folder,file}=sample(t);
  add('第 64 页，泡茶');add('第 64 页，泡茶');
  const original=fs.readFileSync(path.join(folder,'study-'+started+'.md'));
  const {review}=read();
  const input={started,digest:review.digest,version:null,overview:review.overview,question:'如何拆解这项任务？',
    note:'还要检查顺序\n# 标题',steps:['回忆 Plan 0','核对课件']};
  assert.equal(journal.saveReview({...input,steps:['   ']}).status,'invalid_input');
  assert.equal(journal.saveReview(input).status,'ok');
  const text=fs.readFileSync(file,'utf8');
  assert.match(text,/## 本轮成果与收获/);
  assert.match(text,/## 下次同类任务的行动方案/);
  assert.match(text,/第64页/);assert.match(text,/回忆 Plan 0/);assert.doesNotMatch(text,/\n# 标题/);
  const restored=createScreenMemory(folder).read(started).savedReview;
  assert.deepEqual(restored.steps,input.steps);
  assert.match(restored.note,/检查顺序/);
  assert.equal(restored.stale,false);
  assert.equal(journal.saveReview(input).status,'changed');
  assert.equal(journal.saveReview({...input,version:restored.version,note:'改过'}).status,'ok');
  assert.equal(read().savedReview.note,'改过');
  assert.deepEqual(fs.readFileSync(path.join(folder,'study-'+started+'.md')),original);
  assert.deepEqual(journal.list(),[started]);
  add('第65页');
  assert(read().savedReview.stale);
  assert.equal(journal.saveReview({...input,version:read().savedReview.version}).status,'changed');
  assert.equal(journal.saveReview({...input,started:'../outside'}).status,'invalid_task');
});
test('已存在的非本应用文档不被覆盖，也不妨碍读取时间线',t=>{
  const {journal,file,read,add}=sample(t);add('第64页');
  fs.writeFileSync(file,'个人笔记');
  const {review,entries}=read();assert.equal(entries.length,1);
  assert.notEqual(journal.saveReview({...review,started,version:null,note:''}).status,'ok');
  assert.equal(fs.readFileSync(file,'utf8'),'个人笔记');
});
const ai={overview:'泡茶过程中的任务分解',question:'如何安排泡茶的顺序？',steps:['画出泡茶步骤','对照原图'],refs:[1]};
for(const protocol of ['openai','anthropic'])test(protocol+' 复盘只发送编号和摘要，验证引用并隔离屏幕分析',async t=>{
  const {journal,add,read}=sample(t);
  add('聊天','off_task');add('第 64 页，泡茶');
  let answer=ai,calls=0,content;
  const vision=createScreenVision({},{memory:journal,request:async({body})=>{
    calls++;content=body.messages.at(-1).content;
    const text=JSON.stringify(answer);
    return {statusCode:200,data:protocol==='openai'?{choices:[{message:{content:text}}]}:{content:[{type:'text',text}]}};
  }});
  const {review}=read(),args={started,digest:review.digest,other:'个人笔记'};
  assert.equal((await vision.review(args)).status,'unconfigured');
  vision.configure({...config,protocol});
  assert.equal((await vision.review({...args,digest:'old'})).status,'changed');
  assert.equal(calls,0);
  const result=await vision.review(args);assert.equal(result.status,'ok');
  assert.deepEqual(result.draft,ai);
  assert.deepEqual(JSON.parse(content),review.samples);assert.equal(calls,1);
  assert.doesNotMatch(content,/目标|聊天|步骤|笔记|image|base64|private-key/);
  assert.equal(vision.status().verification,undefined);assert.equal(vision.status().active,false);
  for(const bad of [{refs:[2]},{refs:[]},{overview:'token: fake'},{question:config.key},{steps:['']},{question:'已经完全掌握。'},{overview:'第 88 页'}]){
    answer={...ai,...bad};
    assert.equal((await vision.review(args)).status,'invalid_response');
  }
  assert.equal(read().savedReview,null);
});
test('更换配置、超时或档案变化会丢弃进行中的请求，保留本地草稿',async t=>{
  const {journal,add,read}=sample(t);add('泡茶');
  let resolve;
  const vision=createScreenVision({},{memory:journal,timeoutMs:50,request:()=>new Promise(r=>{resolve=r})});
  const args={started,digest:read().review.digest};
  vision.configure(config);
  const pending=vision.review(args);
  assert.equal((await vision.review(args)).status,'busy');
  vision.clear();assert.equal((await pending).status,'config_changed');
  vision.configure(config);assert.equal((await vision.review(args)).status,'unavailable');
  const next=vision.review(args);add('新观察');
  resolve({statusCode:200,data:{choices:[{message:{content:JSON.stringify(ai)}}]}});
  assert.equal((await next).status,'changed');
  assert.equal(read().review.overview,'泡茶 → 新观察');
  assert.deepEqual(read().review.steps,[]);
});

test('开发任务的回顾问题和同类任务方案共用一次请求，未发送本地私密字段',async t=>{
  const {journal,add,read}=sample(t);
  add('对照服务商文档核对模型名称');add('验证接口响应和错误提示');
  const model={overview:'核对模型配置并验证调用',question:'你验证了哪些配置，哪种排查方法下次还可以用？',
    steps:['先核对接口文档的模型标识','使用最小样例测试响应','核对错误提示是否能指出原因'],refs:[1,2]};
  const calls=[];
  const service=createScreenVision({},{memory:journal,request:async({body})=>{
    calls.push(body);return {statusCode:200,data:{choices:[{message:{content:JSON.stringify(model)}}]}};
  }});
  service.configure(config);
  const result=await service.review({started,digest:read().review.digest});
  assert.deepEqual(result.draft,model);assert.equal(calls.length,1);
  const [instruction,input]=calls[0].messages;
  assert.match(instruction.content,/收获/);assert.match(instruction.content,/同类任务/);
  assert.deepEqual(JSON.parse(input.content),read().review.samples);
});

test('旧版已保存的复盘仍可读档',()=>{
  const {parseReview}=require('../backend/services/focus/api/study-review.cjs');
  const file=path.join(__dirname,'../docs/examples/review-1797400800000.md');
  const saved=parseReview(fs.readFileSync(file,'utf8'),'');
  assert.ok(saved.question && saved.overview && saved.steps.length);
});
test('长记录只概括最近 100 条，既能接受正常换行转换，又不会覆盖外部笔记',t=>{
  const {folder,file,journal,add,read}=sample(t);
  add('很久前');
  const source=path.join(folder,'study-'+started+'.md');
  const row=fs.readFileSync(source,'utf8').trimEnd().split('\n').at(-1).replace('很久前','第 64 页');
  fs.appendFileSync(source,(row+'\n').repeat(105));
  const doc=read();
  assert(doc.truncated);assert.equal(doc.review.count,100);
  assert.doesNotMatch(doc.review.overview,/很久前/);
  const input={started,digest:doc.review.digest,version:null,note:'核对第二章',
    overview:'## 自测问题',question:'还有哪些步骤？',steps:['检查步骤编号']};
  const saved=journal.saveReview(input);
  assert.equal(saved.status,'ok');
  fs.writeFileSync(file,fs.readFileSync(file,'utf8').replace(/\n/g,'\r\n'));
  const reopened=read().savedReview;
  assert.equal(reopened.question,input.question);
  fs.appendFileSync(file,'补充个人记录');
  assert.equal(read().reviewBlocked,true);
  assert.equal(journal.saveReview({...input,version:reopened.version}).status,'protected');
  assert.match(fs.readFileSync(file,'utf8'),/补充个人记录/);
});
test('不把模型对学习能力的断言当作观察结论',()=>{
  const {parseDraft}=require('../backend/services/focus/api/study-review.cjs');
  for(const claim of ['你没有掌握泡茶顺序','你反复走神','你已学会了任务分析']){
    assert.equal(parseDraft(JSON.stringify({...ai,overview:claim}),[{id:1,text:'第64页，泡茶'}]),null);
  }
});

test('10 秒采样时，同一分钟内回看同一页可以区分两次时间',t=>{
  const {journal,read}=sample(t);
  for(const offset of [10000,20000]){
    journal.append({started,goal:'复习',step:'翻页',at:started+offset,summary:'第 64 页',assessment:'aligned'});
  }
  const doc=read();
  assert.deepEqual(doc.review.repeats[0].times,doc.entries.map(item=>item.at.slice(11,19)));
});
