'use strict';
const {createApiConfig}=require('./api-config.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const {randomUUID} = require('node:crypto');
const { createMacActivity } = require('../../focus/api/mac-activity.cjs');
const { createScreenMemory } = require('../../focus/api/screen-memory.cjs');
const { createResearchData } = require('../../focus/api/research-data.cjs');
const { createScreenVision } = require('../../focus/api/screen-vision.cjs');
const { displayScopes } = require('../../focus/api/display-capture.cjs');

const petSize = {width:162, height:168};
const companionSize = {width:39, height:37};
const basePanel = {width:268, height:250};
const panelScales = [100,125,150,175,200];
// On macOS a floating panel can overlay another app's native full-screen window.
const petWindowType = process.platform === 'darwin' ? {type:'panel'} : {};
// Let the cats join Spaces without converting the entire app into a Dock-hidden agent.
const macWorkspaceOptions = {visibleOnFullScreen:true, skipTransformProcessType:true};

// At fractional Windows DPI, setPosition reuses a pixel-rounded window size.
// Always move with the original DIP dimensions so rounding cannot accumulate.
function placeWindow(win, x, y, size) {
  const current = win.getBounds();
  const tolerance = process.platform === 'win32' ? 1 : 0;
  if (Math.abs(current.x - x) <= tolerance && Math.abs(current.y - y) <= tolerance &&
      Math.abs(current.width - size.width) <= 2 * tolerance && Math.abs(current.height - size.height) <= 2 * tolerance) return;
  win.setBounds({x, y, ...size});
}

// Under forced Windows DPI, Electron may return DIP bounds but physical work-area
// coordinates. Only convert when the reported rectangle cannot fit the display.
function workAreaFor(display, platform = process.platform) {
  const {bounds, workArea:area, scaleFactor:scale}=display;
  if(platform!=='win32' || !bounds || !(scale>1) ||
      (area.width<=bounds.width+2 && area.height<=bounds.height+2))return area;
  const rect={};
  for(const [axis,size] of [['x','width'],['y','height']]){
    const start=bounds[axis], end=start+bounds[size];
    const lo=Math.round(area[axis]/scale), hi=Math.round((area[axis]+area[size])/scale);
    if(lo<start-2 || hi>end+2 || hi<=lo)return area;
    rect[axis]=Math.abs(lo-start)<=1 ? start : lo;
    rect[size]=(Math.abs(hi-end)<=1 ? end : hi)-rect[axis];
  }
  return rect;
}

function dockPosition(display, platform = process.platform) {
  const area = workAreaFor(display,platform), bounds = display.bounds || area;
  const left = area.x - bounds.x, right = bounds.x + bounds.width - area.x - area.width;
  const bottom = bounds.y + bounds.height - area.y - area.height;
  const top = platform === 'darwin' ? 0 : area.y - bounds.y; // macOS menu bar is independent of the Dock.
  const inset = Math.max(left, right, top, bottom);
  const x = Math.round(area.x + (area.width - petSize.width) / 2);
  const y = Math.round(area.y + (area.height - petSize.height) / 2);
  if (inset > 0 && left === inset) return {x:area.x, y};
  if (inset > 0 && right === inset) return {x:area.x + area.width - petSize.width, y};
  if (inset > 0 && top === inset) return {x, y:area.y};
  return {x, y:area.y + area.height - petSize.height - (inset === 0 ? 2 : 0)};
}

async function startAttention(electron, {activity = process.platform === 'win32' ? require('../../focus/api/windows-activity.cjs') : createMacActivity(electron), makeVision = createScreenVision, researchClock, getDisplays=()=>electron.screen.getAllDisplays()} = {}) {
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
  files.records = path.join(root,'frontend/pages/attention/records.html');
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
      preload:path.join(__dirname, '../routes', role === 'records' ? 'records-settings-preload.cjs' : 'attention-preload.cjs'), sandbox: true, contextIsolation: true,
      nodeIntegration: false, backgroundThrottling: role !== 'panel'
    } });
    windows[role] = win;
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.on('closed', () => { delete windows[role]; });
    return win;
  }
  let docked = true;
  const pet = create('pet', { ...petWindowType, ...petSize, ...dockPosition(screen.getPrimaryDisplay()),
    transparent: true, frame: false, alwaysOnTop: true, resizable: false, skipTaskbar: true, hasShadow: false,
    acceptFirstMouse: true });
  pet.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') pet.setVisibleOnAllWorkspaces(true, macWorkspaceOptions);
  const panel = create('panel', { ...basePanel, title: 'TraceAttention', parent: pet,
    frame: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    alwaysOnTop: true, skipTaskbar: true });
  const captureScopes = () => displayScopes(getDisplays());
  let privateWindowHiddenAt = -Infinity;
  const memory=createScreenMemory(path.join(app.getPath('userData'),'study-memory'));
  const research=createResearchData(path.join(app.getPath('userData'),'research-data'),app.getVersion?.(),researchClock);
  app.on('before-quit',()=>research.close());
  function publishResearch(){
    const contents=panel.webContents;
    if(!contents.isDestroyed?.() && contents.mainFrame?.url===pathToFileURL(files.panel).href)
      contents.send('traceattention:researchState',research.state());
  }
  ipcMain.handle('traceattention:researchState',event=>owned(event,'panel')?research.state():{status:'denied'});
  ipcMain.on('traceattention:researchEvent',(event,id,data)=>{
    if(!owned(event,'panel') || !id || id!==research.state().active?.id)return;
    if(!research.record(data) && research.state().failed)publishResearch();
  });
  ipcMain.handle('traceattention:research',async(event,action,input={})=>{
    if(!owned(event,'records') || !windows.records.isVisible())return {status:'denied'};
    try{
      if(action==='query')return research.query(input);
      if(action==='start' || action==='stop'){
        const result=action==='start'?research.start(input):research.stop(input.id);
        publishResearch();
        return result;
      }
      if(action==='folder'){
        const error=await electron.shell.openPath(research.directory());
        return {status:error?'unavailable':'ok'};
      }
      if(action==='export' && ['sqlite','csv'].includes(input.format) && typeof input.test==='string'){
        const {format,test}=input;
        const name='traceattention-'+(test?'session':'all')+'-'+Date.now()+'.'+format;
        const choice=await electron.dialog.showSaveDialog(windows.records,{
          title:test?'导出选中的测试':'导出全部测试',defaultPath:path.join(app.getPath('downloads'),name),
          filters:[{name:format==='sqlite'?'SQLite 数据库':'CSV 表格',extensions:[format]}]
        });
        if(choice.canceled || !choice.filePath)return {status:'canceled'};
        research.exportFile(choice.filePath,format,test);
        return {status:'ok',file:path.basename(choice.filePath)};
      }
      return {status:'invalid_input'};
    }catch{return {status:'unavailable'};}
  });
  const vision = makeVision(electron, {
    getDisplay: id => {
      const scopes=captureScopes();
      return id==null?scopes[0]:scopes.find(s=>s.id===id);
    }, memory,
    canCapture: () => !quitting && !panel.isVisible() && !windows.records?.isVisible() &&
      Date.now() - privateWindowHiddenAt >= 750
  });
  const credentials=createApiConfig(app.getPath('userData'),electron.safeStorage);
  credentials.restore(vision.configure);
  function protectWindow(win) {
    const hidden = () => { privateWindowHiddenAt = Date.now(); };
    win.on('show', () => vision.cancelFrame());
    win.on('hide', hidden);
    win.on('closed', hidden);
  }
  protectWindow(panel);
  const companion = create('companion', { ...petWindowType, ...companionSize, transparent:true, frame:false,
    focusable:false, skipTaskbar:true, alwaysOnTop:true, resizable:false, hasShadow:false});
  companion.setIgnoreMouseEvents(true);
  companion.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') companion.setVisibleOnAllWorkspaces(true, macWorkspaceOptions);
  let followTimer;
  function followCursor() {
    const point = screen.getCursorScreenPoint();
    const area = workAreaFor(screen.getDisplayNearestPoint(point));
    function offset(value, start, extent, size, gap) {
      const end = start + extent;
      const position = value + gap + size <= end ? value + gap : value - gap - size;
      return Math.max(start, Math.min(position, end - size));
    }
    const x = offset(point.x, area.x, area.width, companionSize.width, 4);
    const y = offset(point.y, area.y, area.height, companionSize.height, 6);
    placeWindow(companion, x, y, companionSize);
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
  function updateVisionBadge() {
    const active = vision.status().active;
    if (Boolean(petStatus.visionActive) === active) return;
    if (active) petStatus.visionActive = true;
    else {
      delete petStatus.visionActive;
      delete petStatus.trail;
    }
    broadcastStatus();
  }
  function interruptVision(reason) {
    if (!vision.status().active) return;
    vision.stop();
    updateVisionBadge();
    if (!panel.webContents.isDestroyed?.()) panel.webContents.send('traceattention:visionStopped',reason==='display_changed'?reason:undefined);
  }
  electron.powerMonitor?.on('lock-screen', interruptVision);
  electron.powerMonitor?.on('suspend', interruptVision);
  screen.on('display-added', () => interruptVision('display_changed'));
  screen.on('display-removed', (_event, display) => {
    const id=vision.status().displayId;
    if (!display || String(display.id)===id || id?.startsWith('all:'))interruptVision('display_changed');
  });
  panel.webContents.on('render-process-gone', interruptVision);
  panel.webContents.on('did-start-loading', interruptVision);
  panel.on('close', event => { if (!quitting) { event.preventDefault(); panel.hide(); } });
  app.on('before-quit', () => { quitting = true; vision.clear(); clearInterval(tickTimer); stopFollowing(); });
  pet.on('closed', () => { if (!quitting) app.quit(); });
  let aligning = false;
  let preferredScale=100, appliedScale=1;
  ipcMain.handle('traceattention:scalePanel',(event,percent)=>{
    if(!owned(event,'panel') || !panelScales.includes(percent))return false;
    preferredScale=percent;
    align();
    // A reloaded panel needs the effective scale even if its bounds are unchanged.
    return appliedScale;
  });
  function align(position = pet.getBounds(), targetDisplay) {
    if (aligning) return;
    aligning = true;
    try {
      const display = workAreaFor(targetDisplay || screen.getDisplayMatching({...position, ...petSize}));
      const clamp = (v, min, max) => Math.round(Math.max(min, Math.min(max, v)));
      const x = clamp(position.x, display.x, display.x + display.width - petSize.width);
      const y = clamp(position.y, display.y, display.y + display.height - petSize.height);
      placeWindow(pet, x, y, petSize);
      // Always compute from the design size to avoid accumulating fractional DPI rounding.
      const scale=Math.min(preferredScale/100,display.width/basePanel.width,display.height/basePanel.height);
      const panelSize={width:Math.round(basePanel.width*scale),height:Math.round(basePanel.height*scale)};
      const panelX = clamp(x + (petSize.width - panelSize.width) / 2, display.x, display.x + display.width - panelSize.width);
      const below = display.y + display.height - y - petSize.height;
      const above = y - display.y;
      const preferredY = below >= panelSize.height || below >= above ? y + petSize.height : y - panelSize.height;
      const panelY = clamp(preferredY, display.y, display.y + display.height - panelSize.height);
      placeWindow(panel, panelX, panelY, panelSize);
      if(scale!==appliedScale){
        appliedScale=scale;
        panel.webContents.send('traceattention:panelScaleChanged',scale);
      }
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
  function wantsRecords(args = []) { return args.includes('--records') || args.includes('--study-demo'); }
  let recordsLoad;
  async function openRecords(tab) {
    let win = windows.records;
    if (!win) {
      win = create('records', {title:'更多设置 · TraceAttention',width:700,height:600});
      protectWindow(win);
      recordsLoad = win.loadFile(files.records);
    }
    try { await recordsLoad; }
    catch {
      if (windows.records === win && !win.isDestroyed?.()) win.close();
      return {status:'unavailable'};
    }
    if (windows.records !== win || win.isDestroyed?.()) return {status:'unavailable'};
    if (win.webContents.mainFrame.url === pathToFileURL(files.records).href) win.webContents.send('traceattention:showRecords',...(tab==='api'?['api']:[]));
    if (win.isMinimized?.()) win.restore();
    win.show();
    win.focus();
    return {status:'ok'};
  }
  app.on('activate', openPanel);
  app.on('second-instance', (_,args) => { if (wantsRecords(args)) void openRecords(); else openPanel(); });
  ipcMain.handle('traceattention:permissionStatus', event => {
    if (!owned(event, 'panel')) return {status:'denied'};
    return process.platform === 'darwin' ? activity.permissionStatus() : {status:'unavailable'};
  });
  ipcMain.handle('traceattention:memoryRead', (event,id)=>{
    if(!owned(event,'panel') && !owned(event,'records'))return {status:'denied'};
    try {return memory.read(id);} catch {return {status:'unavailable'};}
  });
  ipcMain.handle('traceattention:memoryList', event=>{
    if(!owned(event,'records'))return {status:'denied'};
    try {return {status:'ok',sessions:memory.list()};} catch {return {status:'unavailable'};}
  });
  ipcMain.handle('traceattention:memoryFolder', async event=>{
    if(!owned(event,'records') || !windows.records.isVisible())return {status:'denied'};
    try {
      const error=await electron.shell.openPath(memory.directory());
      return {status:error?'unavailable':'ok'};
    } catch {return {status:'unavailable'};}
  });
  let revision = 0;
  ipcMain.handle('traceattention:memorySave',(event,input)=>{
    if(!owned(event,'records') || !windows.records.isVisible())return {status:'denied'};
    try{
      const result=memory.saveReview(input);
      if(result.status==='ok' && !research.record({event:'review_save',round:input.started}) && research.state().failed)
        publishResearch();
      return result;
    }catch{return {status:'unavailable'};}
  });
  ipcMain.handle('traceattention:memoryReview',async(event,input)=>{
    if(!owned(event,'records') || !windows.records.isVisible())return {status:'denied'};
    if(input?.expectedRevision!==revision)return {status:'config_changed'};
    try{return await vision.review(input);}catch{return {status:'unavailable'};}
  });
  function visionStatus() {
    const state = {...vision.status(),persistence:credentials.state()};
    if (state.active) return {...state, revision};
    const scopes=captureScopes();
    const display=scopes[0];
    return {...state,display:display?.label || '',displayId:display?.id || '',revision,
      displayOptions:scopes.map(({id,label,ids})=>({id,label,count:ids?.length || 1}))};
  }
  function changedConfiguration(action, input) {
    const wasActive = vision.status().active;
    const result = action(input);
    if (result.status !== 'ok') return result;
    revision++;
    if (wasActive) {
      if (vision.status().active) vision.stop();
      panel.webContents.send('traceattention:visionStopped');
    }
    const changedRevision = revision;
    // Deliver notifications after the invoking window receives its new revision.
    setImmediate(() => {
      for (const role of ['panel','records']) {
        const contents = windows[role]?.webContents;
        if (contents && !contents.isDestroyed?.() && contents.mainFrame?.url === pathToFileURL(files[role]).href)
          contents.send('traceattention:visionConfigChanged', changedRevision);
      }
    });
    return {status:'ok', ...visionStatus()};
  }
  const visionActions = {
    visionStatus,
    visionConfigure: input => changedConfiguration(value=>vision.configure(value,credentials.save), input),
    visionClear: () => credentials.clear()?changedConfiguration(vision.clear):{status:'storage_error'},
    generatePlan: async input=>{
      try{return await vision.plan({description:input.description});}catch{return {status:'unavailable'};}
    },
    visionStart(task) {
      const preview = visionStatus();
      if (!preview.displayOptions?.some(s=>s.id===task?.displayId)) {
        return {status:'display_changed',display:preview.display,displayId:preview.displayId,displayOptions:preview.displayOptions};
      }
      return vision.start(task);
    },
    visionAnalyze: progress => vision.analyze(progress),
    visionStop: () => vision.stop()
  };
  const sharedActions = new Set(['visionStatus','visionConfigure','visionClear']);
  const guardedActions = new Set(['visionConfigure','visionClear','visionStart','generatePlan']);
  for (const [name, action] of Object.entries(visionActions)) {
    ipcMain.handle('traceattention:' + name, async (event, input) => {
      const role = owned(event,'panel') ? 'panel' : sharedActions.has(name) && owned(event,'records') ? 'records' : null;
      if (!role || (role==='panel' && ['visionConfigure','visionClear'].includes(name))) return {status:'denied'};
      if (guardedActions.has(name)) {
        if (!windows[role].isVisible()) return {status:'panel_closed'};
        if (input?.expectedRevision !== revision) return {status:'config_changed', ...visionStatus()};
      }
      const result = await action(input);
      updateVisionBadge();
      return result;
    });
  }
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
  const observedTargets = new Map();
  let recentTarget, confirmedTarget, lockedOrigin, generation = 0;
  function clearTargets() {
    generation++; recentTarget=null; confirmedTarget=null; lockedOrigin=null; observedTargets.clear();
  }
  ipcMain.handle('traceattention:sample', async event => {
    if (!owned(event,'panel')) return {status:'denied'};
    const version=generation;
    const result=await activity.sample();
    if (version !== generation) return result;
    if (result.status === 'denied') clearTargets();
    if (result.status !== 'ok') return result;
    const identity=activity.targetFor?.(result);
    if (!identity) return result;
    recentTarget={identity,token:randomUUID(),app:result.app,expires:Date.now()+45000};
    const now=Date.now();
    for (const [token,entry] of observedTargets) {
      if (entry.expires<=now) observedTargets.delete(token);
    }
    if (observedTargets.size>=64) observedTargets.delete(observedTargets.keys().next().value);
    observedTargets.set(recentTarget.token,{identity,expires:now+300000});
    return {...result,targetToken:recentTarget.token};
  });
  ipcMain.handle('traceattention:rememberTarget',(event,token)=>{
    if (!owned(event,'panel')) return {status:'denied'};
    if (!recentTarget || recentTarget.token!==token || Date.now()>recentTarget.expires) return {status:'unavailable'};
    confirmedTarget=recentTarget.identity;
    return {status:'ok',app:recentTarget.app};
  });
  ipcMain.handle('traceattention:clearTarget',event=>{
    if (!owned(event,'panel')) return {status:'denied'};
    clearTargets();
    return {status:'ok'};
  });
  ipcMain.handle('traceattention:lockSwitchOrigin',(event,token)=>{
    if (!owned(event,'panel')) return {status:'denied'};
    const seen=observedTargets.get(token);
    if (!seen || seen.expires<=Date.now()) return {status:'unavailable'};
    lockedOrigin={token,identity:seen.identity};
    return {status:'ok'};
  });
  ipcMain.handle('traceattention:clearSwitchOrigin',(event,token)=>{
    if (!owned(event,'panel')) return {status:'denied'};
    if (lockedOrigin?.token===token) lockedOrigin=null;
    return {status:'ok'};
  });
  ipcMain.handle('traceattention:restoreTarget',(event,token)=>{
    if (!owned(event,'panel')) return {status:'denied'};
    const target=confirmedTarget || (lockedOrigin?.token===token && lockedOrigin?.identity);
    return target && activity.restoreTarget ? activity.restoreTarget(target) : {status:'unavailable'};
  });
  for (const method of ['requestPermission']) {
    ipcMain.handle('traceattention:' + method, event => owned(event, 'panel') ? activity[method]() : { status: 'denied' });
  }
  ipcMain.handle('traceattention:publishStatus', (event, payload) => {
    if (!owned(event, 'panel') || !states.has(payload?.state) || typeof payload.reminder !== 'boolean') return;
    petStatus = {state: payload.state, reminder: payload.reminder,
      reminderReason: payload.reminder && ['timed', 'activity', 'visual'].includes(payload.reminderReason) ? payload.reminderReason : null,
      ...(['distracted','disconnected'].includes(payload.reaction) ? {reaction:payload.reaction} : {}),
      ...(vision.status().active ? {visionActive:true} : {})};
    if (petStatus.visionActive && Array.isArray(payload.trail)) {
      const trail=payload.trail.slice(-5).filter(value=>['aligned','mixed','off_task','uncertain','progress','explore','loop'].includes(value));
      if (trail.length) petStatus.trail=trail;
    }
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
  ipcMain.handle('traceattention:openRecords', (event,tab) => owned(event,'panel') ? openRecords(tab) : {status:'denied'});
  ipcMain.on('traceattention:dragStart', (event, x, y) => {
    if (!owned(event, 'pet') || ![x,y].every(v => Number.isFinite(v) && v >= 0 && v <= 1)) return;
    drag = {x: x * petSize.width, y: y * petSize.height};
  });
  ipcMain.on('traceattention:dragMove', (event, x, y) => {
    if (!owned(event, 'pet') || !drag) return;
    // Use the coordinates of this event. The live cursor can already have moved after release.
    if (![x,y].every(v => Number.isFinite(v) && Math.abs(v) < 2147483647)) return;
    const point = {x: Math.round(x), y: Math.round(y)};
    docked = false;
    align({x: point.x - drag.x, y: point.y - drag.y}, screen.getDisplayNearestPoint(point));
  });
  ipcMain.on('traceattention:dragEnd', event => { if (owned(event, 'pet')) drag = null; });
  await Promise.all([pet.loadFile(files.pet), panel.loadFile(files.panel),
    companion.loadFile(path.join(root, 'frontend/pages/attention-pet/companion.html'))]);
  align();
  broadcastStatus();
  showCompanion(true);
  pet.showInactive();
  if (wantsRecords(process.argv)) await openRecords();
  else if (process.argv.includes('--show-panel')) openPanel();
}
module.exports = { startAttention, dockPosition };
