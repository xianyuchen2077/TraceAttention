'use strict';
const test=require('node:test');
const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict');
const dir='../frontend/pages/attention/';
const M=require(dir+'session.js');
const code=fs.readFileSync(require.resolve(dir+'attention.js'),'utf8');
function ui(storage,accept=false,bridge){
 const events={}, vals={}, dialogs=[], view={innerHTML:'',insertAdjacentHTML(p,v){this.innerHTML+=v}}, notice={};
 const document={querySelector:s=>s==='#notice'?notice:view,getElementById:k=>Object.hasOwn(vals,k)?{value:vals[k],checked:vals[k]===true}:null,
  hasFocus:()=>false,addEventListener:(n,cb)=>{events[n]=cb}};
 const window={traceattention:bridge,confirm:text=>{dialogs.push(text);return accept;}};
 const ctx=vm.createContext({window,document,localStorage:storage,Date,AttentionSession:M,RhythmChart:{hint:()=>""},setInterval(){},structuredClone});
 const run=(s)=>vm.runInContext(s,ctx);
 run(code);
 return {run,view,notice,dialogs,click:async (action,fields={})=>{
  for(const k in vals)delete vals[k];Object.assign(vals,fields);
  await events.click({target:{closest:()=>({dataset:{action}})}});
  if(notice.textContent)throw new Error(notice.textContent);
 }};
}
const mem=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)}};
const writing=M.start({...M.starters[0],items:[]},101),reading=M.start({...M.starters[1],items:[]},202);
const old=M.anchor(writing,'已确定方向',writing.step,111);
const fresh=()=>{const data=mem();M.write(data,{anchor:old});return data};
const prepare=(u)=>u.run('session=M.start({...M.starters[1],items:[]},202);goto("work");goto("pause")');

