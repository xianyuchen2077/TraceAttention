'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '..');
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));

if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(),'traceattention-vision-'));
  try {
    for (const phase of ['exercise','relaunch']) {
      const env = {...process.env, TRACEATTENTION_VISION_PROFILE:profile, TRACEATTENTION_VISION_PHASE:phase};
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawnSync(require('electron'),['--user-data-dir='+profile,__filename],
        {cwd:root,env,stdio:'inherit',timeout:65000});
      if (child.error) throw child.error;
      if (child.status !== 0) throw Error('Vision smoke failed during '+phase);
    }
    console.log('Verified: editable AI plans, encrypted config restore, six synthetic analyses, reminder, changed step, one automatic text-only review, offline relaunch and planned next task.');
  } finally {fs.rmSync(profile,{force:true,recursive:true,maxRetries:10,retryDelay:200});}
} else {
  const electron = require('electron');
  const {app,BrowserWindow,nativeImage} = electron;
  const {startAttention} = require('../backend/services/system/api/attention-host.cjs');
  const {createScreenVision} = require('../backend/services/focus/api/screen-vision.cjs');
  async function until(probe,message) {
    const deadline=Date.now()+6000;
    do {if(await probe())return;await pause(40);} while(Date.now()<deadline);
    throw Error(message);
  }
  function syntheticDesktop(){
    // Two colored title bars, two editor canvases, and synthetic lines. No display pixels.
    const width=320,height=180,bitmap=Buffer.alloc(width*height*4);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const left=x<160, local=x%160, title=y<20, line=y%15<3 && local>8 && local<120;
      const rgb=title?(left?[65,88,137]:[63,112,78]):line?[90,92,99]:left?[232,238,250]:[237,247,231];
      bitmap.set([rgb[2],rgb[1],rgb[0],255],(y*width+x)*4);
    }
    return nativeImage.createFromBitmap(bitmap,{width,height});
  }
  async function verify(){
    async function demo(win,name){
      if(!process.env.TRACEATTENTION_DEMO_DIR)return;
      await pause(250);
      fs.writeFileSync(path.join(process.env.TRACEATTENTION_DEMO_DIR,name+'.png'),(await win.capturePage()).toPNG());
    }
    const profile=fs.realpathSync(app.commandLine.getSwitchValue('user-data-dir'));
    assert.equal(path.relative(profile,fs.realpathSync(process.env.TRACEATTENTION_VISION_PROFILE)), '');
    assert.equal(path.dirname(profile),fs.realpathSync(os.tmpdir()));
    assert(path.basename(profile).startsWith('traceattention-vision-'));
    app.setPath('userData',profile);app.setAppPath(root);
    const summaries=['第 64 页 · HTA 泡茶示例','第64页 · 泡茶任务的 Plan 0','笔记中的执行顺序','第 64 页 · 泡茶任务图'];
    let hostNow=1797400800000, plans=0, reviews=0, reads=0, requests=0, rendererAttempts=0;
    await startAttention(electron,{
      getDisplays:()=>[electron.screen.getPrimaryDisplay()],
      researchClock:()=>hostNow,
      activity:{
        permissionStatus: () => ({status:'ok'}),
        sample() { throw Error('Unexpected local activity sample'); }
      },
      makeVision(_electron,production){
        const image=syntheticDesktop();
        const service=createScreenVision({
          desktopCapturer:{async getSources(options){
            assert.deepEqual(options.types,['screen']);reads++;
            return [{display_id:String(production.getDisplay().id),thumbnail:image}];
          }},
          systemPreferences:{getMediaAccessStatus:()=> 'granted'}
        },{...production,now:()=>hostNow,request:async payload=>{
          assert.equal(payload.endpoint,'https://vision.example.test/v1/chat/completions');
          assert.equal(payload.headers.Authorization,'Bearer smoke-only-secret');
          if(typeof payload.body.messages[1].content==='string'){
            if(payload.body.messages[0].content.includes('"queue"')){
              assert.deepEqual(JSON.parse(payload.body.messages[1].content),{description:'45 分钟完成作业第二题'});
              plans++;
              const draft={mode:'deliver',goal:'完成第二题',step:'列出已知条件',queue:['计算结果','检查单位'],success:'写出完整解答'};
              return {statusCode:200,data:{choices:[{message:{content:JSON.stringify(draft)}}]}};
            }
            reviews++;
            assert.deepEqual(JSON.parse(payload.body.messages[1].content),summaries.map((text,i)=>({id:i+1,text})));
            const draft={overview:'泡茶示例中的任务分解',question:'你拆出了哪些子任务，哪种排序方法最有用？',steps:['画出泡茶步骤','对照原图'],refs:[1]};
            return {statusCode:200,data:{choices:[{message:{content:JSON.stringify(draft)}}]}};
          }
          assert.equal(payload.body.messages[1].content.length,2,'Default mode must never resend older frames');
          const [text,frame]=payload.body.messages[1].content;
          assert(JSON.parse(text.text).step);
          assert.equal(frame.image_url.url,'data:image/jpeg;base64,'+image.toJPEG(70).toString('base64'));
          requests++;
          assert.match(payload.body.messages[0].content,/summary/);
          assert.match(payload.body.messages[0].content,/操作.*结果/);
          if(requests===3)assert.equal(JSON.parse(text.text).step,'合上材料，用自己的话解释');
          const result=requests<=2?{assessment:'off_task',summary:'unrelated private content'}:
            {assessment:'aligned',summary:summaries[requests-3]};
          return {statusCode:200,data:{choices:[{message:{content:JSON.stringify(result)}}]}};
        }});
        return {...service,analyze(progress){rendererAttempts++;return service.analyze(progress);}};
      }
    });
    const getWindow=suffix=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith(suffix));
    const panel=getWindow('/attention/index.html'),pet=getWindow('/attention-pet/pet.html');
    assert(panel && pet);
    // Allow scripted cat clicks while the test windows pass real desktop clicks through.
    pet.setIgnoreMouseEvents(true);
    const scaled=()=>panel.webContents.executeJavaScript(
      "document.getElementById('panel-scale').value==='150' && Math.abs(document.querySelector('header').getBoundingClientRect().height-48)<1 && Math.abs(innerWidth-402)<3");
    const js=code=>panel.webContents.executeJavaScript(code);
    const action=name=>js('document.querySelector('+JSON.stringify('[data-action="'+name+'"]')+').click()');
    const cat=()=>pet.webContents.executeJavaScript('document.getElementById("pet").click()');
    const badge=()=>pet.webContents.executeJavaScript('document.getElementById("status").textContent');
    const status=()=>js('window.traceattention.visionStatus()');
    const blank=async()=>{
      const value=await status();
      assert.equal(value.configured,false);
      for (const name of ['endpoint','model','protocol'])assert.equal(value[name],'');
      assert(!Object.hasOwn(value,'key'));
    };
    const configure=async()=>{
      await js("window.traceattention.openApi()");
      const settings=getWindow('/attention/records.html');
      const run=code=>settings.webContents.executeJavaScript(code);
      await until(()=>run("!document.getElementById('api-page').hidden && !document.getElementById('api-fields').disabled"),'API page not ready');
      await run(`(()=>{
        const el=id=>document.getElementById('api-'+id);
        el('provider').value='custom';el('provider').dispatchEvent(new Event('change'));
        for(const [name,value] of Object.entries({endpoint:'https://vision.example.test/v1',model:'mock-model',protocol:'openai',key:'smoke-only-secret'})){
          el(name).value=value;el(name).dispatchEvent(new Event('input',{bubbles:true}));
        }
        el('form').requestSubmit();
      })()`);
      await until(async()=>(await status()).configured && await run("!document.getElementById('api-fields').disabled"),'Configuration did not complete');
      assert.equal(await run("document.getElementById('api-key').value"),'');
      settings.hide();
    };
    if(process.env.TRACEATTENTION_VISION_PHASE!=='relaunch')await blank();
    if(process.env.TRACEATTENTION_VISION_PHASE==='relaunch'){
      const restored=await status();
      const file=path.join(profile,'api-config.enc');
      if(process.platform==='win32')assert(fs.existsSync(file));
      assert.equal(restored.configured,fs.existsSync(file));
      assert.equal(restored.active,false);
      assert(!Object.hasOwn(restored,'key'));
      if(restored.configured){
        assert.equal(restored.persistence,'saved');
        assert.equal(restored.model,'mock-model');
        assert(!fs.readFileSync(file).includes('smoke-only-secret'));
      }
      await cat();await until(()=>panel.isVisible(),'Relaunch failed');
      await until(scaled,'Panel zoom did not persist across launches');
      await action('reports');
      await until(()=>getWindow('/attention/records.html')?.isVisible(),'No records after relaunch');
      const win=getWindow('/attention/records.html');
      const run=code=>win.webContents.executeJavaScript(code);
      await run("document.getElementById('nav-research').click()");
      await until(()=>run("document.getElementById('test-rows').innerText.includes('结束测试')"),'Test log not restored');
      assert.equal(await run("document.getElementById('test-toggle').textContent"),'开始记录');
      assert.equal(await run("document.getElementById('nav-memory').innerText.trim()"),'注意力回顾');
      await run("document.getElementById('nav-memory').click()");
      await until(()=>run("document.getElementById('memory-content').innerText.includes('第 64 页')"),'Offline memory reader did not restore the page');
      assert.equal(await run("document.querySelectorAll('#memory-content li').length"),6);
      assert.equal(await run("document.querySelector('#review-note').value"),'再检查顺序');
      assert.equal(await run("document.querySelector('#review-overview').value"),'泡茶示例中的任务分解');
      assert.equal(await run("document.querySelector('#review .review-stats [data-value=off_task]').textContent"),'2');
      await until(()=>js("!!document.querySelector('[data-action=use-review]')"),'No saved plan after relaunch');
      await action('use-review');
      await until(()=>js("!!document.querySelector('[data-action=start]')"),'No start confirmation for review');
      assert.match(await js("document.getElementById('view').innerText"),/画出泡茶步骤/);
      await js("document.getElementById('enable-sampling').checked=false");
      await action('start');
      assert.equal(await js("document.querySelector('#view .focus h2')?.textContent"),'画出泡茶步骤');
      assert.equal(await js("session.queue[0]"),'对照原图');
      assert.equal(reads+requests+reviews,0);return;
    }
    // Install the isolated renderer clock before vision-ui captures Date.now.
    const debuggerClient=panel.webContents.debugger;
    debuggerClient.attach('1.3');
    await debuggerClient.sendCommand('Page.enable');
    await debuggerClient.sendCommand('Page.addScriptToEvaluateOnNewDocument',{source:
      'globalThis.__smokeNow=1797400800000;Date.now=()=>globalThis.__smokeNow;'});
    const loaded=new Promise(resolve=>panel.webContents.once('did-finish-load',resolve));
    panel.reload();await loaded;debuggerClient.detach();
    await cat();await until(()=>panel.isVisible(),'Task card did not open');
    await js("(()=>{const s=document.getElementById('panel-scale');s.value='150';s.dispatchEvent(new Event('change',{bubbles:true}));})()");
    await until(scaled,'Panel did not scale to 150%');
    assert.equal(await js("document.querySelector('[data-action=reports]').textContent"),'更多设置');
    await js("document.getElementById('raw').value='45 分钟完成作业第二题'");
    await action('assist-plan');
    await until(()=>getWindow('/attention/records.html')?.isVisible(),'Planner did not request configuration');
    const settings=getWindow('/attention/records.html');
    await until(()=>settings.webContents.executeJavaScript("!document.getElementById('api-page').hidden"),'Missing API settings');
    assert.equal(await js("document.getElementById('plan-description').value"),'45 分钟完成作业第二题');
    await configure();
    if(process.env.TRACEATTENTION_DEMO_DIR)await demo(panel,'plan-input');
    await action('generate-plan');
    await until(()=>js("!!document.getElementById('plan-mode')"),'Missing generated plan');
    assert.equal(await js("document.getElementById('goal').value"),'完成第二题');
    assert.equal(await js("document.getElementById('step').value"),'列出已知条件');
    assert.equal(await js("document.getElementById('queue').value"),'计算结果\n检查单位');
    assert.equal(await js("document.getElementById('success').value"),'写出完整解答');
    assert.equal(await js("document.getElementById('plan-mode').value"),'deliver');
    assert.equal(reads+requests+reviews,0);
    assert.equal(plans,1);
    assert(!settings.isVisible());
    if(process.env.TRACEATTENTION_DEMO_DIR)await demo(panel,'plan-editor');
    await js("document.getElementById('step').value='先画图'");
    await action('setup');
    assert.match(await js("document.getElementById('view').innerText"),/先画图/);
    await action('home');
    await js("window.traceattention.openApi()");
    await until(()=>settings.webContents.executeJavaScript("!document.getElementById('api-clear').disabled && !document.getElementById('api-fields').disabled"),'Settings not loaded');
    await settings.webContents.executeJavaScript("document.getElementById('api-clear').click()");
    await until(async()=>!(await status()).configured,'Clear failed');
    assert(!fs.existsSync(path.join(profile,'api-config.enc')));
    settings.hide();
    await js("(()=>{const s=document.getElementById('quick-task');s.selectedIndex=2;s.dispatchEvent(new Event('change',{bubbles:true}));})()");
    await js("document.getElementById('enable-sampling').checked=false");
    await action('start');
    const currentStep=()=>js("document.querySelector('#view .focus h2')?.textContent");
    const stepBeforeHide=await currentStep();assert(stepBeforeHide);
    await action('hide-panel');await until(()=>!panel.isVisible(),'Task card did not collapse');
    await cat();await until(()=>panel.isVisible(),'Cat did not reopen the collapsed task card');
    assert.equal(await currentStep(),stepBeforeHide);
    await action('vision-open');
    assert.equal(await js("!document.getElementById('vision-key') && !window.traceattention.visionConfigure"),true);
    await until(()=>{
      const w=getWindow('/attention/records.html');
      return w && w.isVisible();
    },'Records window did not open');
    const recordsWindow=getWindow('/attention/records.html');
    const recordsJs=code=>recordsWindow.webContents.executeJavaScript(code);
    await until(()=>recordsJs("!document.getElementById('api-page').hidden"),'API tab did not open automatically');
    assert.equal(await recordsJs("!window.traceattention && !('visionStart' in window.traceattentionSettings) && !('visionAnalyze' in window.traceattentionSettings)"),true);
    await recordsJs("document.getElementById('nav-research').click()");
    await until(()=>recordsJs("!document.getElementById('test-toggle').disabled"),'Research panel not ready');
    await recordsJs("document.getElementById('test-id').value='P-014';document.getElementById('test-summaries').click();document.getElementById('test-toggle').click()");
    await until(()=>js("document.getElementById('test-recording').innerText.includes('P-014')"),'Trial indicator missing');
    await recordsJs("document.getElementById('nav-api').click()");
    await until(()=>recordsJs("!document.getElementById('api-fields').disabled"),'Settings did not load');
    if(process.env.TRACEATTENTION_DEMO_DIR){
      const preset=id=>recordsJs("(()=>{const field=document.getElementById('api-provider');field.value='"+id+"';field.dispatchEvent(new Event('change'));scrollTo(0,0)})()");
      await preset('gemini');
      await demo(recordsWindow,'api-settings');
      await preset('custom');
    }
    for(const field of ['endpoint','protocol','model','key'])
      assert.equal(await recordsJs("document.getElementById('api-"+field+"').value"),'');
    await recordsJs(`(()=>{
      const form=document.getElementById('api-form');
      for(const [name,value] of Object.entries({endpoint:'https://vision.example.test',model:'mock-model',protocol:'openai',key:'smoke-only-secret'})){
        const input=document.getElementById('api-'+name);
        input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));
      }
      if (!document.getElementById('api-destination').textContent.endsWith('/v1/chat/completions')) throw Error('Missing resolved address preview');
      form.requestSubmit();
    })()`);
    await until(()=>js("!!document.getElementById('vision-consent') && document.getElementById('view').innerText.includes('vision.example.test')"),'Task card did not receive the settings configuration');
    await until(()=>recordsJs("!document.getElementById('api-fields').disabled && !document.getElementById('api-clear').disabled"),'Settings application did not finish');
    assert.equal(await recordsJs("document.getElementById('api-key').value"),'');
    assert.match(await recordsJs("document.getElementById('api-status').textContent"),/待验证/);
    await recordsJs("document.getElementById('nav-records').click();document.getElementById('nav-api').click()");
    await until(()=>recordsJs("document.getElementById('api-status').textContent.includes('待验证')"),'Unverified state lost on return');
    assert.equal((await status()).active,false);assert.equal(reads+requests,0);
    // A stale complete URL must not cross protocols or carry its saved key.
    await recordsJs(`(()=>{
      const protocol=document.getElementById('api-protocol');
      protocol.value='anthropic';protocol.dispatchEvent(new Event('input',{bubbles:true}));
      if (!document.getElementById('api-key').required || !document.getElementById('api-destination').textContent.includes('不匹配')) throw Error('Missing protocol conflict');
      document.getElementById('api-key').value='unused-test-key';
      document.getElementById('api-form').requestSubmit();
    })()`);
    assert.match(await recordsJs("document.getElementById('api-status').textContent"),/不匹配/);
    assert.equal((await status()).protocol,'openai');
    await recordsJs("document.getElementById('api-clear').click()");
    await until(()=>js("!document.getElementById('vision-consent') && !document.getElementById('vision-endpoint')"),'Task card did not receive cleared settings');
    await blank();assert.equal(reads+requests,0);
    assert.equal(await recordsJs("document.getElementById('api-page').getBoundingClientRect().height>0"),true);
    await action('reports');
    await until(()=>recordsWindow.isVisible() && recordsJs("document.getElementById('records-page').getBoundingClientRect().height>0 && document.getElementById('api-page').hidden && document.getElementById('nav-records').getAttribute('aria-current')==='page'"),'Reopening records did not show the records page');
    const closed=new Promise(resolve=>recordsWindow.once('closed',resolve));
    recordsWindow.close();await closed;
    await configure();
    await until(()=>js("!!document.querySelector('#vision-consent:not(:disabled)')"),'Consent not ready');
    assert.match(await js("document.getElementById('view').innerText"),/待验证/);
    await js("document.getElementById('vision-consent').click();document.getElementById('vision-memory').click()");
    assert.equal(await js("document.getElementById('vision-consent').checked"),false);
    await js("document.getElementById('vision-memory').click()");
    if(process.env.TRACEATTENTION_DEMO_DIR){
      await js("document.getElementById('vision-memory').closest('label').scrollIntoView({block:'start'})");
      await demo(panel,'capture-consent');
    }
    await action('vision-start');
    assert.equal(panel.isVisible(),true);assert.equal((await status()).active,false);
    assert.equal(reads+requests,0);
    await js("document.getElementById('vision-consent').click()");
    assert.equal(await js("document.getElementById('notice').textContent"),'');
    await action('vision-start');await until(()=>!panel.isVisible(),'Consented start did not hide task card');
    await until(async()=>await badge()==='屏幕分析中','Cat did not show active vision');
    await pause(850); // Production compositor-settling guard after hiding the task card.
    const tick=async delta=>{
      hostNow+=delta;
      await js('globalThis.__smokeNow+='+delta+';tick()');
    };
    assert.match(await js("document.getElementById('vision-controls').innerText"),/每 10 秒/);
    await tick(9999);assert.equal(rendererAttempts,0);
    await tick(1);await until(()=>requests===1,'First synthetic frame was not analyzed');
    await tick(9999);assert.equal(rendererAttempts,1);
    assert.equal((await js('window.traceattention.visionAnalyze()')).status,'throttled');
    assert.equal(reads,1);assert.equal(requests,1);
    await tick(1);await until(async()=>await badge()==='视觉待核对','Second synthetic verdict did not raise visual reminder');
    assert.equal(requests,2);assert.equal(reads,2);
    await cat();await until(()=>js("!!document.querySelector('[data-action=continuing]')"),'Visual reminder did not open');
    assert.match(await js("document.getElementById('view').innerText"),/连续两次/);
    assert.equal(await js("document.getElementById('keep-check').checked"),true);
    await action('misclassified');
    assert.equal((await status()).active,true);
    await action('complete');await action('next');
    assert.equal(await currentStep(),'合上材料，用自己的话解释');
    await action('hide-panel');await until(()=>!panel.isVisible(),'Panel remained open');
    await pause(850);await tick(10000);
    await until(()=>requests===3,'Memory did not continue into the second step');
    await until(()=>js("document.querySelector('#vision-controls')?.innerText.includes('第 64 页')"),'No visible summary');
    for(const [i,item] of summaries.entries()){
      if(!i)continue;
      await tick(10000);
      await until(()=>js("document.querySelector('#vision-controls')?.innerText.includes("+JSON.stringify(item)+")"),'No summary for '+item);
    }
    const memoryDir=path.join(profile,'study-memory');
    const files=fs.readdirSync(memoryDir);
    assert.deepEqual(files,['study-1797400800000.md']);
    const raw=fs.readFileSync(path.join(memoryDir,files[0]),'utf8');
    assert.doesNotMatch(raw,/private content|smoke-only-secret|base64/);
    assert.match(raw,/合上材料，用自己的话解释.*第 64 页/);
    await cat();await until(()=>panel.isVisible(),'Failed to reopen');
    await action('vision-stop');
    await until(()=>js("document.getElementById('study-hint')?.innerText.includes('第 64 页')"),'Task hint not loaded from Markdown');
    await until(async()=>!(await status()).active,'Manual stop did not stop capture');
    await action('vision-open');
    await until(()=>js("!!document.querySelector('#vision-consent:not(:disabled)')"),'Consent not available');
    assert.match(await js("document.getElementById('view').innerText"),/验证通过/);
    await action('reports');
    await until(()=>getWindow('/attention/records.html')?.isVisible(),'Reopen settings');
    const second=getWindow('/attention/records.html');
    await second.webContents.executeJavaScript("document.getElementById('nav-api').click()");
    await until(()=>second.webContents.executeJavaScript("document.getElementById('api-status').textContent.includes('验证通过')"),'Verified state absent from settings');
    second.hide();
    await action('work-current');await action('work-menu');await action('end');
    await until(()=>js("document.getElementById('study-hint')?.innerText.includes('本轮概览')"),'No local overview');
    await action('save-report');await action('reports');
    await until(async()=>{
      const records=getWindow('/attention/records.html');
      if(!records?.isVisible())return false;
      const text=await records.webContents.executeJavaScript(`(()=>{
        const row=document.querySelector('#records details');
        if(!row || !row.getBoundingClientRect().height)return '';
        if(!row.open)row.querySelector('summary').click();
        return row.innerText;
      })()`);
      return /判断有误/.test(text) && /可能偏离 2 次/.test(text) && /视觉核对 1 次/.test(text) && /已回应 1 次/.test(text);
    },'Saved records did not show two synthetic assessments and one answered reminder');
    assert.equal((await status()).configured,true);
    assert(!(await js('JSON.stringify(localStorage)')).includes('smoke-only-secret'));
    assert(!Object.hasOwn(await status(),'key'));
    const inRecords=code=>second.webContents.executeJavaScript(code);
    const click=id=>inRecords("document.getElementById('"+id+"').click()");
    await until(()=>inRecords("!!document.querySelector('#records [data-study-id]:not([hidden])')"),'No direct link to this round');
    await inRecords("document.querySelector('#records [data-study-id]').click()");
    await until(()=>inRecords("document.getElementById('review-source')?.textContent==='AI 复盘草稿'"),'Review was not generated automatically');
    assert.equal(reviews,1);
    assert.match(await inRecords("document.getElementById('review-question').value"),/子任务.*排序方法/);
    assert.match(await inRecords("document.getElementById('review-steps').value"),/画出泡茶步骤/);
    assert.equal(await inRecords("!!document.getElementById('review-preview')"),false);
    assert.equal(await inRecords("document.getElementById('memory-select').value"),'1797400800000');
    assert.equal(await inRecords("document.querySelectorAll('#memory-round .rhythm-chart li').length"),2);
    assert.match(await inRecords("document.querySelector('#memory-round .rhythm-chart time').textContent"),/\d\d:\d\d:30$/);
    assert.match(await inRecords("document.getElementById('memory-round').innerText"),/已完成 1.*待做 2/s);
    assert.match(await inRecords("document.getElementById('memory-round').innerText"),/还在做/);
    assert.match(await inRecords("document.getElementById('review-repeats').innerText"),/出现 3 次.*再现 1 次/);
    const stats=await inRecords("document.querySelector('#review .review-stats').innerText");
    assert.match(stats,/AI 可能偏离\s*2\s*次/);
    assert.match(stats,/AI 核对\s*1 次/);
    assert.match(stats,/33.3%/);
    assert.equal(await inRecords("document.querySelectorAll('.review-stats .review-ring circle').length"),2);
    await inRecords("document.querySelector('.review-stats').scrollIntoView({block:'start'})");
    await demo(second,'review-charts');
    await inRecords("document.getElementById('review-source').scrollIntoView({block:'start'})");
    await demo(second,'study-review');
    await inRecords("document.getElementById('review-note').value='再检查顺序';document.getElementById('review-note').dispatchEvent(new Event('input',{bubbles:true}))");
    await click('nav-records');
    await inRecords("document.querySelector('#records [data-study-id]').click()");
    assert.equal(await inRecords("document.getElementById('review-note').value"),'再检查顺序');
    assert.equal(reviews,1);
    await click('review-plan');
    await until(()=>js("!!document.querySelector('[data-action=use-review]')"),'No saved plan on task card');
    assert.match(fs.readFileSync(path.join(memoryDir,'review-1797400800000.md'),'utf8'),/画出泡茶步骤/);
    assert(!JSON.stringify(await js("JSON.stringify(localStorage)")).includes('再检查顺序'));
    assert.equal(await inRecords("document.documentElement.scrollWidth<=window.innerWidth"),true);
    await inRecords("document.getElementById('review-save-status').scrollIntoView({block:'center'})");
    assert.equal(await inRecords("document.getElementById('nav-memory').getBoundingClientRect().top>=0"),true);
    await click('nav-research');
    await until(()=>inRecords("document.getElementById('test-rows').innerText.includes('保存复盘')"),'Review event missing');
    await click('test-toggle');
    await until(()=>inRecords("document.getElementById('test-rows').innerText.includes('结束测试')"),'Test was not stopped');
    await until(()=>js("document.getElementById('test-recording').hidden"),'Test indicator remained visible');
    const data=await inRecords("window.traceattentionSettings.research('query')");
    assert.equal(data.tests.length,1);
    assert.equal(data.tests[0].participant,'P-014');
    assert.equal(data.rows.filter(row=>row.event==='observation').length,6);
    for(const name of ['reminder','response','mark','step_done','report_save','vision_start','vision_stop'])
      assert(data.rows.some(row=>row.event===name),'Missing event '+name);
    assert.match(JSON.stringify(data),/第 64 页/);
    assert.doesNotMatch(JSON.stringify(data),/smoke-only-secret|再检查顺序|base64|https:/);
    assert.equal(await inRecords("document.documentElement.scrollWidth<=innerWidth"),true);
    await demo(second,'data-center');
    assert.equal(reads,6);assert.equal(requests,6);assert.equal(reviews,1);
  }
  verify().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}
