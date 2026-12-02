'use strict';
const electron = require('electron');
const path = require('node:path');
if (!process.argv.includes('--study-demo') && !electron.app.commandLine.hasSwitch('user-data-dir')) {
  // Keep workspaces and reports in the profile used before the display-name change.
  const profile = path.join(electron.app.getPath('appData'), 'traceattention');
  require('node:fs').mkdirSync(profile, { recursive: true });
  electron.app.setPath('userData', profile);
}
if (process.argv.includes('--classic')) {
  require('../../classic/api/desktop.js');
} else {
  const startup = process.argv.includes('--study-demo')
    ? require('./host.cjs').startStudyApp()
    : require('./attention-host.cjs').startAttention(electron);
  startup.catch(error => {
    electron.dialog.showErrorBox('TraceAttention 启动失败', error.message);
    electron.app.exit(1);
  });
}
