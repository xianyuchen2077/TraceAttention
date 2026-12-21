'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createAttentionVision}=require('../frontend/pages/attention/vision-ui.js');

function setup({giveMoreTime,observe}={}){
  let now=1000, calls=0, reminders=0, stopped=0, reply, hostStopped;
  const results=[];
  const saved={configured:true,endpoint:'https://test.invalid/analyze',protocol:'openai',model:'fixture'};
  const bridge={
    onVisionStopped:fn=>{hostStopped=fn;},visionStatus:async()=>saved, visionConfigure:async()=>({status:'ok',...saved}),
    visionStart:async()=>({status:'ok',display:'Fixture screen'}),
    visionAnalyze:async()=>{calls++;return await reply;},
    visionClear:async()=>({status:'ok'}),visionStop:async()=>{stopped++;return {status:'ok'};}
  };
  const ui=createAttentionVision(bridge,{clock:()=>now,changed(){},giveMoreTime,
    result:(...args)=>{results.push(args[0]);observe?.(...args);},remind:()=>reminders++});
  return {ui,results,bridge,hostStop:()=>hostStopped(),pass:(ms=60000)=>{now+=ms;},set:v=>reply=v,counts:()=>({calls,reminders,stopped})};
}

test('默认每 10 秒分析一次，收起前和未到期不截屏，长时间中断会重新计数',async()=>{
  const x=setup(),task={started:12,goal:'复习',step:'看图'};
  let approved;
  x.bridge.visionStart=async input=>{approved=input;return {status:'ok'};};
  await x.ui.load();await x.ui.start(task,true,{memory:true,multiFrame:true});
  assert.equal(approved.intervalSeconds,10);
  assert.equal(approved.multiFrame,true);
  assert.match(x.ui.state().message,/10 秒/);
  x.set({status:'ok',assessment:'off_task',memory:'saved'});
  const tick=async(ms,blocked=false)=>{x.pass(ms);await x.ui.tick(blocked,task);};
  await tick(9999);await tick(1,true);assert.equal(x.counts().calls,0);
  await tick(0);await tick(9999);assert.equal(x.counts().calls,1);
  await tick(1);assert.equal(x.counts().calls,2);assert.equal(x.counts().reminders,1);
  await tick(10000);await tick(40001);assert.equal(x.counts().reminders,1);
  await tick(10000);assert.equal(x.counts().reminders,2);
});

test('no screen work without an explicit session consent or before the selected interval',async()=>{
  const x=setup();
  assert.equal(createAttentionVision({},{}),null);
  for(const field of ['model','endpoint','protocol']) assert.equal(x.ui.state()[field],'');
  await x.ui.load();
  await x.ui.start({goal:'g',step:'s'},false);
  x.pass();await x.ui.tick(false);assert.equal(x.counts().calls,0);
  await x.ui.start({goal:'g',step:'s'},true);
  await x.ui.tick(false);x.pass();await x.ui.tick(true);
  assert.equal(x.counts().calls,0);
  x.set({status:'panel_open'});await x.ui.tick(false);
  assert.deepEqual(x.results,[]);assert.equal(x.ui.state().active,true);
  assert.equal(x.counts().calls,1);
});

test('requires two consecutive off-task classifications; mixed and uncertain reset the sequence',async()=>{
  const x=setup();await x.ui.load();await x.ui.start({goal:'g',step:'s'},true);
  for(const assessment of ['off_task','mixed','off_task','uncertain','aligned','off_task','off_task']){
    x.set({status:'ok',assessment});x.pass(10000);await x.ui.tick(false);
  }
  assert.equal(x.counts().reminders,1);
  assert.equal(x.ui.state().connectionProblem,false);
  assert.deepEqual(x.results,['off_task','mixed','off_task','uncertain','aligned','off_task','off_task']);
});

test('only one request at once; stop discards a late result, configuration can be cleared',async()=>{
  const x=setup();await x.ui.load();await x.ui.start({goal:'g',step:'s'},true);x.pass();
  let finish;x.set(new Promise(resolve=>finish=resolve));
  const work=x.ui.tick(false);x.pass();await x.ui.tick(false);
  x.ui.stop();finish({status:'ok',assessment:'off_task'});await work;
  assert.deepEqual(x.results,[]);assert.equal(x.counts().calls,1);assert.equal(x.counts().stopped,1);
  await x.ui.clear();
  assert.equal(x.ui.state().configured,false);assert.equal(x.ui.state().endpoint,'');
});

