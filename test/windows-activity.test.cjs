'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {execFile} = require('node:child_process');
const run = require('node:util').promisify(execFile);
const {createWindowsActivity} = require('../backend/services/focus/api/windows-activity.cjs');

test('Windows sampler runs once without an interactive console and decodes Unicode', async () => {
  const activity = createWindowsActivity({execute:async (exe, args, options) => {
    assert.equal(exe,'powershell.exe');
    assert.deepEqual(args.slice(0,-1),['-NoProfile','-NonInteractive','-EncodedCommand']);
    const script = Buffer.from(args.at(-1),'base64').toString('utf16le');
    assert.match(script,/\} -Once$/);
    assert.equal(options.windowsHide,true);
    return {stdout:'\uFEFF' + JSON.stringify({process:'Demo',titleB64:Buffer.from('章节😀').toString('base64')})};
  }});
  assert.deepEqual(await activity.sample(),{status:'ok',app:'Demo',title:'章节😀'});
  assert.deepEqual(await activity.requestPermission(),{status:'ok'});
});

test('Windows sampler handles desktop absence, process failure and malformed output', async () => {
  for (const output of ['{"process":""}','{"process":{}}','invalid',null]) {
    const activity = createWindowsActivity({execute:async () => {
      if (output === null) throw Error('process timed out');
      return {stdout:output};
    }});
    assert.deepEqual(await activity.sample(),{status:'unavailable'});
    assert.deepEqual(await activity.requestPermission(),{status:'unavailable'});
  }
});

test('real non-interactive Windows PowerShell parses the production script and reports no active window', {
  skip:process.platform !== 'win32'
}, async () => {
  let outputVerified = false, failure;
  const activity = createWindowsActivity({execute:async (exe,args,options) => {
    const original = Buffer.from(args.at(-1),'base64').toString('utf16le');
    // Only replace the foreground handle lookup, preserving the real PowerShell, Add-Type and
    // serialization path. Shared or headless runners never inspect another application's title.
    const lookup = '[TraceAttentionForegroundWindow]::GetForegroundWindow()';
    assert.ok(original.includes(lookup));
    const script = original.replaceAll(lookup,'[IntPtr]::Zero');
    let output;
    try { output = await run(exe,[...args.slice(0,-1),Buffer.from(script,'utf16le').toString('base64')],options); }
    catch (error) { failure = error; throw error; }
    assert.deepEqual(JSON.parse(output.stdout.trim()),{pid:0,process:'',title:'',titleB64:''});
    outputVerified = true;
    return output;
  }});
  assert.deepEqual(await activity.sample(),{status:'unavailable'});
  if (failure) throw failure;
  assert.equal(outputVerified,true,'Expected one parseable record from Windows PowerShell');
});

test('Windows restore uses only a sampled handle, owner and creation time, respecting OS refusal',async()=>{
  let called = 0;
  const activity = createWindowsActivity({execute:async (_, args)=>{
    const cmd = Buffer.from(args.at(-1),'base64').toString('utf16le');
    if (cmd.endsWith('-Once')) return {stdout:JSON.stringify({process:'Reader',pid:9,handle:'10',started:'634400000000000000'})};
    assert.match(cmd,/-ReturnWindow 10 -ReturnProcess 9 -ReturnStarted '634400000000000000' -HostProcess \d+$/);
    called++;
    return {stdout:'unavailable'};
  }});
  const sample=await activity.sample(), target=activity.targetFor(sample);
  assert(target);
  assert.equal(activity.targetFor({...sample}),null);
  assert.deepEqual(await activity.restoreTarget({...target}),{status:'unavailable'});
  assert.deepEqual(await activity.restoreTarget(target),{status:'unavailable'});
  assert.equal(called,1);
});
