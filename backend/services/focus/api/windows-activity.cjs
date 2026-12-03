'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const run = promisify(require('node:child_process').execFile);

function createWindowsActivity({execute = run} = {}) {
  const targets = new WeakMap();
  const issued = new WeakSet();
  async function invoke(options) {
    const script = await fs.promises.readFile(path.join(__dirname, '../utils/focus-sampler.ps1'), 'utf8');
    const command = '& {\n' + script + '\n} ' + options;
    return execute('powershell.exe', ['-NoProfile', '-NonInteractive',
      '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {timeout:30000, windowsHide:true});
  }
  async function sample() {
    try {
      const {stdout} = await invoke('-Once');
      const data = JSON.parse(stdout.trim().replace(/^\uFEFF/, ''));
      if (typeof data.process === 'string' && data.process.trim()) {
        const sample = {status:'ok', app:data.process, title:Buffer.from(data.titleB64 || '', 'base64').toString('utf8')};
        if (Number.isSafeInteger(data.pid) && data.pid > 0 && data.pid !== process.pid &&
            /^[1-9]\d{0,17}$/.test(data.handle) && /^[1-9]\d{0,18}$/.test(data.started)) {
          const identity = Object.freeze({pid:data.pid, handle:String(data.handle), started:String(data.started)});
          targets.set(sample, identity);
          issued.add(identity);
        }
        return sample;
      }
    } catch { /* PowerShell or the interactive desktop may be unavailable. */ }
    return { status: 'unavailable' };
  }

  async function restoreTarget(identity) {
    if (!issued.has(identity)) return {status:'unavailable'};
    try {
      const {stdout} = await invoke(`-ReturnWindow ${identity.handle} -ReturnProcess ${identity.pid} -ReturnStarted '${identity.started}' -HostProcess ${process.pid}`);
      return {status:stdout.trim() === 'ok' ? 'ok' : 'unavailable'};
    } catch { return {status:'unavailable'}; }
  }
  return {sample, targetFor:sample => targets.get(sample) || null, restoreTarget, requestPermission: async () => ({status: (await sample()).status})};
}

module.exports = {...createWindowsActivity(), createWindowsActivity};
