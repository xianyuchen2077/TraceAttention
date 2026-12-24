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
  t.after(() => {app.emit('before-quit');fs.rmSync(root, { recursive: true, force: true });});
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
    setBounds(bounds) { Object.assign(this.bounds, bounds); this.emit("move"); }
    setPosition(x, y) { this.setBounds({...this.getBounds(), x, y}); }
    hide() { this.visible = false; this.emit("hide"); }
    isVisible() { return !!this.visible; }
    show() { this.visible = true; this.emit("show"); this.shown = (this.shown || 0) + 1; }
  }
  const app = Object.assign(new EventEmitter(), {requestSingleInstanceLock: () => true, whenReady: async () => {}, getPath:name => name==='userData'?root:"/Applications/Test.app/Contents/MacOS/Test", getAppPath: () => root});
  let displayId=11;
  let otherDisplays=[];
  const powerMonitor=new EventEmitter();
  let area = {x:0,y:0,width:1280,height:800};
  const screen = Object.assign(new EventEmitter(), {
    getAllDisplays:()=>[{id:displayId,label:'test display '+displayId},...otherDisplays],
    getCursorScreenPoint: () => cursor, getDisplayNearestPoint: () => { queries++; return {workArea:area}; }, getDisplayMatching: () => ({id:displayId,label:"test display "+displayId,workArea:area}), getPrimaryDisplay: () => ({workArea:area})
  });
  let foreground='first', restored=null;
  const identities=new WeakMap();
  const activity={
    async sample(){const sample={status:'ok',app:foreground,title:''};identities.set(sample,{foreground});return sample;},
    targetFor(sample){return identities.get(sample);},
    restoreTarget(identity){restored=identity.foreground;return {status:'ok'};}
  };
  let configured=false, activeDisplay='', finishFrame;
  function makeVision(_electron,{canCapture}) {
    return {
      status:()=>({configured,active:Boolean(activeDisplay),displayId:activeDisplay}),
      configure(){configured=true;return {status:'ok'};},
      start(task){assert(configured);activeDisplay=task.displayId;return {status:'ok'};},
      analyze(){return canCapture()?new Promise(resolve=>{finishFrame=resolve;}):{status:'panel_open'};},
      cancelFrame(){finishFrame?.({status:'panel_open'});finishFrame=null;},
      stop(){activeDisplay='';return {status:'ok'};},
      clear(){activeDisplay='';configured=false;return {status:'ok'};}
    };
  }
  await startAttention({
    app, screen, powerMonitor, shell:{showItemInFolder(bundle){revealed.push(bundle);}, async openExternal(url) { settingsUrls.push(url); }}, Menu:{buildFromTemplate(items) { menuItems = items; return {popup(){}}; }},
    BrowserWindow: Window, ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: (channel, fn) => listeners.set(channel, fn) }
  },{activity,makeVision});
  const [pet, panel, companion] = windows;
  assert.deepEqual([companion.options.width, companion.options.height], [39,37]);
  assert.equal(companion.ignoresMouse,true);
  if (process.platform === 'darwin') {
    assert.equal(pet.options.type,'panel');
    assert.equal(companion.options.type,'panel');
    assert.equal(panel.options.type,undefined);
  }
  assert.equal(companion.options.focusable,false);
  assert.equal(companion.options.skipTaskbar,true);
  assert.deepEqual([companion.bounds.x,companion.bounds.y], [4,6]);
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
  assert.deepEqual([companion.bounds.x,companion.bounds.y],[1236,756]);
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
  const scalePanel=handlers.get('traceattention:scalePanel');
  const fromPanel={sender:panel.webContents,senderFrame:panel.webContents.mainFrame};
  assert.equal(scalePanel(sender,150),false);
  for(const bad of [999,0,'150',NaN])assert.equal(scalePanel(fromPanel,bad),false);
  assert.equal(scalePanel(fromPanel,150),1.5);
  assert.deepEqual([panel.bounds.width,panel.bounds.height,panel.bounds.x,panel.bounds.y],[402,375,439,255]);
  assert.deepEqual([pet.bounds.x,pet.bounds.y],[559,630]);
  assert.equal(scalePanel(fromPanel,200),2);
  assert.deepEqual([panel.bounds.width,panel.bounds.height],[536,500]);
  area={...area,width:400,height:420};
  screen.emit('display-metrics-changed');
  assert(panel.bounds.x>=0 && panel.bounds.y>=0 && panel.bounds.width<=400 && panel.bounds.height<=420);
  assert(Math.abs(panel.bounds.width/panel.bounds.height-268/250)<.005);
  area={...area,width:1280,height:800};
  screen.emit('display-metrics-changed');
  assert.deepEqual([panel.bounds.width,panel.bounds.height],[536,500]);
  scalePanel(fromPanel,100);
  area = {...area, height:760};
  screen.emit('display-metrics-changed');
  assert.deepEqual([pet.bounds.y,panel.bounds.y], [590,340]);
  area = {...area, height:800};
  screen.emit('display-metrics-changed');
  listeners.get('traceattention:dragStart')(sender,0.5,0.5);
  cursor = {x:490,y:390};
  listeners.get('traceattention:dragMove')(sender, cursor.x, cursor.y);
  assert.deepEqual([pet.bounds.x,pet.bounds.y], [409,306]);
  assert.equal(panel.isVisible(),true);
  assert.deepEqual([panel.bounds.x,panel.bounds.y], [356,474]);
  // Follow the pointer across the seam even while most of the cat would still overlap the old screen.
  const primary = area;
  const secondary = {...area,x:-1280};
  screen.getDisplayNearestPoint = point => ({workArea:point.x < 0 ? secondary : primary});
  cursor = {x:-1,y:390};
  listeners.get('traceattention:dragMove')(sender, cursor.x, cursor.y);
  assert.deepEqual([pet.bounds.x,pet.bounds.y,panel.bounds.x,panel.bounds.y],[-162,306,-268,474]);
  cursor = {x:4000,y:4000};
  listeners.get('traceattention:dragMove')(sender, cursor.x, cursor.y);
  assert.deepEqual([pet.bounds.x,pet.bounds.y,panel.bounds.x,panel.bounds.y], [1118,632,1012,382]);
  listeners.get('traceattention:dragEnd')(sender);
  cursor = {x:-4000,y:-4000};
  listeners.get('traceattention:dragMove')(sender, cursor.x, cursor.y);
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
  await t.test('vision IPC accepts only the trusted panel and binds consent to the previewed display',async sub=>{
    let clock=Date.now();
    sub.mock.method(Date,'now',()=>clock);
    for(const name of ['visionStatus','visionConfigure','visionStart','visionStop','visionAnalyze','visionClear']){
      for(const outsider of [sender,guest,{...panelSender,senderFrame:{url:panelSender.senderFrame.url}}]){
        assert.deepEqual(await handlers.get('traceattention:'+name)(outsider,{}),{status:'denied'});
      }
    }
    panel.show();
    assert.deepEqual(await invoke('visionConfigure',{expectedRevision:0}),{status:'denied'});
    assert.deepEqual(await invoke('visionClear',{expectedRevision:0}),{status:'denied'});
    configured=true;
    const preview=await invoke('visionStatus');
    assert.equal(preview.displayId,'11');
    displayId=12;
    const task={goal:'fixture',step:'step',displayId:preview.displayId,expectedRevision:preview.revision};
    const changed=await invoke('visionStart',task);
    assert.equal(changed.status,'display_changed');
    assert.equal(activeDisplay,'');
    task.displayId=changed.displayId;
    otherDisplays=[{id:14,label:'External'}];
    const all=await invoke('visionStatus');
    assert.match(all.display,/全部.*2/);
    assert.equal(all.displayOptions.length,3);
    const full={...task,displayId:all.displayId};
    assert.equal((await invoke('visionStart',full)).status,'ok');
    screen.emit('display-added',{}, {id:18});
    assert.equal(activeDisplay,'');
    assert.equal((await invoke('visionStart',{...task,displayId:'14'})).status,'ok');
    assert.equal(activeDisplay,'14');
    screen.emit('display-removed',{}, {id:14});
    assert.equal(activeDisplay,'');
    assert.equal((await invoke('visionStart',full)).status,'ok');
    otherDisplays=[];
    screen.emit('display-removed',{}, {id:14});
    assert.equal(activeDisplay,'');
    assert.equal((await invoke('visionStart',full)).status,'display_changed');
    assert.equal((await invoke('visionStart',{...task,displayId:'unknown'})).status,'display_changed');
    for(const reason of ['lock-screen','suspend','display-removed']){
      assert.equal((await invoke('visionStart',task)).status,'ok');
      assert.equal(pet.sent.at(-1)[1].visionActive,true);
      assert.deepEqual(companion.sent.at(-1),pet.sent.at(-1));
      await invoke('publishStatus',{state:'sampling',reminder:false,
        trail:['off_task','private title','mixed','aligned','uncertain','off_task']});
      assert.deepEqual(pet.sent.at(-1)[1].trail,['mixed','aligned','uncertain','off_task']);
      screen.emit('display-removed',{}, {id:99});
      assert.equal(activeDisplay,'12');
      if(reason==='display-removed')screen.emit(reason,{}, {id:12});
      else powerMonitor.emit(reason);
      assert.equal(activeDisplay,'');
      assert.equal(Boolean(pet.sent.at(-1)[1].visionActive),false);
      assert.equal(pet.sent.at(-1)[1].trail,undefined);
      assert.deepEqual(companion.sent.at(-1),pet.sent.at(-1));
      assert.equal(panel.sent.at(-1)[0],'traceattention:visionStopped');
    }
    await invoke('visionStart',task);
    panel.hide();
    // The compositor gets a short grace period after a private window disappears.
    assert.equal((await invoke('visionAnalyze')).status,'panel_open');
    clock+=1000;
    for(const open of [()=>panel.show(),()=>invoke('openRecords')]){
      const flight=invoke('visionAnalyze');
      assert.equal(typeof finishFrame,'function');
      await open();
      assert.deepEqual(await flight,{status:'panel_open'});
      assert.deepEqual(await invoke('visionAnalyze'),{status:'panel_open'});
      if(panel.isVisible()){
        panel.hide();
        clock+=1000;
      }
    }
    await invoke('visionStop');
  });
  const records = handlers.get('traceattention:openRecords');
  assert.deepEqual(await records(panelSender),{status:'ok'});
  const recordWindow=windows.at(-1);
  assert.match(recordWindow.webContents.mainFrame.url,/attention\/records.html$/);
  assert.equal(path.basename(recordWindow.options.webPreferences.preload),'records-settings-preload.cjs');
  await t.test('仅可见记录窗能管理测试，只有本场工作台能写入',async()=>{
    const actor={sender:recordWindow.webContents,senderFrame:recordWindow.webContents.mainFrame};
    const manage=handlers.get('traceattention:research');
    const log=listeners.get('traceattention:researchEvent');
    assert.deepEqual(await manage(panelSender,'start',{participant:'P01'}),{status:'denied'});
    assert.deepEqual(await manage(guest,'query'),{status:'denied'});
    recordWindow.hide();
    assert.deepEqual(await manage(actor,'export',{format:'csv',test:''}),{status:'denied'});
    recordWindow.show();
    const {active}=await manage(actor,'start',{participant:'P01'});
    log(guest,active.id,{event:'task_pause'});
    log(panelSender,'out-of-date',{event:'step_done'});
    log(panelSender,active.id,{event:'task_start',goal:'private'});
    assert.equal((await manage(actor,'stop',{id:active.id})).status,'ok');
    log(panelSender,active.id,{event:'task_resume'});
    const data=await manage(actor,'query');
    assert.deepEqual(data.rows.map(r=>r.event),['test_stop','task_start','test_start']);
    assert(!JSON.stringify(data).includes('private'));
  });
  await t.test('records settings require the visible, exact main frame and a matching revision', async()=>{
    const actor = {sender:recordWindow.webContents,senderFrame:recordWindow.webContents.mainFrame};
    const send = (name,input,who=actor)=>handlers.get('traceattention:'+name)(who,input);
    assert.deepEqual(await invoke('memoryFolder'),{status:'denied'});
    assert.deepEqual(await invoke('memoryList'),{status:'denied'});
    assert.deepEqual(await send('memoryRead','../outside'),{status:'invalid_task'});
    assert.deepEqual(await send('memoryList',{}, {...actor,senderFrame:{url:actor.senderFrame.url}}),{status:'denied'});
    const initial = await send('visionStatus');
    for(const name of ['memoryReview','memorySave']){
      assert.deepEqual(await invoke(name),{status:'denied'});
      assert.deepEqual(await send(name,{}, {...actor,senderFrame:{url:actor.senderFrame.url}}),{status:'denied'});
      recordWindow.hide();
      assert.deepEqual(await send(name,{}),{status:'denied'});
      recordWindow.show();
    }
    assert.deepEqual(await send('memoryReview',{expectedRevision:-1}),{status:'config_changed'});
    for(const name of ['visionStart','visionStop','visionAnalyze','generatePlan','sample','restoreTarget']){
      assert.deepEqual(await send(name,{}),{status:'denied'});
    }
    assert.deepEqual(await send('visionStatus',{}, {...actor,senderFrame:{url:actor.senderFrame.url}}),{status:'denied'});
    const url=actor.senderFrame.url;
    actor.senderFrame.url=url+'?wrong';
    assert.deepEqual(await send('visionStatus'),{status:'denied'});
    actor.senderFrame.url=url;
    recordWindow.hide();
    assert.deepEqual(await send('visionClear',{expectedRevision:initial.revision}),{status:'panel_closed'});
    recordWindow.show();panel.show();
    const task={goal:'test',step:'test',displayId:initial.displayId,expectedRevision:initial.revision};
    assert.equal((await invoke('visionStart',task)).status,'ok');
    const cleared=await send('visionClear',{expectedRevision:initial.revision});
    assert.equal(cleared.configured,false);assert.equal(cleared.active,false);
    assert.equal(cleared.revision,initial.revision+1);
    assert.equal(panel.sent.at(-1)[0],'traceattention:visionStopped');
    for(const name of ['visionStart','generatePlan']){
      const stale=await invoke(name,task);
      assert.equal(stale.status,'config_changed');assert.equal(stale.revision,cleared.revision);
    }
    assert.equal((await send('visionConfigure',{})).status,'config_changed');
    const stopped=panel.sent.filter(([name])=>name==='traceattention:visionStopped').length;
    const next=await send('visionConfigure',{expectedRevision:cleared.revision});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(next.revision,cleared.revision+1);
    for(const win of [panel,recordWindow])assert.deepEqual(win.sent.at(-1),['traceattention:visionConfigChanged',next.revision]);
    assert.equal(panel.sent.filter(([name])=>name==='traceattention:visionStopped').length,stopped);
    panel.hide();
  });
  const navigations=()=>recordWindow.sent.filter(([name])=>name==='traceattention:showRecords');
  assert(navigations().length>=1);
  await records(panelSender,'api');
  assert.deepEqual(navigations().at(-1),['traceattention:showRecords','api']);
  const priorNavigations=navigations().length;
  const windowCount=windows.length;
  await records(panelSender);
  assert.equal(navigations().length,priorNavigations+1);
  assert.deepEqual(navigations().at(-1),['traceattention:showRecords']);
  app.emit('second-instance',{},['--study-demo']);
  assert.equal(windows.length,windowCount);
  const publish = handlers.get('traceattention:publishStatus');
  const status = {state:'sampling', reminder:true, reminderReason:'activity', label:'private window title'};
  const prior = sent.length;
  publish(sender, status);
  publish({...panelSender, senderFrame:{}}, status);
  publish(panelSender, {...status, state:'private title'});
  assert.equal(sent.length, prior);
  for (const reaction of ['distracted','disconnected','private text']) {
    publish(panelSender, {...status, reaction});
    assert.deepEqual(companion.sent.at(-1),pet.sent.at(-1));
    assert.equal(pet.sent.at(-1)[1].reaction,reaction==='private text'?undefined:reaction);
  }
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

  await t.test('dragging and following preserve window sizes on 125% and 150% Windows displays', sub => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', {...platform, value:'win32'});
    sub.after(() => Object.defineProperty(process, 'platform', platform));
    const right = {id:1, scaleFactor:1.25, workArea:{x:0, y:0, width:1280, height:800}};
    const left = {id:2, scaleFactor:1.5, workArea:{x:-1024, y:-128, width:1024, height:768}};
    const displayAt = point => point.x < 0 ? left : right;
    sub.mock.method(screen, 'getDisplayNearestPoint', displayAt);
    sub.mock.method(screen, 'getDisplayMatching', displayAt);
    const expected = [[pet,162,168], [panel,268,250], [companion,39,37]];

    // Chromium encloses both edges when converting a rect to pixels and back to DIPs.
    function roundTrip(start, length, scale) {
      const physicalStart = Math.floor(start * scale);
      const physicalEnd = Math.ceil((start + length) * scale);
      const origin = Math.floor(physicalStart / scale);
      return [origin, Math.ceil(physicalEnd / scale) - origin];
    }
    const writes = new Map();
    for (const [win] of expected) {
      writes.set(win, []);
      sub.mock.method(win, 'setBounds', bounds => {
        writes.get(win).push({...bounds});
        const scale = displayAt(bounds).scaleFactor;
        const [x,width] = roundTrip(bounds.x, bounds.width, scale);
        const [y,height] = roundTrip(bounds.y, bounds.height, scale);
        Object.assign(win.bounds, {x,y,width,height});
        win.emit('move');
      });
    }
    item.click({checked:false});
    sub.mock.timers.enable({apis:['setInterval']});
    item.click({checked:true});
    sub.after(() => item.click({checked:false}));
    listeners.get('traceattention:dragStart')(sender, 0.5, 0.5);
    function move(x, y) {
      cursor = {x,y};
      listeners.get('traceattention:dragMove')(sender, x, y);
      sub.mock.timers.tick(33);
    }
    for (let pass = 0; pass < 8; pass++) {
      const direction = pass % 2 ? -1 : 1;
      for (let i = 0; i < 16; i++) {
        move(direction * (220 + 7 * i), 175 + 3 * i);
      }
    }
    move(221,177);
    const parkedWrites = expected.map(([win]) => writes.get(win).length);
    for (let i = 0; i < 8; i++) move(221,177);
    assert.deepEqual(expected.map(([win]) => writes.get(win).length), parkedWrites,
      'Fractional readback should not retrigger moves while the pointer is stationary');
    function checkPositions(positions) {
      expected.forEach(([win], i) => {
        const actual = win.getBounds(), [x,y] = positions[i];
        assert(Math.abs(actual.x - x) <= 2 && Math.abs(actual.y - y) <= 2,
          `Expected (${x},${y}) within rounding tolerance, got (${actual.x},${actual.y})`);
      });
    }
    move(1279, 799);
    checkPositions([[1118,632], [1012,382], [1236,756]]);
    move(-1023, -127);
    checkPositions([[-1024,-128], [-1024,40], [-1019,-121]]);
    listeners.get('traceattention:dragEnd')(sender);
    for (const [win,width,height] of expected) {
      const requests = writes.get(win);
      assert(requests.length >= 128, 'Expected the window to follow each pointer move');
      assert(requests.every(b => b.width === width && b.height === height),
        `All moves must use the design size ${width}×${height} DIP`);
      const actual = win.getBounds();
      assert(Math.abs(actual.width - width) <= 2 && Math.abs(actual.height - height) <= 2);
    }
  });
});

