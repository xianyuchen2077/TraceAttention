'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startAttention, dockPosition } = require('../backend/services/system/api/attention-host.cjs');

test('plugin manifest drives both isolated windows and IPC verifies the frame and role', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'attention-host-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'plugins/traceattention'), { recursive: true });
  fs.writeFileSync(path.join(root, 'plugins/traceattention/plugin.json'), JSON.stringify({
    id: 'traceattention', panel: 'frontend/pages/a.html', pet: 'frontend/pages/b.html'
  }));
  const windows = [], handlers = new Map(), listeners = new Map();
  const sent = [];
  let menuItems, queries = 0;
  const settingsUrls = [], revealed=[];
  let cursor = {x:0, y:0};
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.sent = [];
      this.bounds = {x:0, y:0, ...options};
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, mainFrame: {}, send: (...args) => { sent.push(args); this.sent.push(args); } });
      windows.push(this);
    }
    async loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setIgnoreMouseEvents(value) { this.ignoresMouse = value; } showInactive() { this.visible = true; } focus() {}
    getBounds() { return {...this.bounds}; }
    setPosition(x, y) { Object.assign(this.bounds, {x, y}); this.emit("move"); }
    hide() { this.visible = false; }
    isVisible() { return !!this.visible; }
    show() { this.visible = true; this.shown = (this.shown || 0) + 1; }
  }
  const app = Object.assign(new EventEmitter(), {requestSingleInstanceLock: () => true, whenReady: async () => {}, getPath:() => "/Applications/Test.app/Contents/MacOS/Test", getAppPath: () => root});
  let area = {x:0,y:0,width:1280,height:800};
  const screen = Object.assign(new EventEmitter(), {
    getCursorScreenPoint: () => cursor, getDisplayNearestPoint: () => { queries++; return {workArea:area}; }, getDisplayMatching: () => ({workArea:area}), getPrimaryDisplay: () => ({workArea:area})
  });
  let foreground='first', restored=null;
  const identities=new WeakMap();
  const activity={
    async sample(){const sample={status:'ok',app:foreground,title:''};identities.set(sample,{foreground});return sample;},
    targetFor(sample){return identities.get(sample);},
    restoreTarget(identity){restored=identity.foreground;return {status:'ok'};}
  };
  await startAttention({
    app, screen, shell:{showItemInFolder(bundle){revealed.push(bundle);}, async openExternal(url) { settingsUrls.push(url); }}, Menu:{buildFromTemplate(items) { menuItems = items; return {popup(){}}; }},
    BrowserWindow: Window, ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: (channel, fn) => listeners.set(channel, fn) }
  },{activity});
  t.after(() => app.emit('before-quit'));
  const [pet, panel, companion] = windows;
  assert.deepEqual([companion.options.width, companion.options.height], [58,56]);
  assert.equal(companion.ignoresMouse,true);
  assert.equal(companion.options.focusable,false);
  assert.equal(companion.options.skipTaskbar,true);
  assert.deepEqual([companion.bounds.x,companion.bounds.y], [16,20]);
  assert.deepEqual(companion.sent,pet.sent);
  const guest = {sender:companion.webContents,senderFrame:companion.webContents.mainFrame};
  assert.deepEqual(await handlers.get('traceattention:sample')(guest), {status:'denied'});
  handlers.get('traceattention:openPanel')(guest);
  assert.equal(panel.isVisible(),false);
  const before = sent.length;
  handlers.get('traceattention:publishStatus')(guest,{state:'paused',reminder:false});
  assert.equal(sent.length,before);
  const moved = new Promise(resolve => companion.once('move',resolve));
  cursor = {x:1279,y:799};
  await moved;
  assert.deepEqual([companion.bounds.x,companion.bounds.y],[1205,723]);
  pet.webContents.emit('context-menu');
  const item = menuItems.find(i=>i.type==='checkbox');
  assert.equal(item.checked,true);
  item.click({checked:false});
  const stopped = queries;
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.equal(queries,stopped);
  assert.equal(companion.isVisible(),false);
  cursor = {x:0,y:0};
  item.click({checked:true});
  assert.equal(pet.options.alwaysOnTop, true);
  assert.equal(panel.options.webPreferences.sandbox, true);
  const contents = pet.webContents;
  assert.ok(contents.mainFrame.url.endsWith('/frontend/pages/b.html'));
  const sender = { sender: contents, senderFrame: contents.mainFrame };
  assert.deepEqual(await handlers.get('traceattention:sample')(sender), { status: 'denied' });
  const open = handlers.get('traceattention:openPanel');
  open({ ...sender, senderFrame: {} });
  assert.equal(panel.isVisible(), false);
  open(sender);
  assert.equal(panel.isVisible(), true);
  assert.equal(panel.options.parent, pet);
  assert.equal(panel.options.frame, false);
  assert.deepEqual([pet.bounds.width,pet.bounds.height,panel.bounds.width,panel.bounds.height], [162,168,268,250]);
  assert.deepEqual([pet.bounds.x,pet.bounds.y,panel.bounds.x,panel.bounds.y], [559,630,506,380]);
  area = {...area, height:760};
  screen.emit('display-metrics-changed');
  assert.deepEqual([pet.bounds.y,panel.bounds.y], [590,340]);
  area = {...area, height:800};
  screen.emit('display-metrics-changed');
  listeners.get('traceattention:dragStart')(sender);
  cursor = {x:4000,y:4000};
  listeners.get('traceattention:dragMove')(sender);
  assert.deepEqual([pet.bounds.x,pet.bounds.y,panel.bounds.x,panel.bounds.y], [1118,632,1012,382]);
  listeners.get('traceattention:dragEnd')(sender);
  cursor = {x:-4000,y:-4000};
  listeners.get('traceattention:dragMove')(sender);
  assert.equal(pet.bounds.x,1118);
  area = {x:-1280,y:0,width:1280,height:800};
  screen.emit('display-removed');
  assert.deepEqual([pet.bounds.x,pet.bounds.y,panel.bounds.x,panel.bounds.y], [-162,632,-268,382]);
  app.emit('second-instance');
  assert.deepEqual([pet.bounds.x,pet.bounds.y], [-162,632]);
  handlers.get('traceattention:hidePanel')(sender);
  assert.equal(panel.isVisible(),true);
  open(sender);
  assert.equal(panel.isVisible(),false);
  open(sender);
  handlers.get('traceattention:hidePanel')({sender:panel.webContents,senderFrame:panel.webContents.mainFrame});
  assert.equal(panel.isVisible(),false);
  const panelSender = {sender:panel.webContents, senderFrame:panel.webContents.mainFrame};
  const settings = handlers.get('traceattention:openRecordingSettings');
  for (const rejected of [guest, sender, {...panelSender,senderFrame:{}}]) {
    assert.deepEqual(await settings(rejected), {status:'denied'});
  }
  assert.deepEqual(settingsUrls, []);
  const mac = process.platform === 'darwin';
  assert.deepEqual(await settings(panelSender, 'https://example.invalid/'), {status:mac ? 'ok' : 'unavailable'});
  assert.deepEqual(settingsUrls, mac ? ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture'] : []);
  for (const name of ['permissionStatus','revealCurrentApp']) {
    const method = handlers.get('traceattention:'+name);
    for (const rejected of [guest,sender,{...panelSender,senderFrame:{}}]) {
      assert.deepEqual(await method(rejected),{status:'denied'});
    }
  }
  assert.deepEqual(revealed,[]);
  assert.deepEqual(await handlers.get('traceattention:revealCurrentApp')(panelSender,'/untrusted.app'), {status:mac?'ok':'unavailable'});
  assert.deepEqual(revealed,mac?['/Applications/Test.app']:[]);
  for (const name of ['openRecords','rememberTarget','restoreTarget','clearTarget']) {
    assert.deepEqual(await handlers.get('traceattention:'+name)(guest,'fake'),{status:'denied'});
  }
  assert.deepEqual(await handlers.get('traceattention:rememberTarget')(panelSender,'forged'),{status:'unavailable'});
  assert.deepEqual(await handlers.get('traceattention:restoreTarget')(panelSender),{status:'unavailable'});
  const invoke=(name,arg)=>handlers.get('traceattention:'+name)(panelSender,arg);
  const first=await invoke('sample');
  foreground='second';
  const second=await invoke('sample');
  assert.equal((await invoke('restoreTarget',first.targetToken)).status,'unavailable');
  assert.equal((await invoke('lockSwitchOrigin',first.targetToken)).status,'ok');
  assert.equal((await invoke('restoreTarget',first.targetToken)).status,'ok');
  assert.equal(restored,'first');
  assert.equal((await invoke('rememberTarget',second.targetToken)).status,'ok');
  await invoke('restoreTarget',first.targetToken);
  assert.equal(restored,'second');
  await invoke('clearTarget');
  assert.equal((await invoke('lockSwitchOrigin',first.targetToken)).status,'unavailable');
  assert.equal((await invoke('restoreTarget',second.targetToken)).status,'unavailable');
  const records = handlers.get('traceattention:openRecords');
  assert.deepEqual(await records(panelSender),{status:'ok'});
  const recordWindow=windows.at(-1);
  assert.match(recordWindow.webContents.mainFrame.url,/attention\/records.html$/);
  assert.equal(recordWindow.options.webPreferences.preload,undefined);
  const windowCount=windows.length;
  await records(panelSender);
  app.emit('second-instance',{},['--study-demo']);
  assert.equal(windows.length,windowCount);
  const publish = handlers.get('traceattention:publishStatus');
  const status = {state:'sampling', reminder:true, reminderReason:'activity', label:'private window title'};
  const prior = sent.length;
  publish(sender, status);
  publish({...panelSender, senderFrame:{}}, status);
  publish(panelSender, {...status, state:'private title'});
  assert.equal(sent.length, prior);
  for (const [reminder, input, expected] of [[true,'timed','timed'],[true,'private title',null],[false,'activity',null],[true,'activity','activity']]) {
    publish(panelSender, {...status, reminder, reminderReason:input});
    assert.deepEqual(companion.sent.at(-1),pet.sent.at(-1));
    assert.deepEqual(sent.at(-1), ['traceattention:status', {state:'sampling',reminder,reminderReason:expected}]);
  }
  open(sender);
  open(sender);
  assert.equal(panel.isVisible(), true);
  assert.deepEqual(sent.at(-1), ['traceattention:openReminder']);
  handlers.get('traceattention:hidePanel')(panelSender);
  const enable = handlers.get('traceattention:setTickEnabled');
  enable(panelSender, true);
  try {
    await new Promise(resolve => setTimeout(resolve, 1100));
    assert.equal(panel.isVisible(), false);
    assert.deepEqual(sent.at(-1), ['traceattention:tick']);
  } finally { enable(panelSender, false); }
});

test('docks on the usable side of the system bar across display layouts', () => {
  const bounds = {x:-1280,y:0,width:1280,height:800};
  function point(x,y,width,height,platform='win32') {
    return dockPosition({bounds,workArea:{x,y,width,height}},platform);
  }
  assert.deepEqual(point(-1280,24,1280,720,'darwin'), {x:-721,y:576});
  assert.deepEqual(point(-1280,40,1280,760), {x:-721,y:40});
  assert.deepEqual(point(-1240,24,1240,776,'darwin'), {x:-1240,y:328});
  assert.deepEqual(point(-1280,0,1240,800), {x:-202,y:316});
  assert.deepEqual(point(-1280,24,1280,776,'darwin'), {x:-721,y:630});
});