test('a multi-frame loop prompts gently, while a familiar pattern grants one extra reading',async()=>{
  for(const familiar of [true,false]){
    const scenes=[];
    const x=setup({giveMoreTime:()=>familiar,observe:(relation,scene,at)=>scenes.push([relation,scene,at])});
    await x.ui.load();await x.ui.start({goal:'g',step:'s'},true,{minutes:1});
    async function read(scene){
      x.set({status:'ok',assessment:scene==='off_task'?scene:'aligned',scene});
      x.pass();await x.ui.tick(false);
    }
    await read('progress');await read('explore');
    assert.equal(x.counts().reminders,0);
    await read('loop');
    assert.deepEqual(scenes.at(-1),['aligned','loop',181000]);
    assert.equal(x.counts().reminders,familiar?0:1);
    if(familiar)await read('loop');
    await read('off_task');
    x.pass(); // An unsampled minute breaks continuity.
    await read('off_task');
    assert.equal(x.counts().reminders,1);
    await read('off_task');
    assert.equal(x.counts().reminders,familiar?1:2);
    if(familiar)await read('off_task');
    assert.equal(x.counts().reminders,2);
  }
});

test('provider failure counts an error and ends screen analysis without retry',async()=>{
  const x=setup();await x.ui.load();await x.ui.start({goal:'g',step:'s'},true);x.pass();
  x.set({status:'auth_error'});await x.ui.tick(false);x.pass();await x.ui.tick(false);
  assert.deepEqual(x.results,['errors']);assert.equal(x.ui.state().active,false);assert.equal(x.counts().calls,1);
  assert.equal(x.ui.state().connectionProblem,true);
  assert.match(x.ui.state().message,/401 或 403/);
  x.ui.stop();assert.equal(x.ui.state().connectionProblem,false);
});

test('service diagnostics distinguish unknown models from routes, invalid requests and quotas',async()=>{
  for (const [status,expected] of [
    ['model_not_found',/找不到所填的模型.*完整 ID/],
    ['endpoint_not_found',/核对所选协议和最终请求地址中的路径/],
    ['request_rejected',/模型是否支持图像输入/],
    ['rate_limited',/检查配额/]
  ]) {
    const x=setup();await x.ui.load();await x.ui.start({goal:'g',step:'s'},true);
    x.set({status});x.pass();await x.ui.tick(false);
    assert.match(x.ui.state().message,expected);
    assert.equal(x.ui.state().active,false);
  }
});

test('host stop cancels an in-flight classification and never restarts the session',async()=>{
  const x=setup();await x.ui.load();await x.ui.start({goal:'g',step:'s'},true);
  let resolve;x.pass();x.set(new Promise(r=>resolve=r));
  const pending=x.ui.tick(false);x.hostStop();
  assert.equal(x.ui.state().active,false);
  resolve({status:'ok',assessment:'off_task'});await pending;
  assert.deepEqual(x.results,[]);
  assert.equal(x.counts().stopped,0);
});

