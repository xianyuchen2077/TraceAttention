'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const model = require('../frontend/pages/attention/session.js');
const {observe,mark,history,clean} = model.rhythm;
const start = () => model.start({...model.starters[0],items:[]},1000);

test('只记录首次画面和判断变化，重复、异常、窗口、提醒及步骤都不产生节点',()=>{
  const task = start();
  for (const [i,kind] of ['errors','aligned','aligned','switch','errors','aligned','mixed','uncertain','uncertain','aligned'].entries()) {
    observe(task,kind,1000 + i*60000);
  }
  model.recordReminder(task,'visual');
  model.answerReminder(task,'跳过',false);
  const next = model.completeStep(task,'第二步',0,'replace');
  assert.deepEqual(next.rhythm.map(r=>[r.at,r.scene]),[
    [61000,'aligned'],[361000,'mixed'],[421000,'uncertain'],[541000,'aligned']
  ]);
  assert.equal(next.rhythm.some(r=>r.mark),false);
});

test('用户可更正或清除标记，标记不会改写 AI 判断，也不对相同判断重复建点',()=>{
  const task=start();
  observe(task,'off_task',1500);
  const node=task.rhythm[0];
  mark(node,'working');
  mark(node,'thinking');
  observe(task,'off_task',99000);
  assert.deepEqual(task.rhythm,[{at:1500,mode:'deliver',scene:'off_task',mark:'thinking'}]);
  mark(node,'');
  assert.equal(node.mark,undefined);
});

test('只在主动保存回顾或返回点时带上节点，续接后相同判断合并，兼容旧数据',()=>{
  const task=start();
  observe(task,'mixed',2000);
  mark(task.rhythm[0],'exploring');
  Object.assign(task.rhythm[0],{title:'private',image:'private',response:'private'});
  assert.equal(model.activeTask(task).rhythm,undefined);
  const anchor=model.anchor(task,'已阅读','接下来',3000);
  const resumed=model.restore(anchor);
  observe(resumed,'mixed',20000);
  mark(resumed.rhythm[0],'thinking');
  const report=model.report(resumed,'',21000);
  assert.deepEqual(anchor.rhythm,[{at:2000,scene:'mixed',mode:'deliver',mark:'exploring'}]);
  assert.deepEqual(report.rhythm,[{at:2000,scene:'mixed',mode:'deliver',mark:'thinking'}]);
  delete anchor.rhythm;
  assert.deepEqual(model.restore(anchor).rhythm,[]);
  assert.deepEqual(clean([null,{at:5,scene:'__proto__',mode:'deliver'},{at:6,scene:['mixed'],mode:'deliver'}]),[]);
});

test('历史提示只使用同模式同变化的主动标记，一轮一票，少于三轮或无多数时留空',()=>{
  function example(label,mode='deliver',previous='aligned') {
    const task=start();
    task.mode=mode;
    for(const scene of [previous,'mixed',previous,'mixed']) {
      observe(task,scene);
      if(scene==='mixed')mark(task.rhythm.at(-1),label);
    }
    return model.report(task,'');
  }
  const nodes=example().rhythm;
  const reports=[{},example(),example('working','recall'),example('working','deliver','off_task'),
    example('exploring'),example('thinking')];
  assert.equal(history(nodes,reports),null);
  reports.push(example('working'));
  assert.equal(history(nodes,reports),null);
  reports.push(example('exploring'));
  assert.equal(history(nodes,reports),null);
  reports.push({...example('exploring'),completed:['第一步']});
  assert.deepEqual(history(nodes,reports),{total:5,count:3,label:'查资料',completed:1});
  assert.equal(nodes.at(-1).mark,undefined);
});

test('个人校准只为被反复确认且有完成记录的习惯多等一次，不改变原始节点',()=>{
  const task=start();
  observe(task,'explore',2000);observe(task,'loop',3000);
  const past=(label,done)=>{
    const report=model.report(task,'');
    mark(report.rhythm.at(-1),label);
    if(done)report.completed=['一小步'];
    return report;
  };
  const wait=(rows)=>model.rhythm.giveMoreTime(task.rhythm,rows);
  const reading=past('exploring',true), stuck=past('stuck',true), partial=past('working',false);
  assert.equal(wait([reading,reading]),false);
  assert.equal(wait([reading,reading,stuck]),true);
  assert.equal(wait([stuck,stuck,reading]),false);
  assert.equal(wait([partial,partial,reading]),false);
  assert.equal(wait([reading,reading,reading,stuck,stuck]),false);
  assert.equal(wait([stuck,...Array(20).fill(reading)]),true);
  assert.deepEqual(task.rhythm.at(-1),{at:3000,scene:'loop',mode:'deliver'});
});
