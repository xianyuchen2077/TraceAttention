'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMacActivity } = require('../backend/services/focus/api/mac-activity.cjs');

function setup({permission='granted', platform='darwin', onSources, foreground} = {}) {
  const calls = {sources:0, foreground:0};
  const state = {permission};
  const electron = {
    systemPreferences:{getMediaAccessStatus(type) {assert.equal(type,'screen'); return state.permission;}},
    desktopCapturer:{async getSources(options) {
      calls.sources++;
      assert.deepEqual(options,{types:['window'],thumbnailSize:{width:0,height:0},fetchWindowIcons:false});
      if (onSources) return onSources(state);
      return [{id:'window:170:0',name:'Other'}, {id:'screen:17:0',name:'Screen'}, {id:'window:17:0',name:'Notes'}];
    }}
  };
  const activity = createMacActivity(electron,{platform, execute:async (_, args) => {
    calls.script = args[3];
    const item = foreground ? foreground(calls.foreground++) : {app:'Preview',pid:42,windowId:17};
    return {stdout:JSON.stringify(item)};
  }});
  return {activity,state,calls};
}

test('only explicit requests can prompt macOS for screen permission',async()=>{
  const {activity,state,calls} = setup({permission:'not-determined',onSources(s){s.permission='granted';return [];}});
  assert.deepEqual(await activity.sample(),{status:'denied'});
  assert.equal(calls.sources,0);
  assert.equal(calls.script,undefined);
  assert.deepEqual(await activity.requestPermission(),{status:'ok'});
  assert.equal(calls.sources,1);
  state.permission='denied';
  assert.deepEqual(await activity.sample(),{status:'denied'});
  assert.equal(calls.sources,1);
});
test('passive permission check never enumerates windows or requests access',async()=>{
  const {activity,state,calls}=setup();
  for (const [system,expected] of [['not-determined','pending'],['denied','denied'],['restricted','denied'],['unknown','unavailable'],['granted','ok']]) {
    state.permission=system;
    assert.deepEqual(await activity.permissionStatus(),{status:expected});
  }
  assert.equal(calls.sources,0);
  assert.equal(calls.script,undefined);
});
test('macOS denied, restricted, unknown and unsupported results',async()=>{
  for(const [permission,platform,expected] of [['denied','darwin','denied'],['restricted','darwin','denied'],['unknown','darwin','unavailable'],['granted','linux','unavailable']]) {
    const {activity}=setup({permission,platform});
    assert.deepEqual(await activity.requestPermission(),{status:expected});
    assert.deepEqual(await activity.sample(),{status:expected});
  }
});
test('stable foreground window joins by exact window ID; races discard titles',async()=>{
  assert.deepEqual(await setup().activity.sample(),{status:'ok',app:'Preview',title:'Notes'});
  const {activity} = setup({foreground:i=>i ? {app:'Finder',pid:7,windowId:19} : {app:'Preview',pid:42,windowId:17}});
  assert.deepEqual(await activity.sample(),{status:'ok',app:'Finder',title:''});
  const revoked=setup({onSources(state){state.permission='denied';return [];}});
  assert.deepEqual(await revoked.activity.sample(),{status:'denied'});
  const missing=setup({onSources:()=>[]});
  assert.deepEqual(await missing.activity.sample(),{status:'ok',app:'Preview',title:''});
  const broken=setup({foreground:()=>({})});
  assert.deepEqual(await broken.activity.sample(),{status:'unavailable'});
});

test('real JXA filters by layer and process, returning only foreground identity', {skip:process.platform !== 'darwin'},async()=>{
  const {activity,calls}=setup();
  await activity.sample();
  assert.doesNotMatch(calls.script,/CGRequestScreenCaptureAccess|CGPreflightScreenCaptureAccess|kCGWindowName/);
  const fixture = `
    function run() {
      const rows=[{kCGWindowOwnerPID:42,kCGWindowLayer:2,kCGWindowNumber:1},
        {kCGWindowOwnerPID:99,kCGWindowLayer:0,kCGWindowNumber:2},
        {kCGWindowOwnerPID:42,kCGWindowLayer:0,kCGWindowNumber:17}];
      return frontWindow('Preview',42,ObjC.castObjectToRef($(rows)));
    }
  `;
  const run=require('node:util').promisify(require('node:child_process').execFile);
  const {stdout}=await run('/usr/bin/osascript',['-l','JavaScript','-e',calls.script+fixture]);
  assert.deepEqual(JSON.parse(stdout),{app:'Preview',pid:42,windowId:17});
});
