'use strict';
const electron = require('electron');
if (process.argv.includes('--classic')) {
  require('../../classic/api/desktop.js');
} else {
  const startup = process.argv.includes('--study-demo')
    ? require('./host.cjs').startStudyApp()
    : require('./attention-host.cjs').startAttention(electron);
  startup.catch(error => {
    electron.dialog.showErrorBox('traceattention 启动失败', error.message);
    electron.app.exit(1);
  });
}
