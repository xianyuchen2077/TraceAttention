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
    console.log('Screen vision verified: exploration, off-task and repeated attempts across two separate tasks, default feedback and opt-out, clean relaunch.');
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
  function syntheticDesktop(version){
    // Two colored title bars, two editor canvases, and synthetic lines. No display pixels.
    const width=320,height=180,bitmap=Buffer.alloc(width*height*4);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const left=x<160, local=x%160, title=y<20, line=y%15<3 && local>8 && local<60+version*20;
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
      getDisplays:()=>[electron.screen.getPrimaryDisplay()],
      activity:{
        permissionStatus: () => ({status:'ok'}),
        sample() { throw Error('Unexpected local activity sample'); }
      },
      makeVision(_electron,production){
        const images=[0,1,2,3,0,3,0,3].map(syntheticDesktop);
        const service=createScreenVision({
          desktopCapturer:{async getSources(options){
            assert.deepEqual(options.types,['screen']);reads++;
            return [{display_id:String(production.getDisplay().id),thumbnail:images[reads-1]}];
          }},
          systemPreferences:{getMediaAccessStatus:()=> 'granted'}
        },{...production,now:()=>hostNow,request:async payload=>{
          assert.equal(payload.endpoint,'https://vision.example.test/v1/chat/completions');
          assert.equal(payload.headers.Authorization,'Bearer smoke-only-secret');
          const [text,...frames]=payload.body.messages[1].content;
          assert(JSON.parse(text.text).step);
          const offset = requests < 4 ? 0 : 4;
          assert.equal(frames.length,requests-offset+1);
          if(frames.length>1)assert.deepEqual(JSON.parse(text.text).secondsAgo,
            frames.map((_,i)=>(frames.length-1-i)*(offset===0?60:10)));
          frames.forEach((frame,i)=>assert.equal(frame.image_url.url,'data:image/jpeg;base64,'+images[offset+i].toJPEG(70).toString('base64')));
          requests++;
          const relation = [3,4].includes(requests)?'off_task':'aligned';
          const change = ({2:'explore',6:'progress',8:'repeat'})[requests] || 'unknown';
          const novelty = change==='repeat'?'same':change==='unknown'?'unknown':'new';
          const journal=requests>4;
          assert.equal(payload.body.messages[0].content.includes('summary'),journal);
          const content=JSON.stringify({relation,change,novelty,...(journal?{summary:'第 64 页，泡茶图'}:{})});
          return {statusCode:200,data:{choices:[{message:{content}}]}};
        }});
        return {...service,analyze(progress){rendererAttempts++;return service.analyze(progress);}};
      }
    });
    const getWindow=suffix=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith(suffix));
    const panel=getWindow('/attention/index.html'),pet=getWindow('/attention-pet/pet.html');
    assert(panel && pet);
    pet.setIgnoreMouseEvents(true);
    const js=code=>panel.webContents.executeJavaScript(code);
    const preview = async (win,name) => {
      if (!process.env.TRACEATTENTION_PREVIEW_RHYTHM) return;
      await pause(200);
      const directory = path.join(root,'.cache');
      fs.mkdirSync(directory,{recursive:true});
      fs.writeFileSync(path.join(directory,name+'-rhythm.png'),(await win.capturePage()).toPNG());
    };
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
    await recordsJs("document.getElementById('nav-api').click()");
    await until(()=>recordsJs("!document.getElementById('api-fields').disabled"),'Settings did not load');
    for(const field of ['endpoint','protocol','model','key'])
      assert.equal(await recordsJs("document.getElementById('api-"+field+"').value"),'');
    for (const [id,domain,protocol] of [['openai','api.openai.com','openai'],['claude','api.anthropic.com','anthropic'],
        ['gemini','generativelanguage.googleapis.com','openai'],['deepseek','api.deepseek.com','openai'],['custom','','']]){
      const response=await recordsJs(`(()=>{
          const get=name=>document.getElementById('api-'+name);
          get('key').value='discard-me';
          get('provider').value='${id}';
          get('provider').dispatchEvent(new Event('change',{bubbles:true}));
          const url=get('endpoint').value;
          return [url?new URL(url).hostname:'',get('protocol').value,!!get('model').value,
            get('endpoint').readOnly,get('protocol').disabled,get('key').value,get('destination').textContent.includes(url)];
        })()`);
      assert.deepEqual(response,[domain,protocol,!!domain,!!domain,!!domain,'',true]);
    }
    assert.equal(reads+requests,0);
    await recordsJs(`(()=>{
      const provider=document.getElementById('api-provider');
      provider.value='gemini';provider.dispatchEvent(new Event('change',{bubbles:true}));
      document.getElementById('api-key').value='test-preset-only';
      document.getElementById('api-form').requestSubmit();
    })()`);
    await until(()=>js("!!document.getElementById('vision-consent')"),'Preset did not reach task card');
    await until(()=>recordsJs("!document.getElementById('api-fields').disabled"),'Preset remained disabled');
    assert.equal(await js("document.getElementById('vision-key')"),null);
    assert.equal((await status()).active,false);assert.equal(reads+requests,0);
    await recordsJs(`(()=>{
      const provider=document.getElementById('api-provider');
      provider.value='custom';provider.dispatchEvent(new Event('change',{bubbles:true}));
      const form=document.getElementById('api-form');
      document.getElementById('api-key').value='a-different-provider';
      document.getElementById('api-preset').click();
      if (document.getElementById('api-key').value || document.getElementById('api-model').value!=='gpt-6-luna' ||
          !document.getElementById('api-destination').textContent.includes('https://apiclaude.cc/v1/chat/completions'))
        throw Error('Preset did not reset credentials and preview destination');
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
    await js(`(()=>{
      const el=id=>document.getElementById('vision-'+id);
      if(el('period').value!=='10' || el('multi').checked || !el('memory').checked)throw Error('Unexpected capture defaults');
      el('consent').click();
      el('multi').click();
      if(el('consent').checked || !el('scope').textContent.includes('1 至 4'))throw Error('Scope changed without reconsent');
      el('period').value='180';el('period').dispatchEvent(new Event('change',{bubbles:true}));
      if(!el('multi').disabled || el('multi').checked)throw Error('History should be disabled for 3 min');
      el('period').value='60';el('period').dispatchEvent(new Event('change',{bubbles:true}));
      el('multi').click();el('memory').click();
    })()`);
    await action('vision-start');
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
    const trail=()=>pet.webContents.executeJavaScript("Array.from(document.querySelectorAll('#trail .beat'),n=>n.dataset.scene).join(',')");
    await until(async()=>await trail()==='aligned','Missing initial rhythm node');
    await tick(1);
    await until(async()=>await trail()==='aligned,explore','Missing change to exploration');
    await tick(60000);
    await until(async()=>await trail()==='aligned,explore,off_task','Missing change to off_task');
    assert.equal(await badge(),'屏幕分析中');
    await tick(60000);
    await until(async()=>await badge()==='视觉待核对','Two off-task verdicts did not raise visual reminder');
    assert.equal(await trail(),'aligned,explore,off_task');
    assert.equal(requests,4);assert.equal(reads,4);
    assert(!(await js('JSON.stringify(localStorage)')).includes('off_task'));
    await preview(pet,'pet');
    await cat();await until(()=>js("!!document.querySelector('[data-action=continuing]')"),'Visual reminder did not open');
    await preview(panel,'check');
    const keeping=()=>js("document.getElementById('keep-check').checked");
    assert.equal(await keeping(),true);
    await js("document.getElementById('keep-check').click()");
    await action('custom-check');
    assert.equal(await keeping(),false);
    await action('cancel-custom');
    assert.equal(await keeping(),false);
    await action('continuing');
    assert(await js("document.querySelector('[data-action=work-rhythm]').getBoundingClientRect().bottom<=innerHeight"));
    await preview(panel,'step');
    await action('work-rhythm');
    assert.equal(await js("document.querySelectorAll('.rhythm-chart li').length"),3);
    assert.equal(await js("document.querySelector('[data-rhythm-index]').value"),'');
    await js(`(()=>{
      const select=document.querySelector('[data-rhythm-index]');
      select.value='exploring';
      select.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    assert(await js("document.querySelector('#view').scrollWidth<=document.querySelector('#view').clientWidth"));
    await preview(panel,'card');
    await action('work-current');await action('vision-open');
    await until(()=>js("!!document.querySelector('#vision-consent:not(:disabled)')"),'Consent not available');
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
      return /可能偏离 2 次/.test(text) && /视觉核对 1 次/.test(text) && /已回应 1 次/.test(text) && /查资料/.test(text);
    },'Saved records did not show synthetic assessments, personal label and one answered reminder');
    const review = getWindow('/attention/records.html');
    assert.equal(await review.webContents.executeJavaScript("document.querySelectorAll('.rhythm-chart li').length"),3);
    await preview(review,'records');
    assert.equal((await status()).configured,true);
    assert(!(await js('JSON.stringify(localStorage)')).includes('smoke-only-secret'));
    assert(!Object.hasOwn(await status(),'key'));
    assert.equal(reads,4);assert.equal(requests,4);
    assert(!fs.existsSync(path.join(profile,'study-memory')));
    review.close();
    await until(()=>review.isDestroyed(),'Records window stayed open');
    await js("(()=>{const s=document.getElementById('quick-task');s.selectedIndex=1;s.dispatchEvent(new Event('change',{bubbles:true}));})()");
    await js("document.getElementById('enable-sampling').checked=false");
    await action('start');await action('vision-open');
    await until(()=>js("!!document.querySelector('#vision-consent:not(:disabled)')"),'Second task did not request fresh consent');
    assert.equal(await js("document.getElementById('vision-consent').checked"),false);
    assert.equal(await js("document.getElementById('vision-multi').checked"),false);
    await js("document.getElementById('vision-multi').click()");
    await js("document.getElementById('vision-consent').click()");
    await action('vision-start');
    await until(()=>!panel.isVisible(),'Second task card did not collapse');
    await pause(850);
    for (const expected of ['aligned','aligned,progress','aligned,progress,aligned','aligned,progress,aligned,loop']) {
      await tick(10000);
      await until(async()=>await trail()===expected,'Missing sequence '+expected);
    }
    assert.equal(await badge(),'视觉待核对');
    await cat();
    await until(()=>js("document.body.innerText.includes('换个思路')"),'Missing loop check');
    assert.equal(await js("document.getElementById('keep-check').checked"),true);
    await action('thinking');await action('work-rhythm');
    assert.equal(await js("document.querySelector('[data-rhythm-index]').value"),'thinking');
    assert.equal(await js("document.querySelectorAll('.rhythm-chart li').length"),4);
    assert.equal(reads,8);assert.equal(requests,8);
    const dir=path.join(profile,'study-memory');
    const files=fs.readdirSync(dir);
    assert.equal(files.length,1);
    const markdown=fs.readFileSync(path.join(dir,files[0]),'utf8');
    assert.equal(markdown.match(/泡茶图/g)?.length,4);
    assert.doesNotMatch(markdown,/base64|smoke-only-secret|image_url/);
  }
  verify().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
}