const begin=u=>u.run('session=M.start({...M.starters[0],items:[]},101);goto("work")');
test('计划认证失败引导设置，错误格式保留描述，返回后不再应用迟到的计划',async()=>{
  let opened=0,respond,reply={status:'auth_error'};
  const bridge={visionStatus:async()=>({configured:true,revision:3}),
    openApi:async()=>{opened++;return {status:'ok'};},
    generatePlan:async input=>{
      assert.equal(input.description,'做实验报告');
      assert.equal(input.expectedRevision,3);
      return reply;
    }};
  const s=mem(),u=ui(s,false,bridge);
  const submit={},editor={value:'做实验报告',focus(){}},message={},raw={};
  const dom=u.run('document'),get=dom.getElementById;
  dom.getElementById=id=>({'plan-description':editor,'plan-status':message,raw})[id] || get(id);
  u.view.querySelector=()=>submit;
  await u.click('assist-plan');assert.equal(opened,0);
  await u.click('generate-plan');assert.equal(opened,1);
  reply={status:'invalid_response'};
  await u.click('generate-plan');assert.equal(opened,1);
  assert.match(message.textContent,/返回格式/);
  assert.equal(editor.readOnly,false);assert.equal(submit.disabled,false);
  reply=new Promise(resolve=>{respond=resolve;});
  const pending=u.click('generate-plan');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(submit.disabled,true);
  await u.click('cancel-plan');
  respond({status:'ok',draft:writing});await pending;
  assert.equal(u.run('screen'),'inbox');assert.equal(raw.value,'做实验报告');
  assert.equal(u.run('draft'),null);assert.equal(M.read(s).active,null);
});
test('新任务默认勾选窗口检测和切换提醒，定时仅手动，编辑步骤保留本轮选择',async()=>{
  const u=ui(mem());
  u.run('draft={...M.starters[0],items:[]};goto("setup")');
  const checked=id=>new RegExp('id="'+id+'"[^>]*checked').test(u.view.innerHTML);
  assert.ok(checked('enable-sampling') && checked('sustained'));
  assert.match(u.view.innerHTML,/默认开启/);
  assert.match(u.view.innerHTML,/value="0" selected>仅手动/);
  assert.equal(u.run('sampling'),false);
  await u.click('return-plan',{'enable-sampling':false,sustained:false,frequency:'5'});
  await u.click('setup');
  assert.ok(!checked('enable-sampling') && !checked('sustained'));
  assert.doesNotMatch(u.view.innerHTML,/默认开启/);
  assert.match(u.view.innerHTML,/value="5" selected/);
  await u.click('start',{'enable-sampling':false,sustained:false,frequency:'5'});
  assert.equal(u.run('sampling'),false);
  assert.equal(u.run('session.settings.sustained'),false);
});
test('每次新检查都默认加入回顾，取消勾选只影响当次回应',async()=>{
  const u=ui(mem());
  begin(u);
  await u.click('check');
  assert.match(u.view.innerHTML,/id="keep-check"[^>]*checked/);
  await u.click('continuing',{'keep-check':false});
  assert.equal(u.run('session.checks.length'),0);
  await u.click('check');
  assert.match(u.view.innerHTML,/id="keep-check"[^>]*checked/);
});
test('自定义检查可取消，拒绝空白，勾选后原文进入回顾并按纯文本展示',async()=>{
  const s=mem(),u=ui(s);
  begin(u);await u.click('check');
  assert.match(u.view.innerHTML,/data-action="custom-check"/);
  await u.click('custom-check');
  assert.match(u.view.innerHTML,/id="custom-response"/);
  await assert.rejects(u.click('custom',{'custom-response':'  '}),/请填写/);
  await u.click('cancel-custom');
  assert.equal(u.run('screen'),'check');
  assert.equal(u.run('session.checks.length'),0);
  await u.click('custom-check');
  await u.click('custom',{'custom-response':'  核对 <图表>  ','keep-check':true});
  assert.equal(u.run('session.step'),writing.step);
  assert.equal(u.run('screen'),'work');
  await u.click('work-menu');await u.click('end');await u.click('save-report');
  assert.deepEqual(M.read(s).reports[0].checks,['核对 <图表>']);
  await u.click('reports');
  assert.match(u.view.innerHTML,/核对 &lt;图表&gt;/);
});
test('自动提醒仅提交一次自定义回应，测试日志不收录正文，未勾选不保存内容',async()=>{
  for(const reason of ['timed','activity','visual'])for(const keep of [false,true]){
    const logs=[],u=ui(mem(),false,{researchEvent:(_,row)=>logs.push(row)});
    begin(u);u.run('testSession={id:"test"};issueReminder("'+reason+'")');
    await u.click('check');await u.click('custom-check');await u.click('cancel-custom');
    assert.equal(u.run('reminder'),reason);
    assert.equal(u.run('session.reminders.answered'),0);
    await u.click('custom-check');
    await u.click('custom',{'custom-response':'在核对另一份资料','keep-check':keep});
    assert.equal(u.run('session.reminders.answered'),1);
    assert.equal(u.run('session.reminderLog[0].response'),keep?'在核对另一份资料':undefined);
    assert.equal(u.run('session.checks.length'),keep?1:0);
    assert.equal(u.run('reminder'),null);
    const answers=logs.filter(row=>row.event==='response');
    assert.equal(answers.length,1);
    assert.equal(answers[0].response,keep?'custom':undefined);
    assert.doesNotMatch(JSON.stringify(logs),/另一份资料/);
  }
});
test('更多操作按用途分组，三种模式各自保留可用操作和简短提示', async()=>{
  for(const [index,extra] of ['work-progress','recall',null].entries()){
    const u=ui(mem());
    u.run('session=M.start({...M.starters['+index+'],items:[]},101);goto("work")');
    await u.click('work-menu');
    const html=u.view.innerHTML;
    const actions=s=>Array.from(s.matchAll(/data-action="([^"]+)"/g),m=>m[1]).filter(id=>id!=='check');
    const groups=Array.from(html.matchAll(/<section[^>]*>(.*?)<\/section>/gs),m=>actions(m[1]));
    assert.deepEqual(groups,[
      ['edit','work-branches',...(extra?[extra]:[])],
      ['work-samples','work-timer','work-history'],['pause','end']
    ]);
    assert.equal(actions(html).length,extra?9:8);
    for(const id of actions(html)){
      assert.ok(html.includes('aria-describedby="tip-'+id+'"'),id);
      assert.match(html,new RegExp('id="tip-'+id+'" role="tooltip">[^<]{4,26}<'));
    }
    await u.click('work-current');
    assert.match(u.view.innerHTML,/完成这步/);
    assert.equal(u.run('session.started'),101);
  }
});
test('未启用 AI 时也能记录任务暂停、续接、完成和撤销，日志不带任务原文',async()=>{
  const logs=[],s=mem(),u=ui(s,false,{researchEvent:(_,row)=>logs.push(row)});
  u.run('testSession={id:"session"}');
  begin(u);
  await u.click('pause');await u.click('save-anchor',{next:'第二天再写'});
  await u.click('load');await u.click('resume',{next:'第二天再写'});
  await u.click('complete');await u.click('next',{next:writing.queue[0]});
  await u.click('undo-step');
  assert.deepEqual(logs.map(row=>row.event),['task_pause','task_resume','step_done','step_undo']);
  assert(logs.every(row=>row.round===101));
  assert.doesNotMatch(JSON.stringify(logs),/第二天|初稿/);
});
test('准备页能查看完整计划、返回重选，最近任务说明会新开一轮',async()=>{
  const s=mem();M.write(s,{recent:[M.starters[0]]});const u=ui(s);
  assert.match(u.view.innerHTML,/新一轮.*完成交付.*列出想表达/);
  u.run('draft={...M.starters[0],items:[]};goto("setup")');
  assert.match(u.view.innerHTML,/通读并修改/);assert.match(u.view.innerHTML,/data-action="home"/);
  await u.click('home');assert.equal(M.read(s).active,null);
});
test('续接与已有步骤重名，明确选中后只消耗一次，前面未完成的列为跳过',async()=>{
  const s=fresh(),u=ui(s);await u.click('load');await u.click('resume',{next:' 写出第一段 ',previous:'进度'});
  assert.equal(M.read(s).active,null);assert.match(u.view.innerHTML,/第 2 步/);
  await u.click('jump-0');const x=M.read(s).active;
  assert.equal(x.step,'写出第一段');assert.deepEqual(x.queue,['通读并修改']);assert.deepEqual(x.skipped,[writing.step]);
  await u.click('complete');await u.click('next',{next:x.queue[0]});
  assert.equal(M.read(s).active.step,'通读并修改');
});
test('保存时也处理同名步骤，可明确选择保留两次',async()=>{
  const s=mem(),u=ui(s);begin(u);await u.click('pause');await u.click('save-anchor',{next:writing.queue[0]});
  assert.match(u.view.innerHTML,/保留为独立步骤/);await u.click('separate-step');
  const v=ui(s);await v.click('load');await v.click('resume',{next:writing.queue[0]});
  assert.deepEqual(M.read(s).active.queue,writing.queue);
});
test('稍后再说丢弃临时输入，空值也不写入，确认才校验',async()=>{
  const s=fresh();const u=ui(s);await u.click('load');
  await assert.rejects(u.click('resume',{next:' '}),/第一步/);
  await u.click('defer',{previous:'改过',next:'临时输入'});assert.deepEqual(M.read(s).anchor,old);
  await u.click('load');await u.click('defer',{next:''});assert.deepEqual(M.read(s).anchor,old);
});
test('改写要先选择，插入保留原计划，替换可重启后撤销',async()=>{
  for(const action of ['insert-step','replace-step']){
    const s=mem();let u=ui(s);begin(u);await u.click('complete');await u.click('next',{next:'补文献'});
    assert.equal(M.read(s).active.step,writing.step);assert.match(u.view.innerHTML,/插入.*替换/s);
    await u.click(action);const x=M.read(s).active;
    assert.equal(x.step,'补文献');assert.deepEqual(x.queue,action==='insert-step'?writing.queue:writing.queue.slice(1));
    u=ui(s);await u.click('resume-active');await u.click('undo-step');
    assert.equal(M.read(s).active.step,writing.queue[0]);assert.deepEqual(M.read(s).active.queue,writing.queue.slice(1));
    assert.match(u.view.innerHTML,/第 2 \/ 3 步/);
  }
});

