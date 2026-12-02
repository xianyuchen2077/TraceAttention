'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const run = promisify(execFile);

// Both TCC checks run in the same helper, under the application's responsible host.
// JXA accesses native frameworks directly, without sending Apple Events.
const script = `
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
ObjC.bindFunction('CGPreflightScreenCaptureAccess', ['bool', []]);

function run(args) {
  if (!$.CGPreflightScreenCaptureAccess()) {
    if (args[0] !== 'request') return JSON.stringify({ status: 'denied' });
    ObjC.bindFunction('CGRequestScreenCaptureAccess', ['bool', []]);
    $.CGRequestScreenCaptureAccess();
    if (!$.CGPreflightScreenCaptureAccess()) return JSON.stringify({ status: 'denied' });
  }
  if (args[0] === 'request') return JSON.stringify({ status: 'ok' });
  const front = $.NSWorkspace.sharedWorkspace.frontmostApplication;
  if (!front || !front.processIdentifier) return JSON.stringify({ status: 'unavailable' });
  const app = ObjC.unwrap(front.localizedName);
  if (!app) return JSON.stringify({ status: 'unavailable' });
  // CoreGraphics returns a CFArrayRef. JXA exposes NSArray methods after bridging it.
  return frontWindow(app, front.processIdentifier, $.CGWindowListCopyWindowInfo(17, 0));
}

function frontWindow(app, pid, listRef) {
  const windows = listRef && ObjC.castRefToObject(listRef);
  if (!windows || windows.isNil()) return JSON.stringify({ status: 'unavailable' });
  for (let index = 0; index < windows.count; index++) {
    const window = windows.objectAtIndex(index);
    const value = key => ObjC.unwrap(window.objectForKey(key));
    if (value('kCGWindowOwnerPID') === pid && value('kCGWindowLayer') === 0) {
      return JSON.stringify({ status: 'ok', app: app, title: value('kCGWindowName') || '' });
    }
  }
  return JSON.stringify({ status: 'ok', app: app, title: '' });
}
`;

function createMacActivity(electron, { platform = process.platform, execute = run } = {}) {
  async function read(action) {
    if (platform !== 'darwin') return { status: 'unavailable' };
    try {
      const { stdout } = await execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, action], {
        timeout: action === 'request' ? 120000 : 4000, maxBuffer: 128 * 1024
      });
      const result = JSON.parse(stdout);
      if (result.status === 'denied') return { status: 'denied' };
      if (result.status !== 'ok') return { status: 'unavailable' };
      if (action === 'request') return { status: 'ok' };
      if (typeof result.app !== 'string' || !result.app) return { status: 'unavailable' };
      return { status: 'ok', app: result.app, title: typeof result.title === 'string' ? result.title : '' };
    } catch {
      return { status: 'unavailable' };
    }
  }
  return { sample: () => read('sample'), requestPermission: () => read('request') };
}

module.exports = { createMacActivity };
