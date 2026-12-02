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
      cwd: root, stdio: 'inherit', timeout: 260000, env
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally { fs.rmSync(profile, {recursive:true, force:true, maxRetries:10, retryDelay:200}); }
} else {
  const {app, BrowserWindow, ipcMain, screen} = require('electron');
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
    // Electron provides a setter, but no getter for the native mouse-ignore flag.
    // Observe calls while forwarding their arguments unchanged to the real window.
    const ignoresMouse = new WeakMap();
    app.on('browser-window-created', (_event, win) => {
      const nativeSetter = win.setIgnoreMouseEvents.bind(win);
      win.setIgnoreMouseEvents = (...args) => {
        const result = nativeSetter(...args);
        ignoresMouse.set(win, args[0]);
        return result;
      };
    });
    require('../backend/services/system/api/main.js');
    const windowFor = suffix => BrowserWindow.getAllWindows().find(win =>
      win.webContents.getURL().endsWith(suffix) && !win.webContents.isLoadingMainFrame());
    const pet = await wait(() => windowFor('/attention-pet/pet.html'), 25000, 'Pet did not load');
    const panel = await wait(() => windowFor('/attention/index.html'), 25000, 'Task card did not load');
    const companion = await wait(() => windowFor('/attention-pet/companion.html'), 25000, 'Cursor companion did not load');
    assert.equal(companion.isFocusable(), false, 'Cursor companion must not accept focus');
    assert.equal(ignoresMouse.get(companion), true, 'Cursor companion did not enable native mouse pass-through');
    const readCompanion = () => companion.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('#pet'), image = el.querySelector('img');
      return {pose:el.dataset.pose, src:image.src, loaded:image.complete && image.naturalWidth > 0};
    })()`);
    const catClick = () => pet.webContents.executeJavaScript("document.getElementById('pet').click()");
    const panelJS = async source => {
      const result = await panel.webContents.executeJavaScript('(async()=>{try{return {value:await (' + source + ')};}catch(e){return {error:e.stack || String(e)};}})()');
      if (result.error) throw Error(result.error);
      return result.value;
    };
    const readPose = () => pet.webContents.executeJavaScript(`(() => {
      const button = document.querySelector('#pet');
      const image = button.querySelector('img');
      return {pose:button.dataset.pose, src:image.src, image:new URL(image.src).hash.slice(1),
        badge:document.querySelector('#status').textContent, label:button.getAttribute('aria-label'), focusable:!button.disabled && button.tabIndex >= 0,
        loaded:image.complete && image.naturalWidth > 0};
    })()`);
    async function expectPose(reason) {
      await wait(async () => {
        const [state, mini] = await Promise.all([readPose(), readCompanion()]);
        if (!mini.loaded || mini.pose !== state.pose || mini.src !== state.src) return false;
        return state.pose === reason && state.image === reason && state.loaded && state.focusable && state.label.includes('核对') &&
          state.badge === (reason === 'timed' ? '待检查' : '切换待核对');
      }, 4000, 'Missing accessible pose: ' + reason);
    }
    async function expectAnswered(reason) {
      await wait(async () => {
        const [state, mini] = await Promise.all([readPose(), readCompanion()]);
        if (!mini.loaded || mini.pose !== state.pose || mini.src !== state.src) return false;
        return !!state.pose && state.pose !== reason && state.image === state.pose && state.focusable && !!state.label;
      }, 4000, 'Reminder pose remained after answer: ' + reason);
    }
    assert.match(await panelJS('document.title'), /^TraceAttention\b/, 'Task card title must use the product name');
    const docked = pet.getBounds();
    const work = screen.getDisplayMatching(docked).workArea;
    await catClick();
    await wait(() => panel.isVisible(), 2000, 'Cat did not open task card');
    assert.deepEqual(pet.getBounds(), docked, 'Opening task card moved the docked cat');
    const card = panel.getBounds();
    assert(card.x >= work.x && card.y >= work.y &&
      card.x + card.width <= work.x + work.width + 1 &&
      card.y + card.height <= work.y + work.height + 1, 'Task card extends outside work area');
    const bottomDocked = Math.abs(docked.y + docked.height - work.y - work.height) <= 3;
    if (bottomDocked) assert(card.y + card.height <= docked.y + 1, 'Bottom-docked cat needs the card above it');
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
    await expectPose('timed');
    await catClick();
    await wait(() => panel.isVisible() && panelJS("!!document.querySelector('[data-action=continuing]')"), 3000, 'Reminder did not open check');
    await panelJS("document.querySelector('[data-action=continuing]').click()");
    await expectAnswered('timed');
    const report = await panelJS(`(() => {
      const click = action => document.querySelector('[data-action="'+action+'"]').click();
      click('work-menu'); click('end'); click('save-report'); click('reports');
      return [...document.querySelectorAll('details')].some(d=>d.textContent.includes('Electron 实机验收') && /定时 1 次，持续活动 0 次，已回应 1 次/.test(d.textContent));
    })()`);
    assert.equal(report, true, 'Saved report did not confirm timed reminder and response');

    // Replace only the two OS-facing handlers in this isolated Electron process.
    // All session logic, IPC status delivery, pet rendering and user actions remain live.
    let reads = 0;
    ipcMain.removeHandler('traceattention:sample');
    ipcMain.removeHandler('traceattention:requestPermission');
    ipcMain.handle('traceattention:requestPermission', () => ({status:'ok'}));
    ipcMain.handle('traceattention:sample', () => ({
      status:'ok', app:++reads <= 3 ? 'Fixture Reader' : 'Fixture Editor', title:'Synthetic document'
    }));
    await panelJS(`(() => {
      const click = action => document.querySelector('[data-action="'+action+'"]').click();
      click('home'); click('plan'); document.querySelector('[data-mode="deliver"]').click();
      document.querySelector('#goal').value='合成活动验收'; click('choose-step');
      document.querySelector('#step').value='检查活动提醒'; click('setup');
      document.querySelector('#sustained').checked=true;
      document.querySelector('#enable-sampling').checked=true;
      click('start');
    })()`);
    await panelJS('window.traceattention.hidePanel()');
    await wait(async () => !panel.isVisible() && (await readPose()).pose === 'activity',
      116000, 'No activity cue after sustained synthetic foreground samples');
    await expectPose('activity');
    await catClick();
    await wait(() => panel.isVisible() && panelJS("!!document.querySelector('[data-action=refocus]')"),
      3000, 'Activity cue did not open the activity check');
    await panelJS("document.querySelector('[data-action=refocus]').click()");
    await expectAnswered('activity');
    const activityReport = await panelJS(`(() => {
      const click = action => document.querySelector('[data-action="'+action+'"]').click();
      click('work-menu'); click('end'); click('save-report'); click('reports');
      return [...document.querySelectorAll('details')].some(d=>d.textContent.includes('合成活动验收') &&
        /定时 0 次，持续活动 1 次，已回应 1 次/.test(d.textContent));
    })()`);
    assert.equal(activityReport, true);
    console.log(JSON.stringify({ok:true, chrome:process.versions.chrome, electron:process.versions.electron,
      hiddenSeconds, bottomDocked, companionSynced:true, nativeIgnoreMouse:true, sampling:'synthetic only', timed:1, activity:1, answered:2, syntheticReads:reads}));
  }
  verify().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}
