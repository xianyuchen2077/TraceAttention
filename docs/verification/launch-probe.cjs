// Diagnostic launcher only. It does not alter the product entry point.
const path = require('node:path');
const fs = require('node:fs');
const { app } = require('electron');

if (!process.env.TRACEATTENTION_PROBE_DATA) throw new Error('TRACEATTENTION_PROBE_DATA is required');
const dataDir = path.resolve(process.env.TRACEATTENTION_PROBE_DATA);
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(path.join(dataDir, 'chromium'), { recursive: true });
app.setAppPath(path.resolve(__dirname, '../..'));
app.setPath('userData', dataDir);
app.setPath('sessionData', path.join(dataDir, 'chromium'));
app.on('browser-window-created', (_event, win) => {
  win.hide();
  win.setSkipTaskbar(true);
});

require('../../backend/services/system/api/main.js');
global.__traceAttentionProbe = {
  store: require('../../backend/services/system/tables/store.js'),
  api: require('../../backend/services/assistant/api/api-service.js'),
};
