'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'traceattention-verify-'));
  try {
    const env = {...process.env, TRACEATTENTION_VERIFY_PROFILE: profile};
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawnSync(require('electron'), ['--user-data-dir=' + profile, __filename], {
      cwd: root, stdio: 'inherit', timeout: 130000, env
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally { fs.rmSync(profile, {recursive:true, force:true, maxRetries:10, retryDelay:200}); }
} else {
  const {app, BrowserWindow} = require('electron');
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function wait(probe, limit, message) {
    const deadline = Date.now() + limit;
    do {
      const result = await probe();
      if (result) return result;
      await sleep(200);
    } while (Date.now() < deadline);
    throw Error(message);
  }
  async function verify() {
    const profile = app.commandLine.getSwitchValue('user-data-dir');
    assert(profile && process.env.TRACEATTENTION_VERIFY_PROFILE, 'Missing isolated smoke-test profile');
    const actual = fs.realpathSync(profile);
    assert.equal(path.relative(fs.realpathSync(process.env.TRACEATTENTION_VERIFY_PROFILE), actual), '');
    assert.equal(path.relative(fs.realpathSync(os.tmpdir()), path.dirname(actual)), '');
    assert(path.basename(actual).startsWith('traceattention-verify-'));
    app.setPath('userData', profile);
    app.setAppPath(root);
    require('../backend/services/system/api/main.js');
    const windowFor = suffix => BrowserWindow.getAllWindows().find(win =>
      win.webContents.getURL().endsWith(suffix) && !win.webContents.isLoadingMainFrame());
    const pet = await wait(() => windowFor('/attention-pet/pet.html'), 25000, 'Pet did not load');
    const panel = await wait(() => windowFor('/attention/index.html'), 25000, 'Task card did not load');
    const catClick = () => pet.webContents.executeJavaScript("document.getElementById('pet').click()");
    const panelJS = async source => {
      const result = await panel.webContents.executeJavaScript('(async()=>{try{return {value:await (' + source + ')};}catch(e){return {error:e.stack || String(e)};}})()');
      if (result.error) throw Error(result.error);
      return result.value;
    };
    assert.match(await panelJS('document.title'), /^TraceAttention\b/, 'Task card title must use the product name');
    await catClick();
    await wait(() => panel.isVisible(), 2000, 'Cat did not open task card');
    await panelJS(`(() => {
      const click = action => document.querySelector('[data-action="'+action+'"]').click();
      document.getElementById('raw').value = ['Electron 实机验收','参考材料'].join(String.fromCharCode(10));
      click('plan'); click('suggest'); click('choose-mode');
      document.querySelector('[data-mode="explore"]').click(); click('choose-step');
      document.getElementById('step').value = '检查后台提醒';
      click('setup');
      if (document.getElementById('enable-sampling').checked) throw Error('Sampling was not disabled');
      document.getElementById('frequency').value = '1'; click('start');
      if (!document.querySelector('#live-summary')) throw Error('Session was not started');
    })()`);
    await panelJS('window.traceattention.hidePanel()');
    assert.equal(panel.isVisible(), false);
    const start = Date.now();
    await wait(async () => {
      assert.equal(panel.isVisible(), false);
      return pet.webContents.executeJavaScript("(()=>{const badge=document.getElementById('status');return !badge.hidden && badge.dataset.kind==='reminder' && badge.textContent==='待检查'})()");
    }, 83000, 'No visible reminder badge after one minute');
    const hiddenSeconds = (Date.now()-start)/1000;
    assert(hiddenSeconds >= 58);
    await catClick();
    await wait(() => panel.isVisible() && panelJS("!!document.querySelector('[data-action=continuing]')"), 3000, 'Reminder did not open check');
    const report = await panelJS(`(() => {
      const click = action => document.querySelector('[data-action="'+action+'"]').click();
      click('continuing'); click('work-menu'); click('end'); click('save-report'); click('reports');
      return [...document.querySelectorAll('details')].some(d=>d.textContent.includes('Electron 实机验收') && /定时 1 次，持续活动 0 次，已回应 1 次/.test(d.textContent));
    })()`);
    assert.equal(report, true, 'Saved report did not confirm timed reminder and response');
    console.log(JSON.stringify({ok:true, chrome:process.versions.chrome, electron:process.versions.electron, hiddenSeconds, sampling:'disabled', badge:'待检查', timed:1, answered:1}));
  }
  verify().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}
