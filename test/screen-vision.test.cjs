'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {createScreenVision} = require('../backend/services/focus/api/screen-vision.cjs');

const config = {endpoint:'https://vision.example.test/v1/messages',key:'mock-key',model:'mock-model',protocol:'anthropic'};
function fixture() {
  const state = {time:0, id:7, access:'granted', captures:[], requests:[], answer:'mixed'};
  const source = id => ({display_id:String(id), thumbnail:{
    isEmpty:()=>false,toJPEG:()=>Buffer.from('mock display '+id)
  }});
  state.sources = [source(1),source(7)];
  const electron = {systemPreferences:{getMediaAccessStatus:()=>state.access},
    desktopCapturer:{getSources:async opts=>{state.captures.push(opts);return state.sources;}}};
  const options = {platform:'darwin',now:()=>state.time,getDisplay:()=>({id:state.id,label:'Desk '+state.id}),
    request:async(payload)=>{
      state.requests.push(payload);
      return {statusCode:200,data:{content:[{type:'text',text:state.answer}]}};
    }};
  const make = () => createScreenVision(electron,options);
  const service = make(), task = {goal:'revise draft',step:'review paragraph'};
  return {state,electron,options,service,task,make};
}

test('四种屏幕分析都考虑边缘线索和操作意图，可能偏离仍交给原有提醒逻辑',async()=>{
  for(const multiFrame of [false,true])for(const memory of [false,true]){
    const {state,options,make,task}=fixture();
    const rows=[];
    options.memory={append:row=>rows.push(row)};
    const service=make();
    service.configure(config);
    service.start({...task,started:100,multiFrame,memory});
    const fields=multiFrame?{relation:'off_task',change:'explore',novelty:'new'}:{assessment:'off_task'};
    state.answer=memory?JSON.stringify({...fields,summary:'不应保存的通知内容'}):multiFrame?JSON.stringify(fields):'off_task';
    for(let i=0;i<2;i++){
      state.time+=60000;
      const result=await service.analyze();
      assert.equal(result.assessment,'off_task');
      assert.equal(result.scene ?? result.assessment,'off_task');
    }
    const prompt=state.requests.at(-1).body.system;
    for(const clue of ['桌宠','菜单栏','边角通知','状态栏通知','操作意图','禁止转录文字','禁止猜测用户视线']){
      assert.ok(prompt.includes(clue),clue);
    }
    assert.doesNotMatch(prompt,/忽略桌宠/);
    assert.equal(prompt.includes('summary'),memory);
    if(multiFrame)assert.match(prompt,/时钟.*情绪.*心理状态/);
    assert.equal(rows.length,memory?2:0);
    assert(!JSON.stringify(rows).includes('通知内容'));
  }
});

test('全部屏幕缺图、重复来源或范围变化时，不发送残缺或未授权画面',async()=>{
  const {options,make,state,task}=fixture();
  let scope={id:'all:1,7',ids:['1','7'],label:'All'};
  options.getDisplay=()=>scope;
  const service=make();service.configure(config);
  const approved={...task,displayId:scope.id};
  for(const sources of [[state.sources[0]],[...state.sources,state.sources[0]]]){
    service.start(approved);state.time+=60000;
    state.sources=sources;
    assert.equal((await service.analyze()).status,'display_unavailable');
  }
  service.start(approved);state.time+=60000;
  scope={id:'all:1,7,8',ids:['1','7','8'],label:'All'};
  assert.equal((await service.analyze()).status,'display_changed');
  assert.equal(service.start(approved).status,'display_changed');
  assert.equal(state.requests.length,0);
});