test('a scaled Windows work area must stay on its monitor even when Electron returns unscaled work coordinates',()=>{
  const display={scaleFactor:1.5,bounds:{x:0,y:0,width:1138,height:640},
    workArea:{x:0,y:0,width:1707,height:912}};
  assert.deepEqual(dockPosition(display,'win32'),{x:488,y:440});
  assert.deepEqual(dockPosition({...display,workArea:{x:0,y:0,width:1138,height:608}},'win32'),{x:488,y:440});
  assert.deepEqual(dockPosition({...display,bounds:{x:1138,y:0,width:1706,height:960},
    workArea:{x:1706,y:0,width:2561,height:1392}},'win32'),{x:1910,y:760});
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

test('records preload exposes configuration and scoped review operations and sends revision-only notifications',async()=>{
  const vm=require('node:vm'),fs=require('node:fs');
  const bus=new EventEmitter();
  let api;
  bus.invoke=(name,payload)=>({name,payload});
  const source=fs.readFileSync(require.resolve('../backend/services/system/routes/records-settings-preload.cjs'),'utf8');
  vm.runInNewContext(source,{require(name){
    assert.equal(name,'electron');
    return {ipcRenderer:bus,contextBridge:{exposeInMainWorld(name,value){
      assert.equal(name,'traceattentionSettings');api=value;
    }}};
  }});
  assert.deepEqual(Object.keys(api).sort(),['memoryFolder','memoryList','memoryRead','memoryReview','memorySave','onShowRecords','onVisionConfigChanged','research','visionClear','visionConfigure','visionStatus']);
  const command=api.visionConfigure({expectedRevision:2,goal:'ignored'});
  assert.equal(command.name,'traceattention:visionConfigure');assert.equal(command.payload.expectedRevision,2);
  assert.ok(!Object.hasOwn(command.payload,'goal'));
  assert.equal(api.visionClear({expectedRevision:3}).payload.expectedRevision,3);
  const notifications=[];
  const unsubscribe=api.onVisionConfigChanged((...args)=>notifications.push(args));
  bus.emit('traceattention:visionConfigChanged',{privateSender:true},4);
  unsubscribe();bus.emit('traceattention:visionConfigChanged',{},5);
  assert.deepEqual(notifications,[[4]]);
});

test('桌面通道只转发已勾选的多帧授权，换步时传递同名步骤的位置',()=>{
  const vm=require('node:vm'),fs=require('node:fs');
  let panel;
  const source=fs.readFileSync(require.resolve('../backend/services/system/routes/attention-preload.cjs'),'utf8');
  vm.runInNewContext(source,{process:{platform:'win32'},require:()=>({
    ipcRenderer:{invoke:(_,payload)=>structuredClone(payload)},
    contextBridge:{exposeInMainWorld:(_,api)=>{panel=api}}
  })});
  const task={goal:'复习',step:'读图',started:1,memory:true,multiFrame:true,intervalSeconds:10,notes:'本地备注'};
  const approved=panel.visionStart(task);
  assert.equal(approved.multiFrame,true);
  assert.equal(approved.intervalSeconds,10);
  assert.equal(approved.notes,undefined);
  assert.equal(panel.visionStart({...task,multiFrame:'true'}).multiFrame,undefined);
  assert.deepEqual(panel.visionAnalyze({...task,stepIndex:3}),{step:'读图',started:1,stepIndex:3});
});
