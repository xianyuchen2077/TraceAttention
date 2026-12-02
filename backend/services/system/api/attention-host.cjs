'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { createMacActivity } = require('../../focus/api/mac-activity.cjs');

// Electron reports display and work-area rectangles in device-independent pixels.
function dockPosition(display, platform = process.platform) {
  const area = display.workArea, bounds = display.bounds || area;
  const left = area.x - bounds.x, right = bounds.x + bounds.width - area.x - area.width;
  const bottom = bounds.y + bounds.height - area.y - area.height;
  const top = platform === 'darwin' ? 0 : area.y - bounds.y; // macOS menu bar is independent of the Dock.
  const inset = Math.max(left, right, top, bottom);
  const x = Math.round(area.x + (area.width - 162) / 2);
  const y = Math.round(area.y + (area.height - 168) / 2);
  if (inset > 0 && left === inset) return {x:area.x, y};
  if (inset > 0 && right === inset) return {x:area.x + area.width - 162, y};
  if (inset > 0 && top === inset) return {x, y:area.y};
  return {x, y:area.y + area.height - 168 - (inset === 0 ? 2 : 0)};
}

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
  let petStatus = {state: 'idle', reminder: false, reminderReason: null};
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
  let docked = true;
  const pet = create('pet', { width: 162, height: 168, ...dockPosition(screen.getPrimaryDisplay()),
    transparent: true, frame: false, alwaysOnTop: true, resizable: false, skipTaskbar: true, hasShadow: false });
  pet.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') pet.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  const panel = create('panel', { width: 268, height: 250, title: 'TraceAttention', parent: pet,
    frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true });
  const companion = create('companion', {width:58, height:56, transparent:true, frame:false,
    focusable:false, skipTaskbar:true, alwaysOnTop:true, resizable:false, hasShadow:false});
  companion.setIgnoreMouseEvents(true);
  companion.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') companion.setVisibleOnAllWorkspaces(true, {visibleOnFullScreen:true});
  let followTimer;
  function followCursor() {
    const point = screen.getCursorScreenPoint();
    const area = screen.getDisplayNearestPoint(point).workArea;
    const bounds = companion.getBounds();
    function offset(value, start, extent, size, gap) {
      const end = start + extent;
      const position = value + gap + size <= end ? value + gap : value - gap - size;
      return Math.max(start, Math.min(position, end - size));
    }
    const x = offset(point.x, area.x, area.width, bounds.width, 16);
    const y = offset(point.y, area.y, area.height, bounds.height, 20);
    if (bounds.x !== x || bounds.y !== y) companion.setPosition(x, y);
  }
  function stopFollowing() {
    clearInterval(followTimer);
    followTimer = null;
  }
  function showCompanion(visible) {
    stopFollowing();
    if (!visible) { companion.hide(); return; }
    followCursor();
    companion.showInactive();
    followTimer = setInterval(followCursor, 33);
  }
  companion.on('closed', stopFollowing);
  function broadcastStatus() {
    pet.webContents.send('traceattention:status', petStatus);
    windows.companion?.webContents.send('traceattention:status', petStatus);
  }
  panel.on('close', event => { if (!quitting) { event.preventDefault(); panel.hide(); } });
  app.on('before-quit', () => { quitting = true; clearInterval(tickTimer); stopFollowing(); });
  pet.on('closed', () => { if (!quitting) app.quit(); });
  let aligning = false;
  function align(position = pet.getBounds()) {
    if (aligning) return;
    aligning = true;
    try {
      const bounds = pet.getBounds();
      const display = screen.getDisplayMatching({...bounds, ...position}).workArea;
      const clamp = (v, min, max) => Math.round(Math.max(min, Math.min(max, v)));
      const panelBounds = panel.getBounds();
      const x = clamp(position.x, display.x, display.x + display.width - bounds.width);
      const y = clamp(position.y, display.y, display.y + display.height - bounds.height);
      if (bounds.x !== x || bounds.y !== y) pet.setPosition(x, y);
      const panelX = clamp(x + (bounds.width - panelBounds.width) / 2, display.x, display.x + display.width - panelBounds.width);
      const below = display.y + display.height - y - bounds.height;
      const above = y - display.y;
      const preferredY = below >= panelBounds.height || below >= above ? y + bounds.height : y - panelBounds.height;
      const panelY = clamp(preferredY, display.y, display.y + display.height - panelBounds.height);
      const current = panel.getBounds(); // A parent move may already have moved its child.
      if (current.x !== panelX || current.y !== panelY) panel.setPosition(panelX, panelY);
    } finally { aligning = false; }
  }
  pet.on('move', () => align());
  pet.on('will-move', () => { docked = false; });
  const displayChanged = () => align(docked ? dockPosition(screen.getPrimaryDisplay()) : pet.getBounds());
  screen.on('display-metrics-changed', displayChanged);
  screen.on('display-removed', displayChanged);
  screen.on('display-added', displayChanged);
  const openPanel = () => { align(); panel.show(); panel.focus(); };
  pet.webContents.on('context-menu', () => electron.Menu.buildFromTemplate([
    { label: '打开注意力面板', click: openPanel },
    { label: '鼠标旁的小猫', type:'checkbox', checked:!!followTimer, click:item => showCompanion(item.checked) },
    { label: '退出', click: () => app.quit() }
  ]).popup({ window: pet }));
  app.on('activate', openPanel);
  app.on('second-instance', openPanel);
  ipcMain.handle('traceattention:permissionStatus', event => {
    if (!owned(event, 'panel')) return {status:'denied'};
    return process.platform === 'darwin' ? activity.permissionStatus() : {status:'unavailable'};
  });
  ipcMain.handle('traceattention:revealCurrentApp', event => {
    if (!owned(event, 'panel')) return {status:'denied'};
    if (process.platform !== 'darwin') return {status:'unavailable'};
    try {
      const macOS = path.dirname(app.getPath('exe'));
      const contents = path.dirname(macOS), bundle = path.dirname(contents);
      if (path.basename(macOS) !== 'MacOS' || path.basename(contents) !== 'Contents' ||
          path.extname(bundle) !== '.app') return {status:'unavailable'};
      electron.shell.showItemInFolder(bundle);
      return {status:'ok'};
    } catch { return {status:'unavailable'}; }
  });
  ipcMain.handle('traceattention:openRecordingSettings', async event => {
    if (!owned(event, 'panel')) return {status:'denied'};
    if (process.platform !== 'darwin') return {status:'unavailable'};
    try {
      await electron.shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
      return {status:'ok'};
    } catch { return {status:'unavailable'}; }
  });
  for (const method of ['sample', 'requestPermission']) {
    ipcMain.handle('traceattention:' + method, event => owned(event, 'panel') ? activity[method]() : { status: 'denied' });
  }
  ipcMain.handle('traceattention:publishStatus', (event, payload) => {
    if (!owned(event, 'panel') || !states.has(payload?.state) || typeof payload.reminder !== 'boolean') return;
    petStatus = {state: payload.state, reminder: payload.reminder,
      reminderReason: payload.reminder && ['timed', 'activity'].includes(payload.reminderReason) ? payload.reminderReason : null};
    broadcastStatus();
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
    if (point.x !== drag.point.x || point.y !== drag.point.y) docked = false;
    align({x: drag.bounds.x + point.x - drag.point.x, y: drag.bounds.y + point.y - drag.point.y});
  });
  ipcMain.on('traceattention:dragEnd', event => { if (owned(event, 'pet')) drag = null; });
  await Promise.all([pet.loadFile(files.pet), panel.loadFile(files.panel),
    companion.loadFile(path.join(root, 'frontend/pages/attention-pet/companion.html'))]);
  align();
  broadcastStatus();
  showCompanion(true);
  pet.showInactive();
  if (process.argv.includes('--show-panel')) openPanel();
}
module.exports = { startAttention, dockPosition };
