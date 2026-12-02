'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const vm = require('node:vm');
const { createScreenFeature } = require('../study/screen-ipc.cjs');
const { createStudyMemory } = require('../study/study-memory.cjs');

const taskId = 'test-task';
const rounds = [
  { id: 'first-round', taskId, startedAt: '2026-11-19T01:00:00.000Z', status: 'ended' },
  { id: 'second-round', taskId, startedAt: '2026-11-19T02:00:00.000Z', status: 'ended' }
];
const open = { tasks: [{ id: taskId, title: '课程过程', status: 'ready' }], rounds: [...rounds].reverse(), prefs: {}, activeTaskId: taskId, focus: {} };
const completed = { ...open, tasks: [{ ...open.tasks[0], status: 'completed' }] };
const review = { summary: '回顾两轮', lines: [{ text: '两轮都留下可核对的文字', segmentIds: ['first', 'second'] }] };

function completion(output = review) {
  return Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(output) } }] });
}

async function setup(t, { fetchImpl, testMode = false, directory, initial = open } = {}) {
  const dataDir = directory ?? await fs.mkdtemp(path.join(os.tmpdir(), 'studypet-summary-ipc-'));
  if (!directory) t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const memory = createStudyMemory({ directory: path.join(dataDir, 'study-memory') });
  let state = initial;
  let dispatch;
  const webContents = Object.assign(new EventEmitter(), { isDestroyed: () => false, mainFrame: {}, send() {} });
  const panel = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents });
  const feature = createScreenFeature({
    electron: {
      ipcMain: { handle(_channel, fn) { dispatch = fn; } },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: value => Buffer.from(value),
        decryptString: bytes => bytes.toString('utf8')
      },
      session: { defaultSession: { setDisplayMediaRequestHandler() {} } },
      powerMonitor: new EventEmitter(), app: new EventEmitter()
    },
    windows: { getWindows: () => ({ panel }) },
    engine: { snapshot: () => state },
    testMode, dataDir, fetchImpl
  });
  await feature.init();
  const call = (method, payload = { taskId }) => dispatch({ sender: webContents, senderFrame: webContents.mainFrame }, method, payload);
  return {
    memory, call, dataDir, feature,
    enable: () => call('settings', { apiKey: 'test-key', remember: true }),
    transition: (action, next) => {
      const before = state;
      state = next;
      return feature.afterDispatch(before, action, { taskId }, { ok: true, state });
    },
    evidence: (id, roundId, observedAt, type = 'help') => memory.append({ id, taskId, roundId, observedAt, type, text: id })
  };
}

async function whenStatus(profile, status) {
  let result;
  for (let attempt = 0; attempt < 100; attempt++) {
    result = await profile.call('taskReview');
    if (result.data?.taskSummaryStatus === status) return result.data;
    await delay(10);
  }
  assert.equal(result?.data?.taskSummaryStatus, status, JSON.stringify(result));
}

test('完成时自动发送按轮次排序的文字，任务回顾在重新打开后恢复', async t => {
  const requests = [];
  const profile = await setup(t, { fetchImpl: async (_url, request) => {
    requests.push(JSON.parse(request.body).messages);
    return completion();
  } });
  assert.equal((await profile.enable()).ok, true);
  // Capturing can begin late in an older round. The model should still see the engine's learning order.
  await profile.evidence('first', rounds[0].id, 5000);
  await profile.evidence('second', rounds[1].id, 3000);
  await profile.transition('task.complete', completed);
  const saved = await whenStatus(profile, 'ready');
  assert.equal(requests.length, 1);
  assert.match(requests[0][0].content, /跨轮次/);
  assert.deepEqual(JSON.parse(requests[0][1].content).segments.slice(0, 2).map(({ id, round }) => [id, round]),
    [['first', 1], ['second', 2]]);
  assert.doesNotMatch(JSON.stringify(requests[0]), /image_url|data:image|\.jpg/u);
  assert.deepEqual(saved.rounds.map(round => round.roundId), rounds.map(round => round.id));
  assert.deepEqual(saved.taskSummary, review);

  const reopened = await setup(t, { directory: profile.dataDir, initial: completed, fetchImpl: () => assert.fail('restoring should not fetch') });
  assert.deepEqual((await reopened.call('taskReview')).data.taskSummary, review);
  assert.deepEqual(await reopened.call('taskSummary'), { ok: true, data: review });
});

