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
    console.log('Screen vision verified: synthetic two-window image, two assessments, one answered reminder, clean relaunch.');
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
    const profile=fs.realpathSync(app.commandLine.getSwitchValue('user-data-dir'));
    assert.equal(path.relative(profile,fs.realpathSync(process.env.TRACEATTENTION_VISION_PROFILE)), '');
    assert.equal(path.dirname(profile),fs.realpathSync(os.tmpdir()));
    assert(path.basename(profile).startsWith('traceattention-vision-'));
    app.setPath('userData',profile);app.setAppPath(root);
    let hostNow=1700000000000, reads=0, requests=0, rendererAttempts=0;
    await startAttention(electron,{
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
          const [text,frame]=payload.body.messages[1].content;
          assert(JSON.parse(text.text).step);
          assert.equal(frame.image_url.url,'data:image/jpeg;base64,'+image.toJPEG(70).toString('base64'));
          requests++;
          return {statusCode:200,data:{choices:[{message:{content:'off_task'}}]}};
        }});
        return {...service,analyze(){rendererAttempts++;return service.analyze();}};
      }
    });
    const getWindow=suffix=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith(suffix));
    const panel=getWindow('/attention/index.html'),pet=getWindow('/attention-pet/pet.html');
    assert(panel && pet);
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
    await blank();
    if(process.env.TRACEATTENTION_VISION_PHASE==='relaunch'){
      assert.equal(reads+requests,0);return;
    }
    // Install the isolated renderer clock before vision-ui captures Date.now.
    const debuggerClient=panel.webContents.debugger;
    debuggerClient.attach('1.3');
    await debuggerClient.sendCommand('Page.enable');
    await debuggerClient.sendCommand('Page.addScriptToEvaluateOnNewDocument',{source:
      'globalThis.__smokeNow=1700000000000;Date.now=()=>globalThis.__smokeNow;'});
    const loaded=new Promise(resolve=>panel.webContents.once('did-finish-load',resolve));
    panel.reload();await loaded;debuggerClient.detach();
    await cat();await until(()=>panel.isVisible(),'Task card did not open');
    await js("(()=>{const s=document.getElementById('quick-task');s.selectedIndex=1;s.dispatchEvent(new Event('change',{bubbles:true}));})()");
    await action('start');
    const currentStep=()=>js("document.querySelector('#view .focus h2')?.textContent");
    const stepBeforeHide=await currentStep();assert(stepBeforeHide);
    await action('hide-panel');await until(()=>!panel.isVisible(),'Task card did not collapse');
    await cat();await until(()=>panel.isVisible(),'Cat did not reopen the collapsed task card');
    assert.equal(await currentStep(),stepBeforeHide);
    await action('vision-open');
    await until(()=>js("!!document.querySelector('#vision-endpoint:not(:disabled)')"),'Vision setup did not load');
    for(const name of ['endpoint','model','key','protocol'])assert.equal(await js("document.getElementById('vision-"+name+"').value"),'');
    await action('reports');
    await until(()=>{
      const w=getWindow('/attention/records.html');
      return w && w.isVisible();
    },'Records window did not open');
    const recordsWindow=getWindow('/attention/records.html');
    const recordsJs=code=>recordsWindow.webContents.executeJavaScript(code);
    assert.equal(await recordsJs("document.querySelector('#nav-records').getAttribute('aria-current')"),'page');
    assert.equal(await recordsJs("document.getElementById('api-page').hidden"),true);
    assert.equal(await recordsJs("!window.traceattention && !('visionStart' in window.traceattentionSettings) && !('visionAnalyze' in window.traceattentionSettings)"),true);
    await recordsJs("document.getElementById('nav-api').click()");
    await until(()=>recordsJs("!document.getElementById('api-fields').disabled"),'Settings did not load');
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
    await until(()=>js("!!document.getElementById('vision-consent') && document.getElementById('vision-endpoint').value==='https://vision.example.test/v1/chat/completions'"),'Task card did not receive the settings configuration');
    await until(()=>recordsJs("!document.getElementById('api-fields').disabled && !document.getElementById('api-clear').disabled"),'Settings application did not finish');
    assert.equal(await recordsJs("document.getElementById('api-key').value"),'');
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
    await until(()=>js("!document.getElementById('vision-consent') && document.getElementById('vision-endpoint').value===''"),'Task card did not receive cleared settings');
    await blank();assert.equal(reads+requests,0);
    assert.equal(await recordsJs("document.getElementById('api-page').getBoundingClientRect().height>0"),true);
    await action('reports');
    await until(()=>recordsWindow.isVisible() && recordsJs("document.getElementById('records-page').getBoundingClientRect().height>0 && document.getElementById('api-page').hidden && document.getElementById('nav-records').getAttribute('aria-current')==='page'"),'Reopening records did not show the records page');
    const closed=new Promise(resolve=>recordsWindow.once('closed',resolve));
    recordsWindow.close();await closed;
    const configure=async()=>{
      await js("(()=>{for(const [name,value] of Object.entries({endpoint:'https://vision.example.test/v1',model:'mock-model',protocol:'openai',key:'smoke-only-secret'}))document.getElementById('vision-'+name).value=value;})()");
      await action('vision-configure');
      await until(()=>js("!!document.querySelector('#vision-consent:not(:disabled)')"),'Configuration did not complete');
      assert.equal(await js("document.getElementById('vision-key').value"),'');
    };
    await configure();await action('vision-start');
    assert.equal(panel.isVisible(),true);assert.equal((await status()).active,false);
    assert.equal(reads+requests,0);
    await js("document.getElementById('vision-consent').click()");
    await action('vision-start');await until(()=>!panel.isVisible(),'Consented start did not hide task card');
    await until(async()=>await badge()==='屏幕分析中','Cat did not show active vision');
    await pause(850); // Production compositor-settling guard after hiding the task card.
    const tick=async delta=>{
      hostNow+=delta;
      await js('globalThis.__smokeNow+='+delta+';tick()');
    };
    await tick(59999);assert.equal(rendererAttempts,0);
    await tick(1);await until(()=>requests===1,'First synthetic frame was not analyzed');
    await tick(59999);assert.equal(rendererAttempts,1);
    assert.equal((await js('window.traceattention.visionAnalyze()')).status,'throttled');
    assert.equal(reads,1);assert.equal(requests,1);
    await tick(1);await until(async()=>await badge()==='视觉待核对','Second synthetic verdict did not raise visual reminder');
    assert.equal(requests,2);assert.equal(reads,2);
    await cat();await until(()=>js("!!document.querySelector('[data-action=continuing]')"),'Visual reminder did not open');
    await action('continuing');await action('vision-open');
    await until(()=>js("!!document.querySelector('[data-action=vision-clear]:not(:disabled)')"),'Clear not available');
    await action('vision-clear');await until(async()=>!(await status()).configured,'Clear did not clear runtime credentials');
    await blank();
    await until(()=>js("!!document.querySelector('#vision-endpoint:not(:disabled)')"),'Cleared form not ready');
    await configure(); // Leave in-memory credentials set; the next process must start empty.
    await action('work-current');await action('work-menu');await action('end');await action('save-report');await action('reports');
    await until(async()=>{
      const records=getWindow('/attention/records.html');
      if(!records?.isVisible())return false;
      const text=await records.webContents.executeJavaScript(`(()=>{
        const row=document.querySelector('#records details');
        if(!row || !row.getBoundingClientRect().height)return '';
        if(!row.open)row.querySelector('summary').click();
        return row.innerText;
      })()`);
      return /可能偏离 2 次/.test(text) && /视觉核对 1 次/.test(text) && /已回应 1 次/.test(text);
    },'Saved records did not show two synthetic assessments and one answered reminder');
    assert.equal((await status()).configured,true);
    assert(!(await js('JSON.stringify(localStorage)')).includes('smoke-only-secret'));
    assert(!Object.hasOwn(await status(),'key'));
    assert.equal(reads,2);assert.equal(requests,2);
  }
  verify().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}
