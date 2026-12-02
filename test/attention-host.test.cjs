'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { startAttention } = require('../backend/services/system/api/attention-host.cjs');

test('plugin manifest drives both isolated windows and IPC verifies the frame and role', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'attention-host-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'plugins/traceattention'), { recursive: true });
  fs.writeFileSync(path.join(root, 'plugins/traceattention/plugin.json'), JSON.stringify({
    id: 'traceattention', panel: 'frontend/pages/a.html', pet: 'frontend/pages/b.html'
  }));
  const windows = [], handlers = new Map(), listeners = new Map();
  const sent = [];
  let cursor = {x:0, y:0};
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.bounds = {x:0, y:0, ...options};
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {}, mainFrame: {}, send: (...args) => sent.push(args) });
      windows.push(this);
    }
    async loadFile(file) { this.webContents.mainFrame.url = pathToFileURL(file).href; }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} showInactive() {} focus() {}
    getBounds() { return {...this.bounds}; }
    setPosition(x, y) { Object.assign(this.bounds, {x, y}); this.emit("move"); }
    hide() { this.visible = false; }
    isVisible() { return !!this.visible; }
    show() { this.visible = true; this.shown = (this.shown || 0) + 1; }
  }
  await startAttention({
    app: Object.assign(new EventEmitter(), { requestSingleInstanceLock: () => true, whenReady: async () => {}, getAppPath: () => root }),
    screen: {on() {}, getCursorScreenPoint: () => cursor, getDisplayMatching() {return this.getPrimaryDisplay();}, getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1280, height: 800 } }) },
    BrowserWindow: Window, ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: (channel, fn) => listeners.set(channel, fn) }
  });
  const [pet, panel] = windows;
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
  listeners.get('traceattention:dragStart')(sender);
  cursor = {x:4000,y:4000};
  listeners.get('traceattention:dragMove')(sender);
  assert.deepEqual([pet.bounds.x,pet.bounds.y,panel.bounds.x,panel.bounds.y], [1118,382,1012,550]);
  listeners.get('traceattention:dragEnd')(sender);
  cursor = {x:-4000,y:-4000};
  listeners.get('traceattention:dragMove')(sender);
  assert.equal(pet.bounds.x,1118);
  handlers.get('traceattention:hidePanel')(sender);
  assert.equal(panel.isVisible(),true);
  open(sender);
  assert.equal(panel.isVisible(),false);
  open(sender);
  handlers.get('traceattention:hidePanel')({sender:panel.webContents,senderFrame:panel.webContents.mainFrame});
  assert.equal(panel.isVisible(),false);
  const panelSender = {sender:panel.webContents, senderFrame:panel.webContents.mainFrame};
  const publish = handlers.get('traceattention:publishStatus');
  const status = {state:'sampling', reminder:true, label:'private window title'};
  const prior = sent.length;
  publish(sender, status);
  publish({...panelSender, senderFrame:{}}, status);
  publish(panelSender, {...status, state:'private title'});
  assert.equal(sent.length, prior);
  publish(panelSender, status);
  assert.deepEqual(sent.at(-1), ['traceattention:status', {state:'sampling',reminder:true}]);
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
