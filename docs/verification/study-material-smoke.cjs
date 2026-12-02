// Run with the project's Electron executable. All app data lives in a fresh temp directory.
const {app} = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const {setTimeout:delay} = require('node:timers/promises');
const temp = fs.mkdtempSync(path.join(os.tmpdir(),'study-material-smoke-'));
app.setAppPath(path.resolve(__dirname,'../..'));
app.setPath('userData',temp);
app.setPath('sessionData',temp);
process.argv.push('--study-test','--study-data-dir='+temp);
const {startStudyApp} = require('../../backend/services/system/api/host.cjs');

async function smoke() {
  const {windows,engine} = await startStudyApp();
  const contents = windows.getWindows().panel.webContents;
  const run = source => contents.executeJavaScript(source,true);
  async function waitFor(source) {
    const deadline = Date.now()+15000;
    while (Date.now()<deadline) {
      if (await run(source)) return;
      await delay(60);
    }
    throw Error('Control did not become ready: '+source);
  }
  await waitFor("!!document.querySelector('#main h1')");
  await run("document.getElementById('open-library').click()");
  const fixture = path.join(temp,'验收章节.md');
  fs.writeFileSync(fixture,'# 第一章\n观察叶脉\n## 第二章\n比较叶形');
  const devtools = contents.debugger;
  devtools.attach('1.3');
  try {
    const {root} = await devtools.sendCommand('DOM.getDocument');
    const {nodeId} = await devtools.sendCommand('DOM.querySelector',{nodeId:root.nodeId,selector:'#library-file'});
    await devtools.sendCommand('DOM.setFileInputFiles',{nodeId,files:[fixture]});
  } finally { devtools.detach(); }
  await waitFor("document.querySelector('#library-reader h2')?.textContent==='第二章'");
  await run("document.getElementById('close-library').click();document.getElementById('open-library').click()");
  await waitFor("document.querySelector('#library-reader h1')?.textContent==='第一章'");
  await run("document.getElementById('library-plan').click()");
  await waitFor("document.querySelector('#plan-step')?.value.includes('第一章')");
  await run("document.querySelector('[data-action=confirm-plan]').click()");
  await waitFor("!!document.querySelector('[data-action=manual-ready]')");
  const snap = engine.snapshot();
  const task = snap.tasks.find(item => item.id===snap.activeTaskId);
  assert.match(task.title,/验收章节/);
  assert.match(task.steps[0].text,/第一章/);
  assert.match(snap.intentDrafts.find(item=>item.taskId===task.id).suggestions[0],/第二章/);
  console.log('PASS local file import, persisted reader, chapter plan and task confirmation');
}

const timeout = setTimeout(()=>{console.error('Electron smoke timed out');app.exit(1);},45000);
smoke().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);}).finally(()=>clearTimeout(timeout));