test('没有实际片段、缺少密钥或测试模式时，完成任务不调用服务', async t => {
  for (const reason of ['gap', 'lifecycle', 'key', 'test']) {
    let calls = 0;
    const profile = await setup(t, { fetchImpl: async () => { calls++; return completion(); }, testMode: reason === 'test' });
    if (reason !== 'key') await profile.enable();
    const noEvidence = reason === 'gap' || reason === 'lifecycle';
    if (reason === 'lifecycle') {
      await profile.evidence('已授权记录选定窗口的学习过程。', rounds[1].id, 2000, 'action');
      await profile.evidence('本轮学习已暂停或结束，屏幕记录已停止。', rounds[1].id, 3000, 'action');
    } else {
      await profile.evidence('second', rounds[1].id, 3000, reason === 'gap' ? 'gap' : 'help');
    }
    await profile.transition('task.complete', completed);
    await whenStatus(profile, noEvidence ? 'empty' : 'unavailable');
    assert.equal((await profile.call('taskSummary')).ok, false);
    assert.equal(calls, 0);
  }
});

test('任务回顾请求失败时可手动重试', async t => {
  let calls = 0;
  const profile = await setup(t, { fetchImpl: async () => {
    calls++;
    return calls === 1 ? new Response('private body', { status: 429 }) : completion();
  } });
  await profile.enable();
  await profile.evidence('first', rounds[0].id, 1000);
  await profile.evidence('second', rounds[1].id, 2000);
  await profile.transition('task.complete', completed);
  const failed = await whenStatus(profile, 'failed');
  assert.match(failed.taskSummaryError, /稍后重试/);
  assert.doesNotMatch(failed.taskSummaryError, /private/);
  assert.deepEqual(await profile.call('taskSummary'), { ok: true, data: review });
  assert.equal(calls, 2);
});

test('关闭面板保留任务回顾，撤回完成阻止迟到结果覆盖下一次回顾', async t => {
  const pending = [];
  const profile = await setup(t, { fetchImpl: async (_url, request) => new Promise(resolve => pending.push({ resolve, signal: request.signal })) });
  await profile.enable();
  await profile.evidence('first', rounds[0].id, 1000);
  await profile.evidence('second', rounds[1].id, 2000);
  await profile.transition('task.complete', completed);
  await whenStatus(profile, 'running');
  profile.feature.cancelSummaries({ preserveTask: true });
  assert.equal(pending[0].signal.aborted, false);
  await profile.transition('task.reopen', open);
  assert.equal(pending[0].signal.aborted, true);
  await profile.transition('task.complete', completed);
  await whenStatus(profile, 'running');
  assert.equal(pending.length, 2);
  pending[0].resolve(completion({ ...review, summary: '过期结果' }));
  pending[1].resolve(completion());
  assert.deepEqual((await whenStatus(profile, 'ready')).taskSummary, review);
});

test('反馈面板可以显示恢复的任务回顾并跳转到引用片段，文件管理密钥时没有输入框', async () => {
  let focused;
  const handlers = new Map();
  const document = {
    createElement: () => ({ setAttribute() {} }),
    body: { append() {} },
    addEventListener: (name, handler) => handlers.set(name, handler),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: id => ({ scrollIntoView() {}, focus: () => { focused = id; } })
  };
  const window = { addEventListener() {} };
  const source = await fs.readFile(path.resolve(__dirname, '../renderer/study/screen-capture.js'), 'utf8');
  const data = {
    rounds: rounds.map(({ id, ...round }, i) => ({
      ...round, roundId: id, segments: [{ id: i ? 'second' : 'first', text: i ? '第二轮详细过程' : '第一轮详细过程' }]
    })),
    taskSummary: review, taskSummaryStatus: 'ready', taskSummaryError: ''
  };
  vm.runInNewContext(source, { window, document, queueMicrotask });
  const screen = window.StudyPetScreen.create({
    onScreen() {},
    async screen(action) {
      if (action === 'status') return { ok: true, data: { supported: true, settings: { fileManaged: true, hasKey: true } } };
      assert.equal(action, 'taskReview');
      return { ok: true, data };
    }
  });
  await screen.init();
  assert.match(screen.settingsView(), /study-api\.local\.json/);
  assert.doesNotMatch(screen.settingsView(), /id="screen-key"/);
  const task = completed.tasks[0];
  screen.memoryView(task);
  await screen.loadMemory(taskId);
  const markup = screen.memoryView(task);
  assert.match(markup, /回顾两轮/);
  assert.match(markup, /查看第 1 轮片段/);
  assert.match(markup, /第二轮详细过程/);
  const link = { dataset: { screen: 'jump', id: 'first', round: rounds[0].id }, closest: () => ({ dataset: { task: taskId } }) };
  handlers.get('click')({ target: { closest: () => link }, preventDefault() {} });
  assert.equal(focused, 'screen-segment-first');
  assert.match(screen.memoryView(task), /第一轮详细过程/);
});