test('explicit start anchors the display and waits until analyze; host rate limit survives restarts',async t=>{
  const {service,state,task}=fixture(t);
  assert.equal(service.start(task).status,'unconfigured');
  assert.equal(service.configure(config).status,'ok');
  assert.deepEqual(service.start(task),{status:'ok',display:'Desk 7'});
  assert.equal(state.captures.length,0);
  state.id=1;
  assert.deepEqual(await service.analyze(),{status:'ok',assessment:'mixed'});
  assert.deepEqual(state.captures[0].types,['screen']);
  const {body}=state.requests[0];
  assert.equal(body.messages[0].content[1].source.data,Buffer.from('mock display 7').toString('base64'));
  assert.deepEqual(JSON.parse(body.messages[0].content[0].text),task);
  assert.equal(service.status().display,'Desk 7');assert.equal(service.status().displayId,'7');
  service.stop();service.start(task);
  state.time+=59999;
  assert.equal((await service.analyze()).status,'throttled');
  state.time++;
  state.answer='private transcript or unexpected model message';
  assert.deepEqual(await service.analyze(),{status:'invalid_response'});
});

test('missing bound display, excessive JPEG and revoked screen access never send data',async t=>{
  const {service,state,task}=fixture(t);
  service.configure(config);service.start(task);
  state.sources=state.sources.slice(0,1);
  assert.equal((await service.analyze()).status,'unavailable');
  state.sources=[{display_id:'7',thumbnail:{isEmpty:()=>false,toJPEG:()=>Buffer.alloc(1024*1024)}}];
  state.time+=60000;
  assert.equal((await service.analyze()).status,'unavailable');
  state.time+=60000;state.access='denied';
  assert.equal((await service.analyze()).status,'denied');
  assert.equal(state.requests.length,0);assert.equal(state.captures.length,2);
  assert.equal(service.status().active,false);
  assert.equal(service.start(task).status,'denied');
});

test('single flight; stopping pending capture or pending network cannot return an old verdict',async t=>{
  const {electron,options,state,task,make}=fixture(t);
  let resolveCapture,requestSignal;
  electron.desktopCapturer.getSources=()=>new Promise(resolve=>{resolveCapture=resolve;});
  options.request=({signal})=>{requestSignal=signal;return new Promise(()=>{});};
  const service=make();service.configure(config);service.start(task);
  const first=service.analyze();
  assert.equal((await service.analyze()).status,'busy');
  service.stop();assert.equal((await first).status,'inactive');
  resolveCapture(state.sources);assert.equal(requestSignal,undefined);
  state.time+=60000;service.start(task);
  electron.desktopCapturer.getSources=async()=>state.sources;
  const second=service.analyze();await new Promise(resolve=>setImmediate(resolve));
  service.stop();assert.equal(requestSignal.aborted,true);
  assert.equal((await second).status,'inactive');
});

test('timeout and temporary network failure allow a later analysis',async t=>{
  const {options,state,task,make}=fixture(t);options.timeoutMs=5;
  let attempts=0;
  options.request=()=>{
    if(++attempts===1)return new Promise(()=>{});
    if(attempts===2)return Promise.reject(new Error('sensitive server text'));
    return {statusCode:200,data:{content:[{type:'text',text:'uncertain'}]}};
  };
  const service=make();service.configure(config);service.start(task);
  assert.deepEqual(await service.analyze(),{status:'unavailable'});
  state.time+=60000;assert.deepEqual(await service.analyze(),{status:'unavailable'});
  state.time+=60000;assert.deepEqual(await service.analyze(),{status:'ok',assessment:'uncertain'});
});