test('改写后直接结束时保留输入，回顾中展示下次行动与实际未完成项',async()=>{
  const s=mem(),u=ui(s);begin(u);await u.click('complete');
  await u.click('finish-step',{next:'补文献'});
  assert.match(u.view.innerHTML,/插入.*替换/s);await u.click('insert-step');
  assert.match(u.view.innerHTML,/待做 3/);assert.match(u.view.innerHTML,/value="补文献"/);
  await u.click('save-report',{followup:'补文献'});
  assert.deepEqual(M.read(s).reports[0].remaining,['补文献',...writing.queue]);
});
test('续接带回离开前的进展，能在任务卡及回顾看到',async()=>{
  const s=fresh(),u=ui(s);await u.click('load');
  await u.click('resume',{previous:'读到第 64 页',next:writing.step});
  assert.match(u.view.innerHTML,/读到第 64 页/);
  await u.click('complete');await u.click('next',{next:writing.queue[0]});
  await u.click('end');await u.click('save-report');
  assert.equal(M.read(s).reports[0].pauseNote,'读到第 64 页');
});
test('重复名字的候选按位置区分，跳过与插入可以组合',()=>{
  const base=M.start({...M.starters[0],items:[],queue:['校对','补图','校对','提交']});
  assert.deepEqual(M.anchorMatches(base,'校对'),[0,2]);
  const jumped=M.anchor(base,'','校对',1,2);
  assert.deepEqual(jumped.skipped,[base.step,'校对','补图']);
  assert.deepEqual(jumped.queue,['提交']);
  const inserted=M.completeStep(base,'编辑',1,'insert');
  assert.deepEqual(inserted.skipped,['校对']);assert.deepEqual(inserted.queue,['补图','校对','提交']);
  assert.throws(()=>M.completeStep(base,'编辑',1),/插入或替换/);
});
test('跨任务覆盖有具名预览，取消保留草稿，替换后能找回上一个返回点',async()=>{
  const s=fresh(),u=ui(s);prepare(u);const values={previous:'第64页',next:reading.step};
  await u.click('save-anchor',values);assert.match(u.view.innerHTML,/写一份初稿/);assert.match(u.view.innerHTML,/读一段材料/);
  await u.click('cancel-anchor');assert.match(u.view.innerHTML,/第64页/);assert.deepEqual(M.read(s).anchor,old);
  await u.click('save-anchor',values);await u.click('replace-anchor');assert.equal(M.read(s).anchor.goal,reading.goal);
  const v=ui(s);await v.click('restore-backup');assert.deepEqual(M.read(s).anchor,old);
  assert.equal(M.read(s).backup.previous,'第64页');
});
test('提前结束包含未完成的当前步，完成并结束不重复计数，回退再保存正确',async()=>{
  const s=mem(),u=ui(s);begin(u);await u.click('complete');await u.click('finish-step');
  assert.match(u.view.innerHTML,/待做 2/);await u.click('back');await u.click('end');
  assert.match(u.view.innerHTML,/待做 3/);await u.click('save-report',{notes:'想法',followup:'从这继续'});
  const r=M.read(s).reports[0];assert.deepEqual(r.remaining,[writing.step,...writing.queue]);assert.equal(r.followup,'从这继续');
  const done=M.report(M.completeStep(writing,''),'');assert.deepEqual(done.remaining,writing.queue);
});
test('提醒明确给出触发原因，纠正只按选择保留',async()=>{
  for(const keep of [false,true]){
    const s=mem(),u=ui(s);begin(u);u.run('issueReminder("visual");goto("check")');
    assert.match(u.view.innerHTML,/连续两次/);assert.match(u.view.innerHTML,/判断有误/);
    await u.click('misclassified',{'keep-check':keep});await u.click('end');await u.click('save-report');
    const r=M.read(s).reports[0];assert.equal(r.reminders.answered,1);assert.equal(JSON.stringify(r).includes('判断有误'),keep);
  }
});

