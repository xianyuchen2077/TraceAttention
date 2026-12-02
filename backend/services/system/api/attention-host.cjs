'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { createMacActivity } = require('../../focus/api/mac-activity.cjs');

async function startAttention(electron) {
  const { app, BrowserWindow, screen, ipcMain } = electron;
  if (!app.requestSingleInstanceLock()) { app.quit(); return; }
  await app.whenReady();
  const root = app.getAppPath();
  const plugin = JSON.parse(fs.readFileSync(path.join(root, 'plugins/traceattention/plugin.json'), 'utf8'));
  if (plugin.id !== 'traceattention') throw Error('插件标识无效');
  const files = {};
  for (const role of ['pet', 'panel']) {
    const file = path.resolve(root, plugin[role]);
    if (!file.startsWith(path.join(root, 'frontend/pages') + path.sep) || path.extname(file) !== '.html') throw Error('插件入口无效');
    files[role] = file;
  }
  const activity = process.platform === 'win32' ? require('../../focus/api/windows-activity.cjs') : createMacActivity(electron);
  const windows = {};
  let drag, quitting = false, tickTimer;
  let petStatus = {state: 'idle', reminder: false};
  const states = new Set(['idle', 'off', 'waiting', 'sampling', 'denied', 'unavailable', 'paused']);
  function owned(event, role) {
    const contents = windows[role]?.webContents;
    return !!contents && event.sender === contents && event.senderFrame === contents.mainFrame &&
      event.senderFrame.url === pathToFileURL(files[role]).href;
  }
  function create(role, options) {
    const win = new BrowserWindow({ ...options, show: false, autoHideMenuBar: true, webPreferences: {
      preload: path.join(__dirname, 'attention-preload.cjs'), sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: role !== 'panel'
    } });
    windows[role] = win;
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.on('closed', () => { delete windows[role]; });
    return win;
  }
  const area = screen.getPrimaryDisplay().workArea;
  const pet = create('pet', { width: 162, height: 168, x: area.x + area.width - 235, y: area.y + area.height - 442,
    transparent: true, frame: false, alwaysOnTop: true, resizable: false, skipTaskbar: true, hasShadow: false });
  pet.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') pet.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const panel = create('panel', { width: 268, height: 250, title: 'traceattention', parent: pet,
    frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true });
  panel.on('close', event => { if (!quitting) { event.preventDefault(); panel.hide(); } });
  app.on('before-quit', () => { quitting = true; clearInterval(tickTimer); });
  pet.on('closed', () => { if (!quitting) app.quit(); });
  let aligning = false;
  function align(position = pet.getBounds(), expanded = panel.isVisible()) {
    if (aligning) return;
    aligning = true;
    try {
      const bounds = pet.getBounds();
      const display = screen.getDisplayMatching({...bounds, ...position}).workArea;
      const clamp = (v, min, max) => Math.round(Math.max(min, Math.min(max, v)));
      const panelBounds = panel.getBounds();
      const x = clamp(position.x, display.x, display.x + display.width - bounds.width);
      const reserved = expanded ? panelBounds.height : 0;
      const y = clamp(position.y, display.y, display.y + display.height - bounds.height - reserved);
      if (bounds.x !== x || bounds.y !== y) pet.setPosition(x, y);
      const panelX = clamp(x + (bounds.width - panelBounds.width) / 2, display.x, display.x + display.width - panelBounds.width);
      const panelY = clamp(y + bounds.height, display.y, display.y + display.height - panelBounds.height);
      if (panelBounds.x !== panelX || panelBounds.y !== panelY) panel.setPosition(panelX, panelY);
    } finally { aligning = false; }
  }
  pet.on('move', () => align());
  screen.on('display-metrics-changed', () => align());
  screen.on('display-removed', () => align());
  const openPanel = () => { align(pet.getBounds(), true); panel.show(); panel.focus(); };
  pet.webContents.on('context-menu', () => electron.Menu.buildFromTemplate([
    { label: '打开注意力面板', click: openPanel },
    { label: '退出', click: () => app.quit() }
  ]).popup({ window: pet }));
  app.on('activate', openPanel);
  app.on('second-instance', openPanel);
  for (const method of ['sample', 'requestPermission']) {
    ipcMain.handle('traceattention:' + method, event => owned(event, 'panel') ? activity[method]() : { status: 'denied' });
  }
  ipcMain.handle('traceattention:publishStatus', (event, payload) => {
    if (!owned(event, 'panel') || !states.has(payload?.state) || typeof payload.reminder !== 'boolean') return;
    petStatus = {state: payload.state, reminder: payload.reminder};
    pet.webContents.send('traceattention:status', petStatus);
  });
  ipcMain.handle('traceattention:setTickEnabled', (event, enabled) => {
    if (!owned(event, 'panel') || typeof enabled !== 'boolean') return;
    if (enabled && !tickTimer) tickTimer = setInterval(() => panel.webContents.send('traceattention:tick'), 1000);
    if (!enabled) { clearInterval(tickTimer); tickTimer = null; }
  });
  ipcMain.handle('traceattention:openPanel', event => {
    if (!owned(event, 'pet')) return;
    if (petStatus.reminder) { openPanel(); panel.webContents.send('traceattention:openReminder'); }
    else if (panel.isVisible()) panel.hide();
    else openPanel();
  });
  ipcMain.handle('traceattention:hidePanel', event => { if (owned(event, 'panel')) panel.hide(); });
  ipcMain.handle('traceattention:openStudy', event => {
    if (!owned(event, 'panel')) return;
    const args = app.isPackaged ? [] : [root];
    const child = spawn(process.execPath, [...args, '--study-demo'], { detached: true, stdio: 'ignore' });
    return new Promise(resolve => {
      child.once('error', () => resolve({ status: 'unavailable' }));
      child.once('spawn', () => { child.unref(); resolve({ status: 'ok' }); });
    });
  });
  ipcMain.on('traceattention:dragStart', event => {
    if (owned(event, 'pet')) drag = { point: screen.getCursorScreenPoint(), bounds: pet.getBounds() };
  });
  ipcMain.on('traceattention:dragMove', event => {
    if (!owned(event, 'pet') || !drag) return;
    const point = screen.getCursorScreenPoint();
    align({x: drag.bounds.x + point.x - drag.point.x, y: drag.bounds.y + point.y - drag.point.y});
  });
  ipcMain.on('traceattention:dragEnd', event => { if (owned(event, 'pet')) drag = null; });
  await Promise.all([pet.loadFile(files.pet), panel.loadFile(files.panel)]);
  align();
  pet.webContents.send('traceattention:status', petStatus);
  pet.showInactive();
  if (process.argv.includes('--show-panel')) openPanel();
}
module.exports = { startAttention };