test('configuration is blank on startup, stays in memory and requires an explicit key on endpoint change',async t=>{
  const {make,service,state,task}=fixture(t);
  const blank={active:false,configured:false,model:'',endpoint:'',protocol:'',display:'',displayId:''};
  assert.deepEqual(service.status(),blank);
  assert.deepEqual(service.start(task),{status:'unconfigured'});
  assert.deepEqual(await service.analyze(),{status:'inactive'});
  assert.equal(state.requests.length+state.captures.length,0);
  assert.deepEqual(service.configure({key:config.key}),{status:'invalid_config',field:'endpoint'});
  service.configure(config);
  for(const endpoint of ['http://vision.example.test/test','https://user@vision.example.test/test',
    'https://@vision.example.test','https://user:pass@vision.example.test','https:///vision.example.test',
    'https://vision.example.test//v1','https://vision.example.test/a/..','https://vision.example.test\\api',
    'https://vision.example.test/white space','https://vision.example.test/line\nbreak',
    'https://vision.example.test/' + 'x'.repeat(2048),
    'https://vision.example.test/test?q=secret','https://vision.example.test/test#fragment',
    'https://vision.example.test/test?','https://vision.example.test/test#']){
    assert.deepEqual(service.configure({...config,endpoint}),{status:'invalid_config',field:'endpoint'});
  }
  assert.deepEqual(service.configure({protocol:'unsupported'}),{status:'invalid_config',field:'protocol'});
  assert.deepEqual(service.configure({model:' '}),{status:'invalid_config',field:'model'});
  assert.deepEqual(service.configure({key:'invalid key'}),{status:'invalid_config',field:'key'});
  assert.deepEqual(service.configure({protocol:'openai'}),{status:'invalid_config',field:'protocol_mismatch'});
  const replacement='https://vision.example.test/another/path';
  assert.deepEqual(service.configure({endpoint:replacement}),{status:'invalid_config',field:'key'});
  assert.equal(service.status().endpoint,config.endpoint);
  assert.equal(service.configure({endpoint:replacement,key:'mock-replacement'}).status,'ok');
  assert.deepEqual(service.configure({protocol:'openai'}),{status:'invalid_config',field:'key'});
  assert.equal(service.start(task).status,'ok');await service.analyze();
  assert.equal(state.requests[0].endpoint,replacement);
  assert.equal(state.requests[0].headers['x-api-key'],'mock-replacement');
  assert.ok(!Object.hasOwn(service.status(),'key'));
  assert.deepEqual(make().status(),blank);service.clear();
  assert.deepEqual(service.status(),blank);
});

test('base URLs resolve to the selected protocol route and keep an equivalent receiver on keyless edits', async () => {
  const origin='https://vision.example.test';
  for (const [protocol, route] of [['openai','chat/completions'], ['anthropic','messages']]) {
    const {service, state, task}=fixture();
    const endpoint=origin+'/v1/'+route;
    assert.equal(service.configure({...config,endpoint:origin,protocol,model:'codex'}).endpoint,endpoint);
    for (const equivalent of [origin+'/', origin+'/v1', origin+'/v1/', endpoint]) {
      assert.equal(service.configure({endpoint:equivalent}).endpoint,endpoint);
    }
    for (const different of [origin+'/proxy/v1', 'https://other.example.test', origin+':8443']) {
      assert.deepEqual(service.configure({endpoint:different}),{status:'invalid_config',field:'key'});
    }
    assert.equal(service.start(task).status,'ok');
    await service.analyze();
    assert.equal(state.requests[0].endpoint,endpoint);
    assert.equal(state.requests[0].body.model,'codex');
    const proxy=origin+'/gateway/provider/v1';
    assert.equal(service.configure({endpoint:proxy+'/',key:'replacement'}).endpoint,proxy+'/'+route);
    assert.equal(service.configure({endpoint:proxy}).endpoint,proxy+'/'+route);
    for (const custom of ['/model/invoke','/custom/'+route+'/', '/v10', '/My%20Model/generate']) {
      assert.equal(service.configure({endpoint:origin+custom,key:'replacement'}).endpoint,origin+custom);
    }
    const otherRoute=protocol==='openai' ? 'messages' : 'chat/completions';
    assert.deepEqual(service.configure({endpoint:proxy+'/'+otherRoute+'/',key:'replacement'}),
      {status:'invalid_config',field:'protocol_mismatch'});
  }
});

test('OpenAI protocol uses bearer auth, declared URL and multimodal chat input, returns classification only',async t=>{
  const {options,make,task}=fixture(t);
  const endpoint='https://vision.example.test/custom/chat/completions';
  options.request=async payload=>{
    assert.equal(payload.endpoint,endpoint);assert.equal(payload.headers.Authorization,'Bearer mock-key');
    assert.equal(payload.headers['x-api-key'],undefined);assert.equal(payload.body.messages[0].role,'system');
    const content=payload.body.messages[1].content;
    assert.deepEqual(JSON.parse(content[0].text),task);
    assert.match(content[1].image_url.url,/^data:image\/jpeg;base64,/);
    return {statusCode:200,data:{choices:[{message:{content:'off_task'}}]}};
  };
  const service=make();service.configure({...config,protocol:'openai',endpoint});service.start(task);
  assert.deepEqual(await service.analyze(),{status:'ok',assessment:'off_task'});
});

