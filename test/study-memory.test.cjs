const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');

const { createStudyMemory } = require('../study/study-memory.cjs');

async function setup(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'studypet-memory-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return { directory, memory: createStudyMemory({ directory }) };
}

const profile = { taskId: 'task-1', roundId: 'round-1' };
const observation = (scene, relation = 'related') => ({
  scene, facts: [`显示 ${scene} 的正文`], relation, reason: '与当前小步比较', uncertainties: []
});

function event(id, observedAt, type, values, scope = profile) {
  return { ...scope, id, observedAt, type, ...values };
}

async function frame(memory, sampleId, observedAt, status, observationId, details) {
  await memory.append(event(`sample:${sampleId}`, observedAt, 'sample', { sampleId }));
  return memory.append(event(`analysis:${sampleId}`, observedAt + 15, 'analysis', {
    sampleId, status, observationId, observation: details
  }));
}

function citations(segmentId, text = '完成了课程小步') {
  return { summary: text, lines: [{ text, segmentIds: [segmentId] }] };
}

test('任务回顾重启后可读，并校验标题、轮次版本和引用', async t => {
  const { directory, memory } = await setup(t);
  const task = { id: profile.taskId, title: '研究 HTA' };
  await memory.append(event('first', 1000, 'action', { text: '完成第一轮' }));
  await memory.append(event('second', 2000, 'help', { text: '保存了第二轮的解答' }, { ...profile, roundId: 'round-2' }));
  const views = await memory.list(task.id);
  assert.equal(await memory.saveTaskSummary(task, views, citations('missing')), false);
  const summary = { summary: '两轮过程', lines: [...citations('first').lines, ...citations('second').lines] };
  assert.equal(await memory.saveTaskSummary(task, views, summary), true);
  const reopened = createStudyMemory({ directory });
  assert.deepEqual(await reopened.readTaskSummary(task), summary);
  assert.equal(await reopened.readTaskSummary({ ...task, title: '标题变化' }), null);
  await reopened.correct(profile.roundId, 'first', { text: '更正第一轮的观察' });
  assert.equal(await reopened.readTaskSummary(task), null);
  assert.equal(await reopened.saveTaskSummary(task, views, summary), false);
});

test('删除片段和任务会移除派生任务回顾文件', async t => {
  const { directory, memory } = await setup(t);
  const task = { id: '../../local-task', title: '回顾删改' };
  const scope = { taskId: task.id, roundId: 'lesson' };
  const summaryFile = path.join(directory, 'tasks', createHash('sha256').update(task.id).digest('hex') + '.json');
  await memory.append(event('secret', 1000, 'help', { text: '敏感的片段' }, scope));
  await memory.append(event('keep', 2000, 'help', { text: '仍然保留的片段' }, scope));
  const before = await memory.list(task.id);
  assert.equal(await memory.saveTaskSummary(task, before, citations('secret', '敏感的汇总')), true);
  assert.match(await fs.readFile(summaryFile, 'utf8'), /敏感的汇总/);

  await memory.remove(scope.roundId, 'secret');
  await assert.rejects(fs.access(summaryFile), { code: 'ENOENT' });
  assert.equal(await memory.saveTaskSummary(task, before, citations('secret')), false);
  const after = await memory.list(task.id);
  assert.equal(await memory.saveTaskSummary(task, after, citations('keep')), true);
  assert.equal(await memory.removeTask(task.id), 1);
  await assert.rejects(fs.access(summaryFile), { code: 'ENOENT' });
  assert.equal(await memory.saveTaskSummary(task, after, citations('keep')), false);
});

test('相邻复用合并，切换后的 A 保持第三段，首尾时间用实际取帧时刻', async t => {
  const { memory } = await setup(t);
  await frame(memory, 'a1', 1000, 'analyzed', 'a', observation('课程 A'));
  await frame(memory, 'a2', 31000, 'reused', 'a');
  await frame(memory, 'b1', 61000, 'analyzed', 'b', observation('浏览 B', 'unrelated'));
  await frame(memory, 'a3', 91000, 'analyzed', 'a-back', observation('课程 A'));

  const { segments } = await memory.read(profile.roundId);
  assert.deepEqual(segments.map(({ observationId, sampleIds, sampleCount, startAt, endAt, relation }) =>
    [observationId, sampleIds, sampleCount, startAt, endAt, relation]), [
    ['a', ['a1', 'a2'], 2, 1000, 31000, 'related'],
    ['b', ['b1'], 1, 61000, 61000, 'unrelated'],
    ['a-back', ['a3'], 1, 91000, 91000, 'related']
  ]);
  assert.deepEqual(segments.map(segment => segment.id), ['sample:a1', 'sample:b1', 'sample:a3']);
});

