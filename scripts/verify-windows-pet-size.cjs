'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {setTimeout: sleep} = require('node:timers/promises');

const root = path.resolve(__dirname, '..');
const sizes = {pet:[108,112], companion:[39,37], panel:[268,250]};

if (!process.versions.electron) {
  assert.equal(process.platform, 'win32', 'This regression requires Windows native windows');
  for (const scale of [1.25, 1.5]) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'traceattention-dpi-'));
    try {
      const env = {...process.env, TRACEATTENTION_DPI_PROFILE:profile};
      delete env.ELECTRON_RUN_AS_NODE;
      const child = spawnSync(require('electron'), [
        '--user-data-dir=' + profile, '--force-device-scale-factor=' + scale, __filename
      ], {cwd:root, env, stdio:'inherit', timeout:90000});
      if (child.error) throw child.error;
      assert.equal(child.status, 0, 'Windows geometry check failed at scale ' + scale);
    } finally {
      fs.rmSync(profile, {recursive:true, force:true, maxRetries:10, retryDelay:200});
    }
  }
} else {
  const electron = require('electron');
  const {app, BrowserWindow} = electron;
  const {startAttention} = require('../backend/services/system/api/attention-host.cjs');

  function near(actual, expected, label, tolerance = 1) {
    assert(Math.abs(actual - expected) <= tolerance, label + ': got ' + actual + ', expected ' + expected);
  }

  async function verify() {
    const profile = fs.realpathSync(app.commandLine.getSwitchValue('user-data-dir'));
    assert.equal(path.relative(profile, fs.realpathSync(process.env.TRACEATTENTION_DPI_PROFILE)), '');
    assert.equal(path.dirname(profile), fs.realpathSync(os.tmpdir()));
    assert(path.basename(profile).startsWith('traceattention-dpi-'));
    app.setPath('userData', profile);
    app.setAppPath(root);
    await app.whenReady();
    const {screen} = electron;
    const scale = Number(app.commandLine.getSwitchValue('force-device-scale-factor'));
    const display = screen.getPrimaryDisplay();
    assert.equal(display.scaleFactor, scale, 'Windows display scale does not match the requested DPI');
    const area = display.workArea;
    let cursor = {x:area.x + 35, y:area.y + 15};
    // Feed the real follow timer a synthetic cursor. All display geometry and window calls stay native.
    const syntheticCursorScreen = new Proxy({}, {get(_target, key) {
      if (key === 'getCursorScreenPoint') return () => cursor;
      const value = screen[key];
      return typeof value === 'function' ? value.bind(screen) : value;
    }});
    const testElectron = Object.create(electron, {screen:{value:syntheticCursorScreen}});
    await startAttention(testElectron);
    const windowFor = suffix => BrowserWindow.getAllWindows().find(win => win.webContents.getURL().endsWith(suffix));
    const windows = {pet:windowFor('/pet.html'), companion:windowFor('/companion.html'), panel:windowFor('/attention/index.html')};
    const petJS = code => windows.pet.webContents.executeJavaScript(code);
    await petJS('window.traceattention.openPanel()');
    for (const [role, win] of Object.entries(windows)) assert(win.isVisible(), role + ' did not open');

    async function checkSize(role, step) {
      const win = windows[role], [width, height] = sizes[role];
      const context = `scale ${scale}, step ${step}, ${role}`;
      const bounds = win.getBounds(), content = win.getContentSize();
      const layout = await win.webContents.executeJavaScript(`(() => {
        const img = document.querySelector('#pet img');
        const rect = img?.getBoundingClientRect();
        return {width:innerWidth, height:innerHeight, dpr:devicePixelRatio,
          image:img && [img.offsetWidth, img.offsetHeight], painted:rect && [rect.width, rect.height]};
      })()`);
      assert.equal(layout.dpr, scale, context + ' renderer pixel ratio');
      // Chromium rounds enclosing rectangles outward on the way to and from physical pixels.
      for (const [kind, pair] of Object.entries({bounds:[bounds.width,bounds.height], content})) {
        near(pair[0], width, context + ' ' + kind + ' width', 2);
        near(pair[1], height, context + ' ' + kind + ' height', 2);
      }
      near(layout.width, width, context + ' viewport width', 2);
      near(layout.height, height, context + ' viewport height', 2);
      if (role !== 'panel') {
        assert(layout.image, context + ' missing cat');
        const imageWidth = role === 'pet' ? layout.width * .95 : layout.width;
        const imageHeight = role === 'pet' ? layout.height * .875 : layout.height;
        near(layout.image[0], imageWidth, context + ' image width');
        near(layout.image[1], imageHeight, context + ' image height');
        // Compare paint to this frame's layout: the main cat can lean two degrees.
        const paintTolerance = role === 'pet' ? 5 : 1;
        near(layout.painted[0], layout.image[0], context + ' painted width', paintTolerance);
        near(layout.painted[1], layout.image[1], context + ' painted height', paintTolerance);
      }
    }

    const checkAll = step => Promise.all(Object.keys(windows).map(role => checkSize(role, step)));
    await checkAll('initial');
    for (let i = 0; i < 120; i++) {
      // Alternate distant positions and vary fractional pixel boundaries on every pass.
      const x = Math.round(area.x + area.width * (i % 2 ? .70 : .30)) + i % 7;
      const atTop = i % 4 < 2;
      const y = atTop ? area.y + 64 + i % 5 : area.y + area.height - 64 - i % 5;
      cursor = {x,y};
      if (i % 20 === 0) await petJS('window.traceattention.startDrag(0.5, 0.5)');
      await petJS(`window.traceattention.moveDrag(${x}, ${y})`);
      const expected = {
        pet:[x - 54, y - 56], companion:[x + 4, y + 6],
        panel:[Math.max(area.x, Math.min(x - 134, area.x + area.width - 268)),
          Math.max(area.y, Math.min(atTop ? y + 56 : y - 56 - 250, area.y + area.height - 250))]
      };
      // The companion follows on its production 33 ms timer, independently of drag IPC.
      const deadline = Date.now() + 3000;
      for (;;) {
        const bounds = Object.fromEntries(Object.entries(windows).map(([role, win]) => [role, win.getBounds()]));
        const arrived = Object.entries(expected).every(([role, [left,top]]) =>
          Math.abs(bounds[role].x - left) <= 2 && Math.abs(bounds[role].y - top) <= 2);
        if (arrived) break;
        assert(Date.now() < deadline, `scale ${scale}, move ${i}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(bounds)}`);
        await sleep(10);
      }
      await checkAll(i);
      if (i % 20 === 19) await petJS('window.traceattention.endDrag()');
    }
    console.log(`Windows ${scale * 100}%: verified both cats and the task card over 120 moves.`);
  }
  verify().then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1); });
}