test('HTTPS transport rejects redirects, bounds response bodies and exposes only classified provider errors',async t=>{
  const {options,state,task,make}=fixture(t);
  delete options.request;
  const {EventEmitter}=require('node:events');
  const {Readable}=require('node:stream');
  let code=302,bytes=Buffer.alloc(0),calls=0;
  t.mock.method(require('node:https'),'request',(url,init,onResponse)=>{
    calls++;
    assert.equal(url,config.endpoint);
    assert.equal(init.headers['x-api-key'],'mock-key');
    assert.equal(init.headers['anthropic-version'],'2023-06-01');
    const outgoing=new EventEmitter();
    outgoing.end=body=>{
      assert.equal(JSON.parse(body).messages[0].content[1].source.media_type,'image/jpeg');
      const response=Readable.from([bytes]);response.statusCode=code;
      response.headers={location:'https://vision.example.test/redirected'};onResponse(response);
    };
    return outgoing;
  });
  const service=make();service.configure(config);service.start(task);
  assert.deepEqual(await service.analyze(),{status:'service_error'});assert.equal(calls,1);
  state.time+=60000;code=200;bytes=Buffer.alloc(16385);
  assert.deepEqual(await service.analyze(),{status:'unavailable'});
  const missingModel=JSON.stringify({error:{code:'model_not_found',message:'private provider text'}});
  for (const [httpStatus,body,status] of [
    [404,missingModel,'model_not_found'],
    [400,'{"error":{"type":"invalid_model"}}','model_not_found'],
    [422,'{"code":"invalid_model"}','model_not_found'],
    [404,'{"error":{"message":"model_not_found"}}','endpoint_not_found'],
    [404,missingModel.padEnd(5000),'endpoint_not_found'],
    [404,'<html>Not found</html>','endpoint_not_found'],
    [405,'','endpoint_not_found'],
    [400,'{"error":{"type":"other"}}','request_rejected'],
    [422,'broken JSON','request_rejected'],
    [429,missingModel,'rate_limited'],
    [500,missingModel,'service_error'],
    [401,missingModel,'auth_error'],
    [403,missingModel,'auth_error']
  ]) {
    state.time+=60000;
    code=httpStatus;
    bytes=Buffer.from(body);
    service.start(task);
    assert.deepEqual(await service.analyze(),{status});
    if (status==='auth_error') assert.equal(service.status().active,false);
  }
});

test('panel shown before enumeration, during enumeration or immediately before upload suppresses frames',async()=>{
  const {options,electron,state,make,task}=fixture();
  let visible=true,resolveCapture;
  options.canCapture=()=>!visible;
  const service=make();service.configure(config);service.start(task);
  assert.deepEqual(await service.analyze(),{status:'panel_open'});
  assert.equal(state.captures.length,0);
  visible=false;
  electron.desktopCapturer.getSources=()=>new Promise(resolve=>{resolveCapture=resolve;});
  const frame=service.analyze();
  visible=true;resolveCapture(state.sources);
  assert.deepEqual(await frame,{status:'panel_open'});
  visible=false;state.time+=60000;
  state.sources[1].thumbnail.toJPEG=()=>{visible=true;return Buffer.from('mock');};
  electron.desktopCapturer.getSources=async()=>state.sources;
  assert.deepEqual(await service.analyze(),{status:'panel_open'});
  assert.equal(state.requests.length,0);assert.equal(service.status().active,true);
});

test('configuration panel may abort an in-flight request; stop for lock or clear wins over cancellation',async()=>{
  const {options,state,make,task}=fixture();
  let signal;
  options.request=payload=>{signal=payload.signal;return new Promise(()=>{});};
  const service=make();service.configure(config);
  for(const action of ['cancelFrame','stop','clear']){
    service.start(task);state.time+=60000;
    const frame=service.analyze();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(signal.aborted,false);service.cancelFrame();
    if(action!=='cancelFrame')service[action]();
    assert.equal(signal.aborted,true);
    assert.deepEqual(await frame,{status:action==='cancelFrame'?'panel_open':'inactive'});
    assert.equal(service.status().active,action==='cancelFrame');
  }
  assert.equal(service.status().configured,false);
});

