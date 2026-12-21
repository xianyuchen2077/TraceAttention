'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const model=require('../frontend/pages/attention/session.js');
const source=filename=>fs.readFileSync(require.resolve(filename),'utf8');
const start=()=>model.start({...model.starters[0],items:[]});
const empty={samples:0,aligned:0,mixed:0,off_task:0,uncertain:0,errors:0};

test('visual reports and return points persist only approved counters',()=>{
  const task=start();
  assert.deepEqual(task.vision,empty);
  Object.assign(task.vision,{samples:2,off_task:1,uncertain:1,errors:1,image:'private fixture',aligned:-1});
  model.recordReminder(task,'visual',2);
  model.answerReminder(task,'已核对',true,3);
  const saved=model.anchor(task,'进展','下一步',4);
  const report=model.report(model.restore(saved),'',5);
  assert.deepEqual(saved.vision,{...empty,samples:2,off_task:1,uncertain:1,errors:1});
  assert.deepEqual(report.vision,saved.vision);
  assert.equal(report.reminders.visual,1);
  assert.equal(report.reminderLog[0].reason,'visual');
  assert(!JSON.stringify([saved,report,model.activeTask(task)]).includes('private fixture'));
  delete task.vision;
  assert.deepEqual(model.restore(task).vision,empty);
  assert.deepEqual(model.report(task,'').vision,empty);
});

function recordPage(row) {
  const area={querySelectorAll:()=>[]};
  vm.runInNewContext(source('../frontend/pages/attention/records.js'),{
    document:{getElementById:()=>area},window:{addEventListener(){}},localStorage:{},
    AttentionSession:{read:()=>({reports:[row]})}
  });
  return area.innerHTML;
}
test('records distinguish visual reminders and omit visual UI for unused and old reports',()=>{
  const task=start();
  const row=model.report(task,'');
  assert.doesNotMatch(recordPage(row),/视觉|屏幕分析/);
  delete row.vision;
  assert.doesNotMatch(recordPage(row),/视觉|屏幕分析/);
  task.vision.errors=1;
  assert.match(recordPage(model.report(task,'')),/失败 1 次/);
  for(const reason of ['timed','activity','visual'])model.recordReminder(task,reason);
  model.answerReminder(task,'继续',true);
  const html=recordPage(model.report(task,''));
  assert.match(html,/提醒已回应 1 \/ 3/);
  assert.match(html,/视觉核对 1 次/);
  assert.match(html,/定时检查/);
  assert.match(html,/切换后持续停留/);
});

test('status changes without a pose change update both cats and the accessible badge',()=>{
  for(const companion of [false,true]){
    class Button { addEventListener(){} }
    const pet=companion?{}:new Button(),badge={dataset:{}},img={};
    Object.assign(pet,{dataset:{},querySelector:()=>img,setAttribute(k,v){this[k]=v}});
    img.setAttribute=(k,v)=>img[k]=v;
    let status;
    vm.runInNewContext(source('../frontend/pages/attention-pet/pet.js'),{
      AttentionRhythm:{scenes:{off_task:'可能无关',loop:'反复尝试'}},
      HTMLButtonElement:Button,document:{getElementById:id=>id==='pet'?pet:!companion && id==='status'?badge:null},
      window:{addEventListener(){},traceattention:{onStatus:fn=>status=fn}}
    });
    status({state:'off',visionActive:true});
    assert.equal(pet.dataset.pose,'sampling');
    assert.equal(img.src,'cat.svg#sampling');
    status({state:'off',visionActive:true,reminder:true,reminderReason:'visual'});
    assert.equal(img.src,'cat.svg#activity');
    status({state:'off',visionActive:true,reminder:true,reminderReason:'visual',trail:['off_task','loop']});
    if(!companion){
      assert.match(pet.title,/反复尝试.*核对/);
      assert.match(pet['aria-label'],/可能无关 → 反复尝试/);
    }
    status({state:'off'});
    assert.equal(img.src,'cat.svg#off');
    status({state:'sampling',visionActive:true});
    assert.equal(pet.dataset.visionActive,'true');
    if(!companion)assert.match(pet.title,/屏幕分析中/);
    status({state:'sampling'});
    assert.equal(pet.dataset.visionActive,undefined);
    if(!companion)assert.equal(badge.textContent,'检测中');
    for(const reason of ['activity','visual']){
      status({state:'sampling',reminder:true,reminderReason:reason});
      assert.equal(img.src,'cat.svg#activity');
      if(!companion)assert.equal(badge.textContent,reason==='visual'?'视觉待核对':'切换待核对');
    }
  }
});

test('新复盘显示完成、跳过、待做和变更，旧报告保留原字段，用户输入安全显示',()=>{
  const task=model.completeStep(start(),'<补充>',0,'replace');
  const row=model.report(task,'笔记',1234,'读第64页');
  const html=recordPage(row);
  assert.match(html,/已完成 1.*跳过 0.*待做 2/);
  assert.match(html,/下次从这里继续.*读第64页/);
  assert.match(html,/计划变更.*写出第一段.*&lt;补充&gt;/);
  assert.doesNotMatch(html,/<补充>|结束时的步骤/);
  assert.match(recordPage({goal:'旧报告',step:'旧步骤'}),/结束时的步骤.*旧步骤/);
});
