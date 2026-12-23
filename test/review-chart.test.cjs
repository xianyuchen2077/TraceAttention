'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const M=require('../frontend/pages/attention/session.js');
const chart=require('../frontend/pages/attention/review-chart.js');
const doc={started:123,entries:[{label:'相关'},{label:'可能偏离'},{label:'无法判断'}]};
const start=()=>M.start({...M.starters[0],items:[]},123);

test('本轮按已保存计数绘图，切换、不同来源的提醒、AI 判断和用户标记互不替代',()=>{
  const session=start();
  let previous=null;
  for(const app of ['Reader','Editor','Editor','Chat','Editor']){
    session.activity.attempts++;
    previous=M.observe(session.activity,previous,{status:'ok',app,title:'private title'}).previous;
  }
  Object.assign(session.vision,{samples:120,aligned:83,mixed:10,off_task:24,uncertain:3,errors:4});
  for(const reason of ['timed','activity','activity','visual'])M.recordReminder(session,reason);
  M.answerReminder(session,'还在做',true);
  M.rhythm.observe(session,'off_task',1);M.rhythm.mark(session.rhythm[0],'wandering');
  session.checks.push('我刚走神了');
  const row=M.report(session,'私人笔记');
  const model=chart.metrics({...doc,truncated:true},row);
  assert.equal(model.total,120);
  assert.equal(model.offTask,24);assert.equal(model.switches,3);
  assert.equal(model.marked,1);assert.equal(model.errors,4);
  assert.deepEqual(model.reasons,[2,1,1]);assert.equal(model.answered,1);
  const html=chart.render(doc,row);
  assert.match(html,/20%/);assert.match(html,/24 次/);
  assert.doesNotMatch(html,/private title|私人笔记|最近 3 条/);
});
test('暂停可读，未开启与零次切换区分，提醒和标记缺失不推断次数',()=>{
  const task=start();
  const row=M.anchor(task,'进展','接着写',888);
  assert.equal(chart.metrics(doc,row).switches,null);
  row.activity={attempts:2,valid:2,workbench:2,switches:0};
  assert.equal(chart.metrics(doc,row).switches,null);
  row.activity.workbench=0;
  assert.equal(chart.metrics(doc,row).switches,0);
  assert.deepEqual(chart.metrics(doc,row).reasons,[0,0,0]);
  assert.equal(chart.metrics(doc,null).reasons,null);
  assert.equal(chart.metrics(doc,null).marked,null);
});
test('无完整统计时仅统计本轮有效的 Markdown 观察，明确截断范围，忽略其他轮次',()=>{
  const partial={...doc,truncated:true,entries:[...doc.entries,{label:'多种活动'},{label:'<img src=x>'}]};
  const other={started:222,activity:{valid:9,switches:5},vision:{samples:40,off_task:40}};
  const data=chart.metrics(partial,other);
  assert.equal(data.total,4);assert.equal(data.offTask,1);assert.equal(data.switches,null);
  assert.deepEqual(data.counts,[1,1,1,1]);
  const html=chart.render(partial,other);
  assert.match(html,/最近 4 条/);assert.match(html,/25%/);
  assert.doesNotMatch(html,/NaN|Infinity|<img|40 次/);
});
test('零样本和异常历史数据不生成虚假占比，失败单列',()=>{
  const row={started:123,vision:{samples:42,aligned:-3,errors:3},activity:{valid:0,switches:4},
    reminders:{activity:-4,timed:0},rhythm:'bad'};
  const empty={started:123,entries:[]};
  assert.equal(chart.metrics(empty,row).offTask,null);
  assert.equal(chart.metrics(empty,row).reasons,null);
  const html=chart.render(empty,row);
  assert.match(html,/失败 3 次/);
  assert.doesNotMatch(html,/NaN|Infinity|42 次|0%|<circle/);
  assert.equal(chart.render(empty,null),'');
});
