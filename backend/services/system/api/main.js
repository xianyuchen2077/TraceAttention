'use strict';
const electron = require('electron');
const path = require('node:path');
if (process.platform === 'darwin' && !electron.app.isPackaged) {
  electron.app.whenReady().then(() => {
    electron.app.dock.setIcon(path.join(electron.app.getAppPath(), 'frontend/pages/attention-pet/icon.png'));
  });
}
const appData = electron.app.getPath('appData');
const profileOverride = electron.app.commandLine.getSwitchValue('user-data-dir');
if (profileOverride && path.isAbsolute(profileOverride)) {
  // The single-instance lock must use the same directory as Chromium storage.
  electron.app.setPath('userData', profileOverride);
} else if (electron.app.getPath('userData') === path.join(appData, 'TraceAttention')) {
  // Keep workspaces and reports in the profile used before the display-name change.
  const profile = path.join(appData, 'traceattention');
  require('node:fs').mkdirSync(profile, { recursive: true });
  electron.app.setPath('userData', profile);
}
const screenPermission = electron.app.commandLine.getSwitchValue('screen-permission');
if (process.platform === 'darwin' && ['check', 'request'].includes(screenPermission)) {
  // Run from the installed bundle so macOS evaluates the same signature as the pet.
  electron.app.whenReady().then(async () => {
    const {createMacActivity} = require('../../focus/api/mac-activity.cjs');
    const activity = createMacActivity(electron);
    if (screenPermission === 'request') await activity.requestPermission();
    console.log(JSON.stringify({screenPermission:activity.permissionStatus().status}));
  }).catch(() => { process.exitCode = 1; }).finally(() => electron.app.quit());
} else if (process.argv.includes('--classic')) {
  require('../../classic/api/desktop.js');
} else {
  require('./attention-host.cjs').startAttention(electron).catch(error => {
    electron.dialog.showErrorBox('TraceAttention 启动失败', error.message);
    electron.app.exit(1);
  });
}