test('macOS undecided screen access exposes permission recovery and never captures',async()=>{
  const {state,service,task}=fixture();
  service.configure(config);state.access='not-determined';
  assert.deepEqual(service.start(task),{status:'denied'});
  assert.deepEqual(await service.analyze(),{status:'inactive'});
  assert.equal(state.requests.length+state.captures.length,0);
});

test('both protocols send ordered, bounded history only within the active step and time window',async()=>{
  for(const protocol of ['openai','anthropic']){
    const {state,options,make,task}=fixture();
    let bytes='a';
    state.sources[1].thumbnail.toJPEG=()=>Buffer.from(bytes);
    const batches=[];
    options.request=async ({body})=>{
      const [text,...parts]=body.messages.at(-1).content;
      const prompt=JSON.parse(text.text);
      const data=parts.map(p=>Buffer.from(p.source?.data || p.image_url.url.split(',')[1],'base64').toString()).join('');
      batches.push(data);
      assert.deepEqual(prompt.secondsAgo,parts.length===1?undefined:parts.map((_,i)=>(parts.length-1-i)*60));
      const content=JSON.stringify({relation:'aligned',change:'progress',novelty:'new'});
      return {statusCode:200,data:protocol==='openai'?{choices:[{message:{content}}]}:{content:[{type:'text',text:content}]}};
    };
    const service=make();
    service.configure({...config,endpoint:'https://vision.example.test',protocol});
    service.start({...task,multiFrame:true});
    for(const letter of 'abcde'){
      bytes=letter; state.time+=60000;
      const out=await service.analyze();
      assert.deepEqual(out,letter==='a'?{status:'ok',assessment:'aligned'}:{status:'ok',assessment:'aligned',scene:'progress'});
    }
    state.time+=90001;bytes='f';await service.analyze();
    service.stop();service.start({...task,multiFrame:true,step:'next step'});
    state.time+=60000;bytes='g';await service.analyze();
    service.configure({...config,endpoint:'https://other.example.test',protocol});
    service.start({...task,multiFrame:true});
    state.time+=60000;bytes='h';await service.analyze();
    assert.deepEqual(batches,['a','ab','abc','abcd','bcde','f','g','h']);
    assert.equal(service.status().frames,undefined);
  }
});

test('a cancelled request is never reused as visual context',async()=>{
  const {state,options,make,task}=fixture();
  let bytes='cancelled';
  state.sources[1].thumbnail.toJPEG=()=>Buffer.from(bytes);
  options.request=async ({body})=>{
    if(bytes==='cancelled')return new Promise(()=>{});
    const parts=body.messages[0].content;
    assert.equal(parts.length,2);
    assert.equal(Buffer.from(parts[1].source.data,'base64').toString(),'current');
    return {statusCode:200,data:{content:[{type:'text',text:'aligned'}]}};
  };
  const service=make();service.configure(config);service.start({...task,multiFrame:true});
  const request=service.analyze();
  await new Promise(resolve=>setImmediate(resolve));service.cancelFrame();
  assert.equal((await request).status,'panel_open');
  bytes='current';state.time+=60000;
  assert.equal((await service.analyze()).status,'ok');
});

test('repeated unproductive attempts require independent evidence and no new result',async()=>{
  const classify=async(content,change='repeat',novelty='same',relation='aligned')=>{
    const {service,state,task}=fixture();
    service.configure(config);service.start({...task,multiFrame:true});
    state.answer=JSON.stringify({relation,change,novelty});
    const results=[];
    for(const letter of content){
      state.time+=60000;
      state.sources[1].thumbnail.toJPEG=()=>Buffer.from(letter);
      const value=await service.analyze();
      results.push(value.scene||value.assessment);
    }
    return results;
  };
  assert.deepEqual(await classify('ABAB'),['aligned','aligned','aligned','loop']);
  assert.deepEqual(await classify('AAAA'),Array(4).fill('aligned'));
  assert.deepEqual(await classify('ABAB','explore','same'),['aligned','explore','explore','explore']);
  assert.deepEqual(await classify('ABAB','repeat','new'),Array(4).fill('aligned'));
  assert.deepEqual(await classify('ABAB','repeat','same','off_task'),Array(4).fill('off_task'));
  assert.deepEqual(await classify('ABAB','repeat','same','uncertain'),Array(4).fill('uncertain'));
});

