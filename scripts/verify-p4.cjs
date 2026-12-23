'use strict';
const fs=require('node:fs'), path=require('node:path'), os=require('node:os'), assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const phases=['save','resume','undo','review'];
if (!process.versions.electron) {
  const {spawnSync}=require('node:child_process');
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'traceattention-p4-'));
  const env={...process.env,TRACE_P4_PROFILE:profile};
  delete env.ELECTRON_RUN_AS_NODE;
  try{
    for(const phase of phases){
      const child=spawnSync(require('electron'),['--user-data-dir='+profile,__filename,'--review-phase='+phase],
        {cwd:root,env,windowsHide:true,timeout:90000,stdio:'inherit'});
      if(child.error || child.status!==0)throw child.error || Error('Failed at '+phase);
      assert(fs.existsSync(path.join(profile,phase+'.ok')),'No result for '+phase);
    }
    console.log('P4 desktop verified across four launches.');
  } finally {
    fs.rmSync(profile,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  }
} else {
  const {app,BrowserWindow,dialog,screen}=require('electron');
  const phase=app.commandLine.getSwitchValue('review-phase');
  const profile=app.commandLine.getSwitchValue('user-data-dir');
  assert(profile && profile===process.env.TRACE_P4_PROFILE && phases.includes(phase));
  app.setPath('userData',profile);app.setAppPath(root);
  app.on('browser-window-created',(_,w)=>{w.showInactive=()=>{};});
  const wait=ms=>new Promise(r=>setTimeout(r,ms));
  dialog.showErrorBox=(t,m)=>{console.error(t,m);app.exit(1);};
  async function go(){
    require('../backend/services/system/api/main.js');
    await app.whenReady();
    let panel;
    for(let i=0;i<140;i++){
      panel=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/attention/index.html') && !w.webContents.isLoadingMainFrame());
      if(panel)break;
      await wait(120);
    }
    assert(panel,'No panel loaded');
    assert.equal(app.getPath('userData'),profile);
    if(phase==='save'){
      const pet=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/attention-pet/pet.html'));
      console.log('Native window metrics',screen.getDisplayMatching(panel.getBounds()).scaleFactor,pet?.getContentSize(),panel.getContentSize());
    }
    function operate(phase) {
      const el=id=>document.getElementById(id);
      const check=(test,msg)=>{if(!test)throw Error(msg+' '+el('view').innerText);};
      const data=()=>JSON.parse(localStorage.getItem('traceattention.workspace.v1')||'{}');
      const pick=n=>{
        const select=el('quick-task');select.value='1-'+n;
        select.dispatchEvent(new Event('change',{bubbles:true}));
      };
      const click=(action,error=false)=>{
        if(action==='start')el('enable-sampling').checked=false; // No desktop reads in the workflow test.
        const b=document.querySelector('[data-action="'+action+'"]');
        check(b,'Missing '+action);b.click();
        check(error || !el('notice').innerText,el('notice').innerText);
        check(el('view').scrollWidth<=el('view').clientWidth+1,'Horizontal overflow after '+action);
      };
      const has=text=>el('view').textContent.includes(text);
      if(phase==='save'){
        check(!data().active && !data().anchor,'Profile already in use');
        pick(0);check(has('通读并修改'),'Preview');click('home');
        pick(0);click('start');click('work-menu');click('pause');
        el('previous').value='第 64 页';el('next').value='   ';click('save-anchor',true);
        check(el('notice').textContent.includes('第一步') && el('previous').value==='第 64 页' && !data().anchor,'Required field');
        el('next').value='写出第一段';click('save-anchor');click('jump-0');
        click('load');el('next').value='草稿';click('defer');
        check(data().anchor.step==='写出第一段','Defer changed saved step');
      }else if(phase==='resume'){
        click('load');check(el('previous').value==='第 64 页' && el('next').value==='写出第一段','Lost progress');
        click('resume');check(has('第 64 页') && has('第 2 / 3 步') && data().active.queue.join()==='通读并修改','Queue duplicated');
        click('complete');el('next').value='补出处';click('next');click('replace-step');
        check(data().active.step==='补出处','Replace');
      }else if(phase==='undo'){
        click('resume-active');click('undo-step');
        check(data().active.step==='通读并修改' && has('第 3 / 3 步'),'Undo');
        click('complete');el('next').value='补一条引用';click('finish-step');
        check(has('待做 1') && el('followup').value==='补一条引用','Missing newly entered pending step');
        click('back');click('complete');click('finish-step');check(has('待做 0') && has('已完成 2') && has('跳过 1'),'Totals');
        el('notes').value='验收笔记';el('followup').value='校对引文';click('save-report');
        pick(1);click('start');click('work-menu');click('pause');click('save-anchor');
        pick(2);click('start');click('work-menu');click('pause');click('save-anchor');
        check(has('读一段材料') && has('处理手头待办'),'Prompt lacks task names');
        click('cancel-anchor');click('save-anchor');click('replace-anchor');
      }else{
        check(data().reports[0].notes==='验收笔记' && data().reports[0].followup==='校对引文','Lost notes');
        check(data().reports[0].remaining.length===0 && data().reports[0].changes.length===3,'Lost changes');
        click('restore-backup');click('load');check(has('读一段材料'),'Backup lost');
      }
      return [phase,data().active?.step,data().anchor?.step,data().reports.length];
    }
    const result=await panel.webContents.executeJavaScript('('+operate.toString()+')('+JSON.stringify(phase)+')');
    console.log(result);
    panel.webContents.session.flushStorageData();
    await wait(600);
    fs.writeFileSync(path.join(profile,phase+'.ok'),JSON.stringify(result));
  }
  go().then(()=>app.exit(0),e=>{console.error(e);app.exit(1);});
}