test('旧返回点能恢复，备用进度、个人标记和任务计划能一起保留',()=>{
  const s=mem(),x=M.start({...M.starters[1],items:[]},990);
  const legacy=structuredClone(old);delete legacy.rhythm;delete legacy.changes;
  M.write(s,{backup:legacy});
  M.rhythm.observe(x,'explore',1000);
  M.rhythm.mark(x.rhythm[0],'exploring');
  const y=M.anchor(x,'第64页',x.queue[0],2000,0);
  M.write(s,{anchor:y,active:M.activeTask(y)});
  const {active,anchor,backup}=M.read(s);
  assert.equal(backup.goal,old.goal);
  assert.deepEqual(M.restore(backup).rhythm,[]);
  const recovered=M.recover(active,anchor);
  const row=M.report(recovered,'核对',3000,'下一轮');
  assert.equal(row.rhythm[0].mark,'exploring');
  assert.equal(row.started,990);
  assert.equal(row.skipped.length,1);
  assert.equal(row.followup,'下一轮');
  assert.deepEqual(row.remaining,[...x.queue]);
  assert.equal(row.changes.length,1);
});

test('注意力回顾继续写入且中途暂停时，稍后回答仍标记触发提醒的节点',async()=>{
  for(const keep of [true,false]){
    const store=mem(),u=ui(store);
    begin(u);
    u.run('M.rhythm.observe(session,"off_task",1010);issueReminder("visual");M.rhythm.observe(session,"progress",2010)');
    await u.click('pause');await u.click('save-anchor',{previous:'读到插图',next:writing.step});
    const v=ui(store);
    await v.click('load');await v.click('resume',{previous:'读到插图',next:writing.step});
    await v.click('check');await v.click('exploring',{'keep-check':keep});
    await v.click('end');await v.click('save-report');
    const r=M.read(store).reports[0];
    assert.equal(r.rhythm.length,2);
    assert.equal(r.rhythm[0].mark,keep?'exploring':undefined);
    assert.equal(r.rhythm[1].mark,undefined);
  }
});