test('small peripheral changes are not evidence of repeated attempts',()=>{
  const {classify,fingerprint}=require('../backend/services/focus/api/screen-sequence.cjs');
  const frames=[0,1,2,3].map(n=>{
    const bitmap=Buffer.alloc(48*30*4,0);
    bitmap.fill(255,0,n*4);
    const grid=fingerprint({resize:()=>({toBitmap:()=>bitmap})});
    return {grid,jpeg:Buffer.from([n]),repeat:true};
  });
  assert.equal(classify(frames,{relation:'aligned',change:'repeat',novelty:'same'}),'aligned');
});

test('structured output strictly excludes transcripts and untrusted fields',async()=>{
  const {service,state,task}=fixture();
  service.configure(config);service.start({...task,multiFrame:true});
  const valid={relation:'aligned',change:'still',novelty:'unknown'};
  for(const extra of [{transcript:'private text'},{change:'anything'},{relation:'forged'},{novelty:'invented'}]){
    state.time+=60000;state.answer=JSON.stringify({...valid,...extra});
    assert.deepEqual(await service.analyze(),{status:'invalid_response'});
  }
  state.time+=60000;
  state.answer='```json\n'+JSON.stringify(valid)+'\n```';
  assert.deepEqual(await service.analyze(),{status:'ok',assessment:'aligned'});
  assert.equal(state.requests.at(-1).body.messages[0].content.length,2);
});

test('结果只属于本次配置，忽略中断和限速，重新配置后恢复待验证',async()=>{
  const {service,state,task}=fixture();
  service.configure(config);service.start(task);
  assert.equal(service.status().verification,undefined);
  await service.analyze();service.stop();assert.equal(service.status().verification,'ok');
  service.start(task);await service.analyze();assert.equal(service.status().verification,'ok');
  state.time+=60000;state.answer='sensitive raw data';await service.analyze();
  assert.equal(service.status().verification,'invalid_response');
  assert.doesNotMatch(JSON.stringify(service.status()),/sensitive|mock-key/);
  service.configure(config);assert.equal(service.status().verification,undefined);
});

test('single-frame is the default, history is opt-in and never spans steps, even with identical names',async()=>{
  for (const multiFrame of [undefined,true]){
    const {state,options,make,task}=fixture();
    const rows=[];
    options.memory={append:entry=>rows.push(entry)};
    const service=make();
    service.configure(config);
    service.start({...task,started:100,memory:true,multiFrame});
    const read=async(step,stepIndex)=>{
      state.time+=60000;
      state.sources[1].thumbnail.toJPEG=()=>Buffer.from('mock '+state.time);
      state.answer=JSON.stringify({relation:'aligned',change:'explore',novelty:'new',summary:'第 64 页'});
      const v=await service.analyze({started:100,step,stepIndex});
      assert.equal(v.status,'ok');
      return v.scene||v.assessment;
    };
    const scenes=[];
    for(const [step,id] of [['读图',0],['读图',0],['读图',1],['核对',1],['核对',1]])scenes.push(await read(step,id));
    assert.deepEqual(state.requests.map(r=>r.body.messages[0].content.length-1),multiFrame?[1,2,1,1,2]:[1,1,1,1,1]);
    assert.deepEqual(scenes,multiFrame?['aligned','explore','aligned','aligned','explore']:Array(5).fill('aligned'));
    assert.equal(rows.length,5);
    assert(rows.every(r=>r.summary==='第 64 页'));
    assert.equal(rows.at(-1).step,'核对');
    assert(!JSON.stringify(rows).includes('jpeg'));
  }
});

