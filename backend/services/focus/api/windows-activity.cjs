'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const run = promisify(require('node:child_process').execFile);

function createWindowsActivity({execute = run} = {}) {
  async function sample() {
    try {
      // Read through Electron's asar-aware fs. PowerShell cannot open paths inside asar.
      const script = await fs.promises.readFile(path.join(__dirname, '../utils/focus-sampler.ps1'), 'utf8');
      const command = '& {\n' + script + '\n} -Once';
      const { stdout } = await execute('powershell.exe', ['-NoProfile', '-NonInteractive',
        '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { timeout: 30000, windowsHide: true });
      const data = JSON.parse(stdout.trim().replace(/^\uFEFF/, ''));
      if (typeof data.process === 'string' && data.process.trim()) return { status: 'ok', app: data.process, title: Buffer.from(data.titleB64 || '', 'base64').toString('utf8') };
    } catch { /* PowerShell or the interactive desktop may be unavailable. */ }
    return { status: 'unavailable' };
  }

  return {sample, requestPermission: async () => ({status: (await sample()).status})};
}

module.exports = {...createWindowsActivity(), createWindowsActivity};
