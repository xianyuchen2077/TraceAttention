'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);

// JXA accesses native frameworks directly, without sending Apple Events.
const script = `
ObjC.import('AppKit');
ObjC.import('CoreGraphics');

function run(args) {
  if (args.length) {
    const [pid, windowId, started, hostPid] = args.map(Number);
    const currentPid = $.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier;
    if (currentPid !== hostPid && currentPid !== pid) return 'unavailable';
    const target = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
    if (!target || target.isNil() || target.terminated || Number(target.launchDate.timeIntervalSince1970) !== started)
      return 'unavailable';
    const current = JSON.parse(frontWindow('', pid, $.CGWindowListCopyWindowInfo(17, 0)));
    if (current.windowId !== windowId) return 'unavailable';
    return target.activateWithOptions(2) ? 'ok' : 'unavailable';
  }
  const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  if (!front || !front.processIdentifier) return JSON.stringify({ status: 'unavailable' });
  const app = ObjC.unwrap(front.localizedName);
  if (!app) return JSON.stringify({ status: 'unavailable' });
  // CoreGraphics returns a CFArrayRef. JXA exposes NSArray methods after bridging it.
  const item = JSON.parse(frontWindow(app, front.processIdentifier, $.CGWindowListCopyWindowInfo(17, 0)));
  item.started = Number(front.launchDate.timeIntervalSince1970) || 0;
  return JSON.stringify(item);
}

function frontWindow(app, pid, listRef) {
  const windows = listRef && ObjC.castRefToObject(listRef);
  if (!windows || windows.isNil()) return JSON.stringify({ status: 'unavailable' });
  for (let index = 0; index < windows.count; index++) {
    const window = windows.objectAtIndex(index);
    const value = key => ObjC.unwrap(window.objectForKey(key));
    if (value('kCGWindowOwnerPID') === pid && value('kCGWindowLayer') === 0) {
      return JSON.stringify({app: app, pid: pid, windowId: value('kCGWindowNumber') || 0});
    }
  }
  return JSON.stringify({app: app, pid: pid, windowId: 0});
}
`;

function createMacActivity(electron, { platform = process.platform, execute = run } = {}) {
  const targets = new WeakMap();
  const issued = new WeakSet();
  function permission() {
    if (platform !== 'darwin') return 'unavailable';
    try {
      return electron.systemPreferences.getMediaAccessStatus('screen');
    } catch { return 'unavailable'; }
  }
  function outcome(state) {
    if (state === 'granted') return {status:'ok'};
    if (['denied', 'restricted', 'not-determined'].includes(state)) return {status:'denied'};
    return {status:'unavailable'};
  }
  function sources() {
    return electron.desktopCapturer.getSources({
      types:['window'], thumbnailSize:{width:0, height:0}, fetchWindowIcons:false
    });
  }
  async function requestPermission() {
    const state = permission();
    if (state !== 'denied' && state !== 'not-determined') return outcome(state);
    // Screen access has no askForMediaAccess method. Only this explicitly requested
    // enumeration may start the OS's screen-recording permission flow.
    try { await sources(); } catch { /* Recheck TCC even if enumeration failed. */ }
    return outcome(permission());
  }
  async function foreground() {
    const {stdout} = await execute('/usr/bin/osascript', ['-l','JavaScript','-e',script], {
      timeout:4000, maxBuffer:128 * 1024
    });
    const item = JSON.parse(stdout);
    if (typeof item.app !== 'string' || !item.app.trim() ||
        !Number.isSafeInteger(item.pid) || item.pid <= 0 ||
        !Number.isSafeInteger(item.windowId) || item.windowId < 0) throw Error('No foreground application');
    return item;
  }
  async function sample() {
    const access = outcome(permission());
    if (access.status !== 'ok') return access;
    try {
      const first = await foreground();
      if (!first.windowId) return {status:'ok', app:first.app, title:''};
      const available = await sources();
      const latest = await foreground();
      const currentAccess = outcome(permission());
      if (currentAccess.status !== 'ok') return currentAccess;
      let title = '';
      if (first.pid === latest.pid && first.windowId === latest.windowId && first.app === latest.app) {
        const prefix = 'window:' + latest.windowId + ':';
        const source = available.find(entry => entry.id.startsWith(prefix));
        if (typeof source?.name === 'string') title = source.name;
      }
      const sample = {status:'ok', app:latest.app, title};
      if (first.pid === latest.pid && first.windowId === latest.windowId && first.started === latest.started &&
          latest.pid !== process.pid && latest.windowId > 0 && Number.isFinite(latest.started) && latest.started > 0) {
        const identity = Object.freeze({pid:latest.pid, windowId:latest.windowId, started:latest.started});
        targets.set(sample, identity);
        issued.add(identity);
      }
      return sample;
    } catch {
      const currentAccess = outcome(permission());
      return currentAccess.status === 'denied' ? currentAccess : {status:'unavailable'};
    }
  }
  function permissionStatus() {
    const state = permission();
    return state === 'not-determined' ? {status:'pending'} : outcome(state);
  }
  async function restoreTarget(identity) {
    if (!issued.has(identity)) return {status:'unavailable'};
    const access = outcome(permission());
    if (access.status !== 'ok') return access;
    try {
      const {stdout} = await execute('/usr/bin/osascript',
        ['-l','JavaScript','-e',script, ...[identity.pid, identity.windowId, identity.started, process.pid].map(String)], {timeout:4000});
      return {status:stdout.trim() === 'ok' ? 'ok' : 'unavailable'};
    } catch { return {status:'unavailable'}; }
  }
  return {sample, requestPermission, permissionStatus, targetFor:sample => targets.get(sample) || null, restoreTarget};
}

module.exports = { createMacActivity };