test('暂停和覆盖空档打断复用，无结果的帧与空档分别显示', async t => {
  const { memory } = await setup(t);
  await frame(memory, 'a1', 1000, 'analyzed', 'a', observation('课程 A'));
  await memory.append(event('paused', 2000, 'gap', { text: '暂停，停止观察' }));
  await frame(memory, 'a2', 61000, 'reused', 'a');
  await memory.append(event('missing', 91000, 'sample', { sampleId: 'missing' }));
  await frame(memory, 'locked', 121000, 'unavailable', undefined);
  await frame(memory, 'unknown', 151000, 'unknown', undefined);

  const { segments } = await memory.read(profile.roundId);
  assert.deepEqual(segments.map(({ id, type, status }) => [id, type, status]), [
    ['sample:a1', 'observation', 'analyzed'],
    ['paused', 'gap', undefined],
    ['sample:a2', 'observation', 'reused'],
    ['missing', 'observation', 'unknown'],
    ['sample:locked', 'observation', 'unavailable'],
    ['sample:unknown', 'observation', 'unknown']
  ]);
  assert.equal(segments[0].endAt, 1000);
  assert.equal(segments[2].startAt, 61000);
  assert.equal(segments[3].relation, 'uncertain');
  assert.match(segments[3].text, /判断/);
});

test('并发追加同一个事件幂等，按事件顺序保存且忽略额外画面与窗口字段', async t => {
  const { directory, memory } = await setup(t);
  const item = event('first', 1000, 'sample', { sampleId: 'frame-1' });
  const bytes = Buffer.from('raw screenshot bytes');
  Object.assign(item, { bytes, screenshot: bytes.toString('base64'), title: '本地私有窗口标题' });
  const [first, duplicate, next] = await Promise.all([
    memory.append(item),
    memory.append(item),
    memory.append(event('next', 2000, 'action', { text: '更换小步' }))
  ]);
  assert.deepEqual([first, duplicate, next], [true, false, true]);

  const file = await fs.readFile(path.join(directory, 'rounds', `${profile.roundId}.jsonl`), 'utf8');
  assert.ok(!file.includes(bytes.toString('base64')));
  assert.ok(!file.includes('raw screenshot bytes'));
  assert.ok(!file.includes('本地私有窗口标题'));
  assert.deepEqual(await fs.readdir(directory), ['rounds']);
  const records = file.trimEnd().split('\n').map(JSON.parse);
  assert.deepEqual(records.map(({ id, sequence, version }) => [id, sequence, version]), [
    ['first', 1, 1], ['next', 2, 1]
  ]);
});

test('重新打开时保留截断前的事件，追加前修复截断尾行', async t => {
  const { directory, memory } = await setup(t);
  const first = event('first', 1000, 'sample', { sampleId: 'frame-1' });
  await memory.append(first);
  const file = path.join(directory, 'rounds', `${profile.roundId}.jsonl`);
  await fs.appendFile(file, '{"id":"half');

  const reopened = createStudyMemory({ directory });
  assert.deepEqual((await reopened.read(profile.roundId)).segments.map(segment => segment.status), ['unknown']);
  assert.equal(await reopened.append(first), false);
  assert.equal(await reopened.append(event('next', 2000, 'action', { text: '继续学习' })), true);
  const records = (await fs.readFile(file, 'utf8')).trimEnd().split('\n').map(JSON.parse);
  assert.deepEqual(records.map(record => record.id), ['first', 'next']);
});

