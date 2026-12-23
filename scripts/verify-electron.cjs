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
    const child = spawnSync(require('electron'), ['--user-data-dir=' + profile, ...(process.argv.includes('--scale-1')?['--force-device-scale-factor=1']:[]), __filename], {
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
    if (process.platform === 'darwin') {
      assert.equal(app.dock.isVisible(), true, 'The running app must appear in the Dock');
      assert(pet.isVisibleOnAllWorkspaces() && companion.isVisibleOnAllWorkspaces(), 'Both cats should follow Spaces');
    }
    console.log('Window metrics', {scale:screen.getDisplayMatching(pet.getBounds()).scaleFactor,
      pet:pet.getContentSize(), companion:companion.getContentSize(), panel:panel.getContentSize()});
    assert.deepEqual(pet.getContentSize(), [162,168], 'Main cat logical size changed');
    assert.deepEqual(companion.getContentSize(), [39,37], 'Cursor companion logical size changed');
    assert.equal(companion.isFocusable(), false, 'Cursor companion must not accept focus');
    assert.equal(ignoresMouse.get(companion), true, 'Cursor companion did not enable native mouse pass-through');
    const readCompanion = () => companion.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('#pet'), image = el.querySelector('img');
      return {pose:el.dataset.pose, src:image.src, loaded:image.complete && image.naturalWidth > 0};
    })()`);
    // Programmatic clicks still exercise the real button without intercepting the user's mouse.
    pet.setIgnoreMouseEvents(true);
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
      const sampling=document.getElementById('enable-sampling');
      if (!sampling.checked || !document.getElementById('sustained').checked || document.getElementById('frequency').value!=='0')
        throw Error('Unexpected detection or reminder defaults');
      sampling.click(); // First exercise only the timed reminder, without accessing the desktop.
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
    await panelJS("document.querySelector('[data-action=distracted]').click()");
    await wait(async () => {
      const [main, mini] = await Promise.all([readPose(), readCompanion()]);
      return main.badge === '慢慢来' && main.image === 'distracted' && main.loaded &&
        mini.pose === main.pose && mini.src === main.src && mini.loaded;
    }, 3000, 'Both cats should react to an acknowledged distraction');
    await wait(async () => {
      const [main, mini] = await Promise.all([readPose(), readCompanion()]);
      return main.pose === 'off' && mini.pose === 'off';
    }, 7000, 'Cats did not return to their normal state after the reaction');
    await panelJS(`(() => {
      const click = action => document.querySelector('[data-action="'+action+'"]').click();
      click('work-menu'); click('end'); click('save-report'); click('reports');
    })()`);
    const records = await wait(() => windowFor('/attention/records.html'), 6000, 'Task records window did not open');
    const readRecord = (goal, stats) => records.webContents.executeJavaScript(
      'Array.from(document.querySelectorAll("details[data-record]")).some(item => ' +
      'item.textContent.includes(' + JSON.stringify(goal) + ') && item.textContent.includes(' + JSON.stringify(stats) + '))'
    );
    await wait(() => readRecord('Electron 实机验收','已回应 1 次'), 4000, 'Timed reminder missing from task records');
    assert.equal(BrowserWindow.getAllWindows().length,4,'Opening records launched an extra pet or panel');
    await panelJS("document.querySelector('[data-action=reports]').click()");
    assert.equal(BrowserWindow.getAllWindows().length,4,'Opening records twice created a second copy');
    records.hide();

    // The timed test above uses a real minute in a hidden window. For synthetic
    // activity, advance the renderer clock one production sampling interval at a time.
    let reads = 0, fixtureOrigin = null, returnedTo = null;
    for (const name of ['sample','requestPermission','lockSwitchOrigin','restoreTarget']) {
      ipcMain.removeHandler('traceattention:' + name);
    }
    ipcMain.handle('traceattention:requestPermission', () => ({status:'ok'}));
    ipcMain.handle('traceattention:sample', () => {
      const reader = ++reads <= 3;
      return {status:'ok', app:reader ? 'Fixture Reader' : 'Fixture Editor',
        title:'Synthetic document', targetToken:reader ? 'reader' : 'editor'};
    });
    ipcMain.handle('traceattention:lockSwitchOrigin', (_event, token) => {
      fixtureOrigin = token;
      return {status:token === 'reader' ? 'ok' : 'unavailable'};
    });
    ipcMain.handle('traceattention:restoreTarget', (_event, token) => {
      returnedTo = token;
      return {status:token === fixtureOrigin ? 'ok' : 'unavailable'};
    });
    await panelJS(`(() => {
      const nativeNow = Date.now.bind(Date);
      let offset = 0;
      window.advanceSampleClock = () => { offset += 10000; };
      Date.now = () => nativeNow() + offset;
    })()`);
    await panelJS(`(() => {
      const click = action => document.querySelector('[data-action="'+action+'"]').click();
      click('plan'); document.querySelector('[data-mode="deliver"]').click();
      document.querySelector('#goal').value='合成活动验收'; click('choose-step');
      document.querySelector('#step').value='检查活动提醒'; click('setup');
      if(!document.querySelector('#sustained').checked || !document.querySelector('#enable-sampling').checked)
        throw Error('New task did not use the default activity settings');
      click('start');
    })()`);
    await panelJS('window.traceattention.hidePanel()');
    await wait(() => reads > 0,4000,'Synthetic sampling did not start');
    for (let i = 0; i < 12 && (await readPose()).pose !== 'activity'; i++) {
      const before = reads;
      await panelJS('window.advanceSampleClock()');
      await wait(() => reads > before,5000,'Hidden task did not receive a sampler tick');
    }
    assert.equal(panel.isVisible(),false,'Activity reminder opened a hidden card by itself');
    await expectPose('activity');
    await catClick();
    await wait(() => panel.isVisible() && panelJS("!!document.querySelector('[data-action=refocus]')"),
      3000, 'Activity cue did not open the activity check');
    await wait(() => fixtureOrigin === 'reader', 3000, 'The pre-switch application was not retained');
    assert.match(await panelJS("document.querySelector('[data-action=refocus]').textContent"), /Fixture Reader/);
    await panelJS("document.querySelector('[data-action=refocus]').click()");
    await wait(() => returnedTo === 'reader',3000,'Refocus did not request the original work application');
    await expectAnswered('activity');
    assert.equal(await panelJS("document.querySelector('.focus h2').textContent"), '检查活动提醒',
      'Returning from a distraction did not restore the original step');
    await panelJS(`(() => {
      const click = action => document.querySelector('[data-action="'+action+'"]').click();
      click('work-menu'); click('end'); click('save-report'); click('reports');
    })()`);
    await wait(() => readRecord('合成活动验收','持续活动 1 次'), 4000, 'Activity report missing in the existing records window');
    records.hide();
    await panelJS(`(() => {
      const select = document.getElementById('quick-task');
      const recent = Array.from(select.options).find(item => item.dataset.goal === '合成活动验收');
      if (!recent) throw Error('Finished task was not available for reuse');
      select.value=recent.value; select.dispatchEvent(new Event('change', {bubbles:true}));
      if (!document.getElementById('enable-sampling').checked || !document.getElementById('sustained').checked)
        throw Error('Reused task did not use the new task defaults');
      document.querySelector('[data-action=start]').click();
    })()`);
    const loaded = new Promise(resolve => panel.webContents.once('did-finish-load',resolve));
    panel.reload(); await loaded;
    await wait(() => panelJS("!!document.querySelector('[data-action=resume-active]')"),4000,'Reload lost active task');
    await panelJS("document.querySelector('[data-action=resume-active]').click()");
    assert.equal(await panelJS("document.querySelector('.focus h2').textContent"),'检查活动提醒','Reload lost the current step');
    console.log(JSON.stringify({ok:true, chrome:process.versions.chrome, electron:process.versions.electron,
      hiddenSeconds, bottomDocked, companionSynced:true, nativeIgnoreMouse:true, sampling:'synthetic only', timed:1, activity:1, answered:2, syntheticReads:reads}));
  }
  verify().then(() => app.exit(0), error => { console.error(error); app.exit(1); });
}
