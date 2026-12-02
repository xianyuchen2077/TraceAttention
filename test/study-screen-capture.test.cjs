'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {windowHandle,createScreenCapture}=require('../study/screen-capture.cjs');

const jpeg='data:image/jpeg;base64,/9j/AA==';
const panel={};
const source={id:'window:42:0',name:'学习资料'};
const other={id:'window:43:0',name:'学习资料'};
const observation={scene:'课件',facts:['进程一词可见'],relation:'related',reason:'与本步相符',uncertainties:[]};
const context={taskId:'t1',roundId:'r1',stepId:'s1',goal:'学习',step:'读课件'};
const flush=()=>new Promise(resolve=>setImmediate(resolve));

function harness({observe=async()=>observation,confirmForeground,readImage=()=>({image:jpeg,hash:'0000000000000000'})}={}) {
  let at=100000,entry=context,calls=0;
  const sent=[],events=[],evidence=[],focus=[];
  const capture=createScreenCapture({
    now:()=>at,context:()=>entry,getSources:async()=>[source,other,{id:'screen:0:0',name:'整屏'}],
    allowedSource:()=>true,available:()=>true,send:(kind,data)=>sent.push({kind,data}),confirmForeground,
    readImage,cropImage:()=>jpeg,
    memory:{append:async event=>events.push(event),saveEvidence:async(...args)=>evidence.push(args)},
    vision:{observe:async(...args)=>{calls++;return observe(...args);},ask:async()=>({answer:'看这个标记。'})},
    onFocus:async candidate=>focus.push(candidate)
  });
  return {capture,sent,events,evidence,focus,advance:ms=>{at+=ms;},context:val=>{entry=val;capture.sync();},calls:()=>calls};
}
const request={frame:panel,userGesture:true,videoRequested:true};
async function enter(h) {
  const {epoch}=await h.capture.prepare(source.id,true);
  assert.equal((await h.capture.grant(request,panel)).video.id,source.id);
  assert.equal(await h.capture.grant(request,panel),null);
  assert.equal(h.capture.started(epoch),true);
  return epoch;
}
const foreground=(h,hwnd='42',title='章一')=>h.capture.foreground({hwnd,title});
const frames=h=>h.sent.filter(v=>v.kind==='frame');
const tick=h=>frames(h).at(-1)?.data;
const frame=(h,ticket=tick(h))=>h.capture.frame({...ticket,image:jpeg});

test('单次授权绑定原生窗口、面板主 frame 与用户手势',async()=>{
  const h=harness();
  assert.equal(windowHandle(source.id),'42');
  assert.equal(windowHandle('screen:0:0'),null);
  assert.deepEqual(await h.capture.sources(),[source,other]);
  await assert.rejects(h.capture.prepare(source.id,false));
  await assert.rejects(h.capture.prepare('screen:0:0',true));
  await h.capture.prepare(source.id,true);
  assert.equal(await h.capture.grant({...request,frame:{}},panel),null);
  assert.equal(await h.capture.grant({...request,userGesture:false},panel),null);
  assert.equal(await h.capture.grant({...request,audioRequested:true},panel),null);
  assert.equal((await h.capture.grant(request,panel)).video.id,source.id);
});
test('同名异窗不取样，约每 30 秒采样，相同三帧只分析一次',async()=>{
  const h=harness();await enter(h);
  foreground(h,'43');assert.equal(tick(h),undefined);
  foreground(h);await frame(h);
  h.advance(29999);foreground(h);
  assert.equal(frames(h).length,1);
  h.advance(1);foreground(h);await frame(h);
  h.advance(30000);foreground(h);await frame(h);
  assert.equal(h.calls(),1);
  assert.deepEqual(h.events.filter(e=>e.type==='analysis').map(e=>e.status),['analyzed','reused','reused']);
  assert.equal(h.events.every(e=>!JSON.stringify(e).includes('data:image')),true);
});
test('切窗、暂停与切换小步使待取帧和迟到的模型结果失效',async()=>{
  let complete;
  const h=harness({observe:async()=>new Promise(resolve=>{complete=resolve;})});
  await enter(h);foreground(h);
  const stale=tick(h);foreground(h,'43');
  assert.equal(await frame(h,stale),false);
  h.advance(30000);foreground(h);
  const pending=frame(h);await flush();
  assert.equal(h.calls(),1);
  h.context({...context,stepId:'s2',step:'回答回顾'});
  complete({...observation,scene:'迟到结果'});
  await pending;
  assert.equal(h.events.some(e=>e.observation?.scene==='迟到结果'),false);
  h.context(null);
  assert.equal(h.sent.at(-1).kind,'stop');
  assert.equal(await frame(h),false);
  h.context(context);
  const resumed=await enter(h);
  assert.notEqual(resumed,stale.epoch);
});
test('帧上传前重新确认前台窗口，无法确认时留下空档',async()=>{
  const h=harness({confirmForeground:async()=>false});
  await enter(h);foreground(h);
  assert.equal(await frame(h),false);
  assert.equal(h.calls(),0);
  assert.equal(h.events.some(e=>e.type==='gap'),true);
});
test('分心候选仅在同一窗口收到无关判断后交给引擎',async()=>{
  const h=harness({observe:async()=>({...observation,relation:'unrelated'})});
  await enter(h);foreground(h);
  assert.equal(h.capture.candidate({hwnd:'42',title:'章一',at:100000}),false);
  await frame(h);
  assert.equal(h.focus.length,1);
  assert.equal(h.capture.candidate({hwnd:'43',title:'章一',at:100000}),false);
  await flush();
  assert.equal(h.focus.length,1);
});
test('分析失败记录未知，下一次取帧可以重试',async()=>{
  let first=true;
  const h=harness({observe:async()=>{if(first){first=false;throw new Error('timeout');}return observation;}});
  await enter(h);foreground(h);await frame(h);
  h.advance(30000);foreground(h);await frame(h);
  assert.deepEqual(h.events.filter(e=>e.type==='analysis').map(e=>e.status),['unknown','analyzed']);
});
test('手动预览和回答只在确认后保存，退出清理待发送画面',async()=>{
  const h=harness();await enter(h);
  h.capture.preview();foreground(h);
  await frame(h);
  const initial=h.sent.find(v=>v.kind==='preview').data;
  h.capture.clearPreview();
  await assert.rejects(h.capture.ask({id:initial.id,question:'这是什么？'}));
  h.capture.preview();foreground(h);await frame(h);
  const {id}=h.sent.filter(v=>v.kind==='preview').at(-1).data;
  foreground(h,'43');
  const answer=await h.capture.ask({id,question:'这条如何看？',crop:[0,0,.5,.5]});
  assert.equal(h.events.some(e=>e.type==='help'),false);
  await h.capture.saveHelp({id:answer.id,retainEvidence:true});
  const saved=h.events.find(e=>e.type==='help');
  assert.equal(saved.roundId,'r1');
  assert.equal(saved.sampleId,id);
  assert.equal(h.evidence[0][1],saved.id);
});

test('求助预览第一次未取到帧时，在同一次手动请求内重新等选定窗口',async()=>{
  let available=false;
  const h=harness({readImage:()=>available?{image:jpeg,hash:'0000000000000000'}:null});
  await enter(h);
  h.capture.preview();foreground(h);
  assert.equal(await frame(h),false);
  assert.equal(h.sent.some(item=>item.kind==='preview'),false);
  available=true;
  h.advance(2000);foreground(h);
  assert.equal(await frame(h),true);
  assert.equal(h.sent.some(item=>item.kind==='preview'),true);
  assert.equal(h.calls(),0);
});
