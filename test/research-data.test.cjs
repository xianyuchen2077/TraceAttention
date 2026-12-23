'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Database}=require('node-sqlite3-wasm');
const {createResearchData}=require('../backend/services/focus/api/research-data.cjs');

function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'traceattention-test-'));
  const folder=path.join(dir,'测试 数据');
  let now=1800000000000;
  const service=createResearchData(folder,'test',()=>++now);
  t.after(()=>{service.close();fs.rmSync(dir,{recursive:true,force:true});});
  return {service,dir,folder,file:path.join(folder,'traceattention.sqlite')};
}
const sample={event:'observation',journal:true,assessment:'aligned',scene:'explore',
  round:1797400800000,mode:'deliver',summary:'阅读设计案例',interval:10,multiFrame:true,completed:1,skipped:0};

test('自定义回应只导出选项代号，不记录用户的输入内容',t=>{
  const {service:s}=setup(t);
  s.start({participant:'P-01'});
  assert(s.record({event:'response',reason:'timed',response:'custom',text:'用户输入的内容'}));
  const row=s.query({group:'prompts'}).rows[0];
  assert.equal(row.response,'custom');
  assert.doesNotMatch(JSON.stringify(row),/用户输入的内容/);
});

test('未开始、已停止和重启后均不记录。编号和场次不能冒用',t=>{
  const {service:s,folder}=setup(t);
  assert.equal(s.record(sample),false);
  assert(!fs.existsSync(folder));
  for(const participant of ['','用户姓名','../x','+123','A'.repeat(25),'sk-example'])
    assert.equal(s.start({participant}).status,'invalid_input');
  const {active}=s.start({participant:'P-01'});
  assert.equal(s.start({participant:'P-02'}).status,'invalid_input');
  assert.equal(s.stop('another-test').status,'changed');
  assert.equal(s.record({...sample,reference:active.started-10}),false);
  assert(s.record(sample));
  assert.equal(s.record({event:'key_down',text:'private'}),false);
  assert.equal(s.stop(active.id).status,'ok');
  assert.equal(s.record(sample),false);
  s.close();
  assert.equal(s.state().active,null);
  const data=s.query();
  assert.equal(data.total,3);
  assert.equal(data.tests[0].status,'stopped');
  assert.equal(data.rows[1].summary,null);
  assert.equal(data.rows[1].multi_frame,1);
  assert.equal(data.rows[1].interval_s,10);
  assert.equal(data.rows[1].scene,'explore');
  assert.equal(data.rows[1].round_ms,sample.round);
});

test('记录字段白名单，摘要需要两处授权。保留个人标记及其对应节点',t=>{
  const {service:s,file}=setup(t);
  const {active}=s.start({participant:'P09',summaries:true});
  const at=active.started+1;
  for(const row of [
    {...sample,journal:false,summary:'private'},
    {...sample,assessment:'off_task',scene:'off_task',summary:'private'},
    {...sample,summary:'https://private.test'},
    {...sample,reference:at,key:'private',endpoint:'private',title:'private',image:'private'},
    {event:'mark',scene:'explore',mark:'working',reference:at},
    {event:'reminder',reason:'visual',reference:at},
    {event:'response',reason:'visual',response:'private',mode:'private',mark:'private'}
  ])assert(s.record(row));
  const list=s.query({group:'attention'}).rows;
  assert.equal(list.length,5);
  assert.deepEqual(list.map(r=>r.summary).filter(Boolean),[sample.summary]);
  assert.equal(list[0].reference_ms,at);
  assert.equal(list[0].mark,'working');
  assert.equal(s.query({group:'prompts'}).total,2);
  assert.equal(s.query({group:'prompts'}).rows[0].response,null);
  assert.equal(s.query({group:'unknown'}).status,'invalid_input');
  assert.equal(s.query({page:-1}).status,'invalid_input');
  s.close();
  assert(!fs.readFileSync(file).includes('private'));
  assert.equal(s.query().rows[0].event,'app_quit');
});

test('单场 SQLite 和 CSV 导出隔离参与者，完整导出跨越分页并保护原库',t=>{
  const {service:s,dir,file}=setup(t);
  const first=s.start({participant:'P01',summaries:true}).active;
  s.record({...sample,summary:'=2+3, "quoted"'});
  for(let i=0;i<506;i++)s.record({event:'window_switch',round:sample.round});
  s.stop(first.id);
  const second=s.start({participant:'P02'}).active;
  s.record({event:'task_start'});
  assert.equal(s.query({test:'latest'}).test,second.id);
  assert.equal(s.query({test:first.id}).total,509);
  assert.equal(s.query({test:first.id,page:1}).rows.length,30);
  const snapshot=path.join(dir,'单场.sqlite'),csv=path.join(dir,'单场.csv');
  s.exportFile(snapshot,'sqlite',first.id);
  s.exportFile(csv,'csv',first.id);
  assert.throws(()=>s.exportFile(file,'sqlite',''));
  assert.throws(()=>s.exportFile(csv,'csv','invalid'));
  assert.throws(()=>s.exportFile(csv,'xls',''));
  const text=fs.readFileSync(csv,'utf8');
  assert.equal(text[0],'\ufeff');
  assert.equal(text.trim().split('\n').length,510);
  assert(text.includes('"\u0027=2+3, ""quoted"""'));
  assert(!text.includes('P02'));
  assert(!fs.readFileSync(snapshot).includes(second.id));
  let db=new Database(snapshot,{readOnly:true});
  try{
    assert.equal(db.get('PRAGMA integrity_check').integrity_check,'ok');
    assert.equal(db.get('SELECT COUNT(*) n FROM tests').n,1);
    assert.equal(db.get('SELECT COUNT(*) n FROM timeline').n,509);
    assert.equal(db.get('SELECT scene FROM attention_reviews').scene,'explore');
  }finally{db.close();}
  s.stop(second.id);
  s.exportFile(snapshot,'sqlite','');
  db=new Database(snapshot,{readOnly:true});
  try{assert.equal(db.get('SELECT COUNT(*) n FROM tests').n,2);}finally{db.close();}
});
test('异常退出的记录按最后一条事件结算，重启后需要重新开启',t=>{
  const {service:s,file}=setup(t);
  s.start({participant:'P17'});
  s.close();
  const disk=new Database(file);
  try{disk.exec("UPDATE tests SET status='recording',ended_ms=NULL");}finally{disk.close();}
  const row=s.query().tests[0];
  assert.equal(row.status,'interrupted');
  assert.equal(row.ended_ms,s.query().rows[0].at_ms);
  assert.equal(s.record(sample),false);
});