test('按任务列出历史轮次，轮次时间从首条事件开始计算', async t => {
  const { directory, memory } = await setup(t);
  await memory.append(event('second', 5000, 'action', { text: '完成第二轮' }, { ...profile, roundId: 'round-0' }));
  await memory.append(event('first', 1000, 'action', { text: '完成第一轮' }));
  await memory.append(event('elsewhere', 2000, 'action', { text: '其他任务' }, { taskId: 'task-2', roundId: 'round-2' }));

  const reopened = createStudyMemory({ directory });
  assert.deepEqual((await reopened.list(profile.taskId)).map(round => round.roundId), ['round-1', 'round-0']);
  assert.deepEqual((await reopened.list('task-2')).map(round => round.roundId), ['round-2']);
  assert.deepEqual(await reopened.read('new-round'), {
    taskId: null, roundId: 'new-round', revision: 0, segments: [], summary: null
  });
  await assert.rejects(reopened.append(event('different-task', 6000, 'action', { text: '冲突' }, { ...profile, taskId: 'task-2' })));
  await assert.rejects(reopened.read('../outside'), TypeError);
  await assert.rejects(reopened.read('NUL'), TypeError);
});

test('摘要校验所有引用，用户更正后旧版本摘要无法覆盖', async t => {
  const { memory } = await setup(t);
  await frame(memory, 'a1', 1000, 'analyzed', 'a', observation('课程 A'));
  const original = await memory.read(profile.roundId);
  const [segment] = original.segments;
  assert.equal(await memory.saveSummary(profile.roundId, original.revision, citations('bogus')), false);
  assert.equal(await memory.saveSummary(profile.roundId, original.revision, { summary: '正文', lines: [] }), false);
  const summary = citations(segment.id);
  assert.equal(await memory.saveSummary(profile.roundId, original.revision, summary), true);
  assert.deepEqual((await memory.read(profile.roundId)).summary, summary);

  const corrected = await memory.correct(profile.roundId, segment.id, { text: '用户确认是在复习 HTA', relation: 'related' });
  assert.equal(corrected.segments[0].id, segment.id);
  assert.equal(corrected.segments[0].text, '用户确认是在复习 HTA');
  assert.equal(corrected.segments[0].source, 'user');
  assert.equal(corrected.segments[0].observation, undefined);
  assert.ok(corrected.revision > original.revision);
  assert.equal(corrected.summary, null);
  assert.equal(await memory.saveSummary(profile.roundId, original.revision, summary), false);
});

test('删除片段清理原始、修正、派生回顾和证据，保留其他片段及版本', async t => {
  const { directory, memory } = await setup(t);
  await frame(memory, 'a1', 1000, 'analyzed', 'a', observation('课程 A'));
  await frame(memory, 'b1', 31000, 'analyzed', 'b', observation('敏感内容 B'));
  await frame(memory, 'a2', 61000, 'analyzed', 'a', observation('课程 A'));
  const { segments: [left, toRemove, right] } = await memory.read(profile.roundId);
  await memory.correct(profile.roundId, toRemove.id, { text: '敏感更正', relation: 'unrelated' });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0x00, 0x05, 0x61, 0x62, 0x63, 0xff, 0xd9]);
  const withEvidence = await memory.saveEvidence(profile.roundId, toRemove.id, jpeg);
  const evidenceFile = path.join(directory, withEvidence.segments[1].evidence);
  assert.deepEqual(await fs.readFile(evidenceFile), jpeg);
  assert.equal(await memory.saveSummary(profile.roundId, withEvidence.revision, citations(toRemove.id, '敏感摘要')), true);

  const removed = await memory.remove(profile.roundId, toRemove.id);
  assert.deepEqual(removed.segments.map(segment => segment.id), [left.id, right.id]);
  assert.ok(removed.revision > withEvidence.revision);
  assert.equal(removed.summary, null);
  assert.equal(await memory.saveSummary(profile.roundId, withEvidence.revision, citations(toRemove.id)), false);
  assert.equal(await memory.append(event('sample:b1', 31000, 'sample', { sampleId: 'b1' })), false);
  assert.equal(await memory.append(event('late:b1', 83000, 'analysis', {
    sampleId: 'b1', status: 'analyzed', observationId: 'b', observation: observation('迟到的敏感内容')
  })), false);
  await assert.rejects(fs.readFile(evidenceFile), { code: 'ENOENT' });
  const contents = await fs.readFile(path.join(directory, 'rounds', `${profile.roundId}.jsonl`), 'utf8');
  assert.doesNotMatch(contents, /敏感|迟到/);
  assert.deepEqual(await createStudyMemory({ directory }).read(profile.roundId), removed);
});

