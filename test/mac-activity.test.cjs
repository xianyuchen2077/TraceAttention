'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMacActivity } = require('../backend/services/focus/api/mac-activity.cjs');

test('sampling and explicit authorization use distinct actions and reflect current permission', async () => {
  let allowed = false;
  const activity = createMacActivity({}, { platform: 'darwin', execute: async (_, args) => {
    const action = args.at(-1);
    if (action === 'request') allowed = true;
    return { stdout: JSON.stringify(allowed ? { status: 'ok', app: 'Preview', title: 'Notes' } : { status: 'denied' }) };
  } });
  assert.deepEqual(await activity.sample(), { status: 'denied' });
  assert.deepEqual(await activity.requestPermission(), { status: 'ok' });
  assert.deepEqual(await activity.sample(), { status: 'ok', app: 'Preview', title: 'Notes' });
  allowed = false;
  assert.deepEqual(await activity.sample(), { status: 'denied' });
});

test('denied request, unsupported platform, helper failure and invalid output', async () => {
  for (const [platform, execute, expected] of [
    ['darwin', async () => ({ stdout: '{"status":"denied"}' }), 'denied'],
    ['linux', () => assert.fail('unexpected helper invocation'), 'unavailable'],
    ['darwin', async () => { throw Error(); }, 'unavailable'],
    ['darwin', async () => ({ stdout: 'invalid' }), 'unavailable']
  ]) {
    const activity = createMacActivity({}, { platform, execute });
    assert.deepEqual(await activity.requestPermission(), { status: expected });
    assert.deepEqual(await activity.sample(), { status: expected });
  }
});

test('real JXA bridges Core Foundation lists and reads optional window names', {skip: process.platform !== 'darwin'}, async () => {
  const execFile = require('node:util').promisify(require('node:child_process').execFile);
  let helper;
  const activity = createMacActivity({}, { execute: async (_, args) => {
    helper = args[3];
    return {stdout: '{"status":"unavailable"}'};
  } });
  await activity.sample();
  // Override only the JXA entry point. All window metadata is created in memory.
  const fixture = `
    function run() {
      function observe(rows) {
        return JSON.parse(frontWindow('Fixture', 41, ObjC.castObjectToRef($(rows))));
      }
      const window = {kCGWindowOwnerPID:41, kCGWindowLayer:0};
      const nil = $.NSDictionary.dictionary.objectForKey('absent');
      return JSON.stringify([
        JSON.parse(frontWindow('Fixture', 41, ObjC.castObjectToRef(nil))),
        observe([]), observe([window]),
        observe([{kCGWindowOwnerPID:9, kCGWindowLayer:0, kCGWindowName:'Other'},
                 Object.assign({}, window, {kCGWindowName:'Fixed title'})])
      ]);
    }
  `;
  const {stdout} = await execFile('/usr/bin/osascript', ['-l','JavaScript','-e',helper + fixture]);
  const withoutTitle = {status:'ok', app:'Fixture', title:''};
  assert.deepEqual(JSON.parse(stdout), [
    {status:'unavailable'}, withoutTitle, withoutTitle, {...withoutTitle, title:'Fixed title'}
  ]);
});