test('task card submits the rendered fields, identifies the receiver and reconfirms a changed screen',async()=>{
  const vm=require('node:vm'),fs=require('node:fs');
  const controls=new Map(),handlers={},notice={};
  const view={
    insertAdjacentHTML(){},
    set innerHTML(html){
      this.html=html;controls.clear();
      for(const match of html.matchAll(/<input\b([^>]*)>/g)){
        const id=match[1].match(/id="([^"]+)"/)?.[1];
        if(id)controls.set(id,{value:match[1].match(/value="([^"]*)"/)?.[1] || '',checked:false});
      }
      for(const match of html.matchAll(/<select id="([^"]+)">([\s\S]*?)<\/select>/g))
        controls.set(match[1],{value:match[2].match(/value="([^"]+)" selected/)?.[1] || ''});
    }
  };
  const document={querySelector:id=>id==='#view'?view:notice,getElementById:id=>controls.get(id),
    addEventListener:(type,fn)=>handlers[type]=fn,hasFocus:()=>true};
  const preview={display:'测试屏一',displayId:'1'};
  const x=setup();let submitted,configChanged,settingsOpened=0;const starts=[],statuses=[];
  Object.assign(x.bridge,{
    publishStatus:value=>statuses.push({...value}),
    onVisionConfigChanged:fn=>{configChanged=fn;},
    permissionStatus:async()=>({status:'denied'}),
    openRecordingSettings:async()=>{settingsOpened++;return {status:'ok'};},
    visionStatus:async()=>({configured:false,...preview}),
    visionConfigure:async input=>{
      submitted={...input};
      const {endpoint,protocol,model}=input;
      return {status:'ok',configured:true,endpoint,protocol,model,...preview};
    },
    visionStart:async input=>{starts.push({...input});return {status:'display_changed',display:'测试屏二',displayId:'2'};}
  });
  const ctx=vm.createContext({window:{traceattention:x.bridge,addEventListener(){}},document,
    AttentionSession:require('../frontend/pages/attention/session.js'),Date,URL,structuredClone,
    localStorage:{getItem:()=>null,setItem(){}},setInterval(){}});
  for(const name of ['vision-endpoint','vision-settings','vision-ui','attention'])
    vm.runInContext(fs.readFileSync(require.resolve('../frontend/pages/attention/'+name+'.js'),'utf8'),ctx);
  vm.runInContext("session=M.start({mode:'deliver',goal:'goal',step:'step',success:'',items:[]});goto('work')",ctx);
  const click=action=>handlers.click({target:{closest:()=>({dataset:{action}})}});
  assert.equal(statuses.at(-1).reaction,undefined);
  await click('vision-open');
  assert.equal(statuses.at(-1).reaction,'disconnected');
  assert.match(view.html,/id="vision-provider"/);
  for(const label of ['ChatGPT','Claude','Gemini','DeepSeek','自定义 API'])assert.ok(view.html.includes(label));
  assert.match(view.html,/<label>HTTPS 服务地址<input id="vision-endpoint"/);
  assert.match(view.html,/<label>视觉模型 ID<input id="vision-model"/);
  assert.match(view.html,/data-action="vision-recording-settings"/);
  await click('vision-recording-settings');assert.equal(settingsOpened,1);
  const input={endpoint:'https://fixture.invalid/v1',model:'fixture-model',key:'fixture-value',protocol:'openai'};
  for(const [id,value] of Object.entries(input))controls.get('vision-'+id).value=value;
  await click('vision-configure');
  assert.deepEqual(submitted,{...input,endpoint:'https://fixture.invalid/v1/chat/completions',expectedRevision:0});
  assert.match(view.html,/最终请求地址 · https:\/\/fixture\.invalid\/v1\/chat\/completions/);
  assert.match(view.html,/首次屏幕分析时将验证服务响应/);
  assert.match(view.html,/<select id="vision-period"><option value="10">每 10 秒<\/option>/);
  assert.match(view.html,/<details><summary>编辑连接与密钥<\/summary>/);
  assert.match(view.html,/重发最多 3 张旧图/);
  assert.match(view.html,/明文 Markdown/);
  controls.get('vision-consent').checked=true;
  controls.get('vision-protocol').value='anthropic';
  handlers.input({target:{id:'vision-protocol'}});
  assert.equal(controls.get('vision-consent').checked,false);
  await click('vision-configure');
  assert.match(notice.textContent,/路径与所选协议不匹配/);
  assert.equal(submitted.protocol,'openai');
  controls.get('vision-protocol').value='openai';
  assert.equal(statuses.at(-1).reaction,undefined);
  assert.match(view.html,/接收方：<strong>fixture.invalid<\/strong>/);
  assert.match(view.html,/截图范围：测试屏一/);
  assert.ok(!view.html.includes(input.key));
  controls.get('vision-consent').checked=true;
  await click('vision-start');
  assert.deepEqual(starts,[{goal:'goal',step:'step',displayId:'1',expectedRevision:0,intervalSeconds:10}]);
  assert.match(view.html,/截图范围：测试屏二/);
  assert.equal(controls.get('vision-consent').checked,false);
  await click('vision-start');assert.equal(starts.length,1);
  assert.match(notice.textContent,/确认本轮截图/);
  controls.get('vision-consent').checked=true;
  handlers.change({target:{id:'vision-consent',checked:true,dataset:{}}});
  assert.equal(notice.textContent,'');
  await click('vision-start');
  assert.equal(starts[1].displayId,'2');
  controls.get('vision-consent').checked=true;
  x.bridge.visionStatus=async()=>({revision:2,configured:true,endpoint:'https://changed.invalid/api',model:'other',protocol:'openai',...preview});
  await configChanged();
  assert.match(view.html,/changed\.invalid/);
  assert.equal(controls.get('vision-consent').checked,false);
  await click('vision-start');assert.equal(starts.length,2);
});

test('own change signals do not interrupt requests and delayed notifications cannot roll back the receiver',async()=>{
  let notify, config={configured:true,revision:1,model:'first'}, saved, cleared;
  const x=setup(),reads=[];
  Object.assign(x.bridge,{
    onVisionConfigChanged:fn=>{notify=fn;},
    visionStatus:async()=>reads.length?reads.shift():{...config},
    async visionConfigure(input){
      saved=input;config={configured:true,revision:2,model:'second'};
      notify();
      return {status:'ok',...config};
    },
    async visionClear(input){cleared=input;return {status:'config_changed'};}
  });
  const ui=createAttentionVision(x.bridge,{changed(){},result(){},remind(){}});
  await ui.load();
  await ui.configure({model:'second'});
  assert.equal(saved.expectedRevision,1);
  assert.equal(ui.state().revision,2);
  let release;reads.push(new Promise(r=>release=r));
  const late=notify();
  config={configured:true,revision:4,model:'external'};
  await notify();
  release({configured:true,revision:3,model:'obsolete'});
  await late;
  assert.equal(ui.state().model,'external');
  assert.match(ui.state().message,/重新勾选/);
  config={configured:true,revision:5,model:'newer'};
  await ui.clear();
  assert.equal(cleared.expectedRevision,4);
  assert.equal(ui.state().revision,5);
  assert.equal(ui.state().configured,true);
});

test('start rejected for stale consent refreshes the receiver without resending the task',async()=>{
  const x=setup();let starts=0,revision=6;
  Object.assign(x.bridge,{
    visionStatus:async()=>({configured:true,revision,model:'model-'+revision}),
    visionStart:async input=>{starts++;assert.equal(input.expectedRevision,6);revision=7;return {status:'config_changed'};}
  });
  await x.ui.load();
  await x.ui.start({goal:'a',step:'b'},true);
  assert.equal(x.ui.state().model,'model-7');
  assert.equal(x.ui.state().active,false);assert.equal(starts,1);
  await x.ui.start({goal:'a',step:'b'},false);assert.equal(starts,1);
});

test('screen analysis requests macOS consent only after Start and revalidates the original scope',async t=>{
  const task={goal:'g',step:'s'};
  for(const outcome of ['ok','denied','config_changed','display_changed','panel_closed','cancelled']){
    await t.test(outcome,async()=>{
      const x=setup(), starts=[];
      let grant, requests=0;
      Object.assign(x.bridge,{
        permissionStatus:async()=>({status:'pending'}),
        visionStatus:async()=>({configured:true,revision:3,displayId:'primary'}),
        requestPermission:()=>{
          requests++;
          return new Promise(resolve=>{grant=resolve;});
        },
        visionStart:async scope=>{
          starts.push({...scope});
          return starts.length===1 ? {status:'denied'} : {status:outcome};
        }
      });
      await x.ui.load();
      await x.ui.start(task,false);
      assert.equal(requests,0);
      assert.equal(starts.length,0);
      const starting=x.ui.start(task,true);
      await Promise.resolve();
      assert.equal(requests,1);
      await x.ui.start(task,true);
      if(outcome==='cancelled')x.ui.stop();
      grant({status:outcome==='denied'?'denied':'ok'});
      await starting;
      const original={...task,displayId:'primary',expectedRevision:3,intervalSeconds:10};
      assert.deepEqual(starts,outcome==='denied' || outcome==='cancelled' ? [original] : [original,original]);
      assert.equal(requests,1);
      assert.equal(x.ui.state().active,outcome==='ok');
      assert.equal(x.ui.state().denied,outcome==='denied');
    });
  }
});

test('cancelled and restarted attempts share a pending macOS permission request',async()=>{
  const x=setup(), starts=[];
  let resolvePermission, granted=false, requests=0;
  Object.assign(x.bridge,{
    permissionStatus:async()=>({status:'pending'}),
    requestPermission:()=>{requests++;return new Promise(resolve=>{resolvePermission=resolve;});},
    visionStart:async scope=>{starts.push(scope.step);return {status:granted?'ok':'denied'};}
  });
  await x.ui.load();
  const first=x.ui.start({goal:'g',step:'one'},true);
  await Promise.resolve();
  x.ui.stop();
  const second=x.ui.start({goal:'g',step:'two'},true);
  await Promise.resolve();
  assert.equal(requests,1);
  granted=true;
  resolvePermission({status:'ok'});
  await Promise.all([first,second]);
  assert.deepEqual(starts,['one','two','two']);
  assert.equal(x.ui.state().active,true);
});

test('equivalent base addresses reuse only the key for that receiver and protocol',()=>{
  const form=require('../frontend/pages/attention/vision-settings.js');
  const saved={endpoint:'https://fixture.invalid/v1/chat/completions',protocol:'openai'};
  for(const alias of ['https://fixture.invalid','https://fixture.invalid/v1/',saved.endpoint]) {
    assert.deepEqual(form.validate(alias,'openai','vision-test','',saved),
      {input:{endpoint:saved.endpoint,protocol:'openai',model:'vision-test'}});
  }
  assert.match(form.validate('https://fixture.invalid','anthropic','vision-test','',saved).error,/填写密钥/);
  assert.match(form.validate('https://other.invalid','openai','vision-test','',saved).error,/填写密钥/);
  assert.match(form.validate('https://fixture.invalid/v1/messages','openai','vision-test','mock',saved).error,/不匹配/);
  assert.match(form.addressHint('https://fixture.invalid?secret=test','openai'),/查询参数/);
  assert.doesNotMatch(form.addressHint('https://fixture.invalid?secret=test','openai'),/secret=test/);
});

test('首次可能偏离提示进度，第二次触发核对，配置状态区分待验证与失败',async()=>{
  const x=setup(), form=require('../frontend/pages/attention/vision-settings.js');
  await x.ui.load();await x.ui.start({goal:'g',step:'s'},true);
  x.set({status:'ok',assessment:'off_task'});x.pass(10000);await x.ui.tick(false);
  assert.match(x.ui.state().message,/1\/2/);assert.equal(x.counts().reminders,0);
  x.pass(10000);await x.ui.tick(false);assert.equal(x.counts().reminders,1);
  assert.match(form.verificationText(),/待验证/);
  assert.match(form.verificationText('ok'),/验证通过/);
  assert.match(form.verificationText('auth_error'),/密钥/);
});

test('低频只发单张，按所选周期识别连续偏离，错过采样或换步后重新计数',async()=>{
  for(const minutes of [1,3,5,10]){
    const x=setup();let scope;
    x.bridge.visionStart=async input=>{scope=input;return {status:'ok'};};
    const task={started:2,goal:'复习',step:'图表',completed:[],skipped:[]};
    await x.ui.load();await x.ui.start(task,true,{memory:true,multiFrame:true,minutes});
    assert.equal(scope.multiFrame===true,minutes===1);
    x.set({status:'ok',assessment:'off_task',memory:'saved'});
    const sample=async()=>{for(let j=0;j<minutes;j++)x.pass();await x.ui.tick(false,task);};
    await sample();x.pass();await sample();
    assert.equal(x.counts().reminders,0);
    task.completed.push(task.step);
    await sample();assert.equal(x.counts().reminders,0);
    await sample();assert.equal(x.counts().reminders,1);
  }
});

test('已保存的回顾可以推迟一次询问，间隔过长或有新进展时取消延期',async()=>{
  const M=require('../frontend/pages/attention/session.js');
  const start=id=>M.start({...M.starters[1],items:[]},id);
  const reports=Array.from({length:6},(_,i)=>{
    const task=start(i+1);
    M.rhythm.observe(task,'aligned',60000);
    M.rhythm.observe(task,'off_task',120000);
    M.rhythm.mark(task.rhythm.at(-1),i<4?'exploring':'wandering');
    return M.report(i<2?M.completeStep(task,task.queue[0]):task,'');
  });
  for(const minutes of [1,3,5,10]){
    const task=start(999);
    const x=setup({giveMoreTime:()=>M.rhythm.giveMoreTime(task.rhythm,reports),
      observe:(_,scene,at)=>M.rhythm.observe(task,scene,at)});
    await x.ui.load();
    await x.ui.start(task,true,{minutes,memory:true});
    async function sample(assessment){
      x.set({status:'ok',assessment,memory:'saved'});
      for(let i=0;i<minutes;i++)x.pass();
      await x.ui.tick(false,task);
    }
    await sample('aligned');await sample('off_task');await sample('off_task');
    assert.match(x.ui.state().message,/多等一次/);
    await sample('aligned');
    assert.equal(x.counts().reminders,0);
    await sample('off_task');await sample('off_task');
    x.pass();await sample('off_task');
    assert.match(x.ui.state().message,/1\/2/);
    await sample('off_task');assert.equal(x.counts().reminders,0);
    await sample('off_task');assert.equal(x.counts().reminders,1);
    assert.equal(task.rhythm.length,4);
  }
});

test('跨进程时钟误差导致限流时下一秒重试，不空等一整轮',async()=>{
  const x=setup();await x.ui.load();await x.ui.start({goal:'g',step:'s'},true);
  x.set({status:'throttled'});x.pass(10000);await x.ui.tick(false);
  x.set({status:'ok',assessment:'aligned'});x.pass(999);await x.ui.tick(false);
  assert.equal(x.counts().calls,1);
  x.pass(1);await x.ui.tick(false);assert.deepEqual(x.results,['aligned']);
});