test('combined mode accepts legacy formats and redacts unrelated summaries, rejects extra fields',async()=>{
  const {state,options,make,task}=fixture();
  const rows=[];
  options.memory={append:entry=>rows.push(entry)};
  const service=make();service.configure(config);
  service.start({...task,memory:true,multiFrame:true,started:100});
  for(const [reply,ok] of [
    [{assessment:'aligned',summary:'第 64 页'},true],
    [{relation:'mixed',change:'unknown',novelty:'unknown'},true],
    [{relation:'off_task',change:'still',novelty:'same',summary:'私聊内容'},true],
    [{relation:'aligned',change:'progress',novelty:'new',summary:'mock-key'},true],
    [{relation:'aligned',change:'progress',novelty:'new',summary:'允许摘要',transcript:'私聊内容'},false]
  ]){
    state.time+=60000;state.answer=JSON.stringify(reply);
    assert.equal((await service.analyze()).status,ok?'ok':'invalid_response');
  }
  assert.equal(rows.length,4);
  assert.equal(rows[0].summary,'第 64 页');
  assert.doesNotMatch(JSON.stringify(rows),/私聊内容|mock-key/);
});

test('10 秒模式按授权频率限流，四帧按秒计时，间隔超过 40 秒重置',async()=>{
  const {service,state,task}=fixture();
  service.configure(config);
  const start=()=>service.start({...task,intervalSeconds:10,multiFrame:true});
  assert.equal(start().status,'ok');
  state.answer=JSON.stringify({relation:'aligned',change:'still',novelty:'same'});
  const read=async ms=>{state.time+=ms;return (await service.analyze()).status;};
  assert.equal(await read(10000),'ok');
  assert.equal(await read(9999),'throttled');
  assert.equal(await read(1),'ok');
  assert.equal(await read(10000),'ok');
  assert.equal(await read(10000),'ok');
  const images=()=>state.requests.at(-1).body.messages[0].content;
  assert.deepEqual(JSON.parse(images()[0].text).secondsAgo,[30,20,10,0]);
  assert.equal(await read(40001),'ok');
  assert.equal(images().length,2);
  service.stop();start();
  assert.equal(await read(9999),'throttled');
  assert.equal(await read(1),'ok');
  assert.equal(state.captures.length,6);
});

test('official presets send supported image blocks and never transfer a key between providers',async()=>{
  const {providers,providerId}=require('../frontend/pages/attention/vision-settings.js');
  const {options,make,task,state:clock}=fixture();
  const requests=[];
  options.request=async p=>{
    requests.push(p);
    return {statusCode:200,data:{content:[{type:'text',text:'aligned'}],choices:[{message:{content:'aligned'}}]}};
  };
  const service=make();
  for(const [id,url,protocol] of [
    ['openai','https://api.openai.com/v1/chat/completions','openai'],
    ['claude','https://api.anthropic.com/v1/messages','anthropic'],
    ['gemini','https://generativelanguage.googleapis.com/v1beta/openai/chat/completions','openai'],
    ['deepseek','https://api.deepseek.com/chat/completions','openai']
  ]){
    const preset=providers[id];
    assert.equal(preset.endpoint,url);
    assert.equal(preset.protocol,protocol);
    assert.equal(providerId({...preset,model:'alternate'}),id);
    assert.equal(providerId({...preset,endpoint:url+'/proxy'}),'custom');
    assert.equal(service.configure(preset).field,'key');
    assert.equal(service.configure({...preset,key:id+'-secret'}).status,'ok');
    assert.equal(service.start(task).status,'ok');
    const result=await service.analyze();
    assert.equal(result.status,'ok');
    const {headers,endpoint,body}=requests.at(-1);
    assert.equal(endpoint,url);
    assert.equal(body.model,preset.model);
    assert.equal(headers['x-api-key']||headers.Authorization,id==='claude'?'claude-secret':'Bearer '+id+'-secret');
    assert.equal(body.messages.at(-1).content[1].type,id==='claude'?'image':'image_url');
    assert.deepEqual(body.thinking,id==='deepseek'?{type:'disabled'}:undefined);
    service.stop();clock.time+=60000;
  }
});