test('删除原始分析会去除后续复用的派生正文', async t => {
  const { directory, memory } = await setup(t);
  await frame(memory, 'a1', 1000, 'analyzed', 'a', observation('会被撤销的正文'));
  await memory.append(event('gap', 2000, 'gap', { text: '等待采集' }));
  await frame(memory, 'a2', 61000, 'reused', 'a', observation('会被撤销的正文'));
  const before = await memory.read(profile.roundId);
  await memory.correct(profile.roundId, before.segments[2].id, { text: '用户标记的后续片段', relation: 'related' });
  const after = await memory.remove(profile.roundId, before.segments[0].id);
  assert.equal(after.segments[1].text, '用户标记的后续片段');
  const contents = await fs.readFile(path.join(directory, 'rounds', `${profile.roundId}.jsonl`), 'utf8');
  assert.doesNotMatch(contents, /会被撤销的正文/);
});

test('删除任务清理其轮次和证据，其他任务的文字和证据仍可读取', async t => {
  const { directory, memory } = await setup(t);
  const other = { taskId: 'task-2', roundId: 'round-2' };
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  await memory.append(event('help-1', 1000, 'help', { text: '已保存的回答', sampleId: 'asked-frame' }));
  await memory.append(event('a2', 2000, 'action', { text: '第一项任务另一轮' }, { ...profile, roundId: 'round-3' }));
  await memory.append(event('b1', 3000, 'help', { text: '其他任务的回答' }, other));
  const withEvidence = await memory.saveEvidence(profile.roundId, 'help-1', jpeg);
  const evidence = withEvidence.segments[0].evidence;
  assert.deepEqual(withEvidence.segments[0].sampleIds, ['asked-frame']);
  const otherEvidence = (await memory.saveEvidence(other.roundId, 'b1', jpeg)).segments[0].evidence;

  assert.equal(await memory.removeTask(profile.taskId), 2);
  assert.deepEqual(await memory.list(profile.taskId), []);
  await assert.rejects(fs.readFile(path.join(directory, evidence)), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(path.join(directory, otherEvidence)), jpeg);
  assert.equal((await memory.read(other.roundId)).segments[0].text, '其他任务的回答');
  assert.equal(await memory.removeTask(profile.taskId), 0);
});

test('用户已经更正的待分析片段在迟到结果返回后仍然可寻址', async t => {
  const { memory } = await setup(t);
  await frame(memory, 'a1', 1000, 'analyzed', 'a', observation('课程 A'));
  await memory.append(event('sample:a2', 31000, 'sample', { sampleId: 'a2' }));
  await memory.correct(profile.roundId, 'sample:a2', { text: '这时开始做习题', relation: 'related' });
  await memory.append(event('analysis:a2', 59000, 'analysis', { sampleId: 'a2', status: 'reused', observationId: 'a' }));
  const { segments } = await memory.read(profile.roundId);
  assert.deepEqual(segments.map(segment => segment.id), ['sample:a1', 'sample:a2']);
  assert.equal(segments[1].text, '这时开始做习题');
  assert.equal(segments[1].startAt, 31000);
});

test('同一目录的两个实例并行写入仍使用一个轮次序号序列', async t => {
  const { memory, directory } = await setup(t);
  const other = createStudyMemory({ directory });
  assert.deepEqual(await Promise.all([
    memory.append(event('a1', 1000, 'action', { text: '第一件事' })),
    other.append(event('a2', 2000, 'action', { text: '第二件事' })),
    other.append(event('a1', 1000, 'action', { text: '第一件事' }))
  ]), [true, true, false]);
  assert.equal((await other.read(profile.roundId)).revision, 2);
});

test('同一窗口同一步的相邻重新分析合并，各次观察仍保留来源', async t => {
  const {memory}=await setup(t);
  await frame(memory,'first-analysis',1000,'analyzed','first-observation',observation('课程页'));
  await frame(memory,'refreshed-analysis',31000,'analyzed','refreshed-observation',{
    ...observation('课程页'),facts:['显示另一段定义']
  });
  const {segments}=await memory.read(profile.roundId);
  assert.equal(segments.length,1);
  assert.deepEqual(segments[0].observationIds,['first-observation','refreshed-observation']);
  assert.match(segments[0].text,/另一段定义/);
});
