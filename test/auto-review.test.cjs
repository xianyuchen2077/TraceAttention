'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
const src=fs.readFileSync(require.resolve('../frontend/pages/attention/study-review.js'),'utf8');
const doc=(started=100)=>({started,goal:'修复连接',review:{count:1,topics:1,digest:'hash'+started,
  overview:'核对连接',question:'',steps:[],lines:[],samples:[{id:1,text:'核对模型的调用参数'}]}});
const draft={overview:'对照文档测试参数',question:'你完成了什么，哪些排查方法可以复用？',
  steps:['核对参数','测试返回结果'],refs:[1]};
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function setup(){
  const els={},calls=[],pending=[];
  const el=id=>els[id]??={hidden:false,disabled:false,textContent:'',value:'',setAttribute(){},removeAttribute(){}};
  const config={configured:true,revision:7,model:'test',endpoint:'https://example.test'};
  const api={visionStatus:async()=>({...config}),memoryReview:input=>{
    calls.push(input);return new Promise(resolve=>pending.push(resolve));
  }};
  const ctx=vm.createContext({window:{traceattentionSettings:api},document:{getElementById:el},console});
  const ui=vm.runInContext(src+'\nStudyReview',ctx);
  return {ui,el,config,calls,fail:()=>pending.shift()({status:'service_error'}),
    finish:()=>pending.shift()({status:'ok',draft})};
}
test('打开新复盘自动生成一次，直接填入问题和方案，切换标签不重复发送',async()=>{
  const {ui,el,calls,finish}=setup();
  ui.show(doc());await flush();
  assert.equal(calls.length,1);
  assert.deepEqual({...calls[0]},{started:100,digest:'hash100',expectedRevision:7});
  finish();await flush();
  assert.equal(el('review-question').value,draft.question);
  assert.equal(el('review-steps').value,draft.steps.join('\n'));
  ui.hide();ui.show(doc());await flush();
  assert.equal(calls.length,1);
  assert.equal(el('review-overview').value,draft.overview);
});
test('生成中用户的改写和本地疑问不会被结果覆盖',async()=>{
  const {ui,el,finish}=setup();
  ui.show(doc());await flush();
  for(const id of ['review-question','review-note']){
    el(id).value='保留我写的内容';el('review').oninput({target:el(id)});
  }
  finish();await flush();
  assert.equal(el('review-question').value,'保留我写的内容');
  assert.equal(el('review-suggestion').hidden,false);
  el('review-adopt').onclick();
  assert.equal(el('review-note').value,'保留我写的内容');
  assert.equal(el('review-question').value,draft.question);
});
test('已保存、文件受保护、无配置和已离开的页面不自动发出请求',async()=>{
  const {ui,el,calls,config}=setup();
  ui.show({...doc(),savedReview:{...draft,note:'私人疑问'}});await flush();
  assert.equal(el('review-note').value,'私人疑问');
  ui.show({...doc(),reviewBlocked:true});await flush();
  config.configured=false;ui.show(doc());await flush();
  assert.equal(el('review-overview').value,'核对连接');
  config.configured=true;ui.show(doc());el('memory-page').hidden=true;await flush();
  assert.equal(calls.length,0);
});
test('接口失败不套用课件模板，可以重试并保留本地疑问',async()=>{
  const {ui,el,calls,fail,finish}=setup();
  ui.show(doc());await flush();fail();await flush();
  assert.equal(el('review-retry').hidden,false);
  assert.equal(el('review-steps').value,'');
  el('review-note').value='本机的笔记';el('review').oninput({target:el('review-note')});
  el('review-retry').onclick();await flush();
  assert.equal(calls.length,2);finish();await flush();
  assert.equal(el('review-question').value,draft.question);
  assert.equal(el('review-note').value,'本机的笔记');
});
test('切换轮次时旧响应不串入当前档案，新的请求在前一轮结束后执行',async()=>{
  const {ui,el,calls,finish}=setup();
  ui.show(doc());await flush();ui.show(doc(200));await flush();
  assert.equal(calls.length,1);finish();await flush();
  assert.equal(el('review-question').value,'');
  assert.equal(calls[1].started,200);finish();await flush();
  assert.equal(el('review-question').value,draft.question);
});
