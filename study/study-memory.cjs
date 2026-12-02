const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const RELATIONS = new Set(['related', 'unrelated', 'uncertain']);
const ANALYSIS_STATUSES = new Set(['analyzed', 'reused', 'unavailable', 'unknown']);
const LOCAL_TYPES = new Set(['action', 'gap', 'help']);
const ROUND_ID = /^(?!CON$|PRN$|AUX$|NUL$|COM[0-9]$|LPT[0-9]$)[A-Za-z0-9_-]{1,128}$/i;
const queues = new Map();

function identifier(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new TypeError(`无效的 ${label}`);
  }
  return value;
}

function requiredText(value) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError('需要填写片段文字');
  return value.trim();
}

function screenObservation(value) {
  if (!value || !RELATIONS.has(value.relation) || !Array.isArray(value.facts) || !Array.isArray(value.uncertainties)) {
    throw new TypeError('无效的画面观察');
  }
  return {
    scene: requiredText(value.scene),
    facts: value.facts.map(requiredText),
    relation: value.relation,
    reason: typeof value.reason === 'string' ? value.reason.trim() : '',
    uncertainties: value.uncertainties.map(requiredText)
  };
}

function eventFields(value) {
  const { id, taskId, roundId, observedAt, type } = value;
  const event = {
    id: identifier(id, '事件编号'), taskId: identifier(taskId, '任务编号'), roundId, observedAt, type
  };
  if (!Number.isSafeInteger(observedAt) || observedAt < 0) throw new TypeError('无效的观察时间');

  if (LOCAL_TYPES.has(type)) {
    event.text = requiredText(value.text);
    if (type === 'help' && value.sampleId != null) event.sampleId = identifier(value.sampleId, '采样编号');
    return event;
  }
  if (type !== 'sample' && type !== 'analysis') throw new TypeError('无效的记忆事件类型');
  event.sampleId = identifier(value.sampleId, '采样编号');
  if (type === 'sample') {
    for (const name of ['scopeId', 'moduleId', 'stepId']) {
      if (value[name] != null) event[name] = identifier(value[name], name);
    }
    return event;
  }

  if (!ANALYSIS_STATUSES.has(value.status)) throw new TypeError('无效的观察状态');
  event.status = value.status;
  if (value.status === 'analyzed' || value.status === 'reused') {
    event.observationId = identifier(value.observationId, '观察编号');
  }
  if (value.status === 'analyzed') event.observation = screenObservation(value.observation);
  if (typeof value.reason === 'string' && value.reason.trim()) event.reason = value.reason.trim();
  return event;
}

function serialize(file, operation) {
  const key = process.platform === 'win32' ? file.toLowerCase() : file;
  const result = (queues.get(key) || Promise.resolve()).then(operation);
  const settled = result.catch(() => {});
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  return result;
}

async function replaceFile(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, data, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, file);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

function jsonLines(records) {
  return records.map(record => JSON.stringify(record) + '\n').join('');
}

function observationSegment(event, result, anchors) {
  const status = result?.status || 'unknown';
  if (status === 'analyzed') anchors.set(result.observationId, result.observation);
  const observation = result?.observationId ? anchors.get(result.observationId) : undefined;
  const segment = {
    id: event.id, type: 'observation',
    text: observation ? [observation.scene, ...observation.facts].join('。') :
      status === 'unavailable' ? '未观察到可用画面' : '已取帧，尚未判断',
    relation: observation?.relation || 'uncertain',
    source: observation ? 'vision' : 'capture',
    startAt: event.observedAt, endAt: event.observedAt,
    status: status === 'reused' && !observation ? 'unknown' : status,
    sampleIds: [event.sampleId], sampleCount: 1,
    ...(event.scopeId ? { scopeId: event.scopeId } : {}),
    ...(event.moduleId ? { moduleId: event.moduleId } : {}),
    ...(event.stepId ? { stepId: event.stepId } : {})
  };
  if (observation) {
    segment.observationId = result.observationId;
    segment.observationIds = [result.observationId];
    segment.observation = observation;
  }
  if (result?.reason || observation?.reason) segment.reason = result?.reason || observation.reason;
  return segment;
}

function buildSegments(records) {
  const analyses = new Map();
  const corrections = new Map();
  const evidence = new Set();
  const timeline = [];

  for (const record of records) {
    if (record.type === 'analysis') analyses.set(record.sampleId, record);
    else if (record.type === 'correction') corrections.set(record.segmentId, record);
    else if (record.type === 'evidence') evidence.add(record.segmentId);
    else if (record.type !== 'summary') timeline.push(record);
  }
  timeline.sort((a, b) => (a.boundarySequence ?? a.sequence) - (b.boundarySequence ?? b.sequence));

  const anchors = new Map();
  const segments = [];
  let previous;
  for (const record of timeline) {
    if (record.type === 'deleted') {
      previous = null;
      continue;
    }
    const segment = record.type === 'sample'
      ? observationSegment(record, analyses.get(record.sampleId), anchors)
      : {
          id: record.id, type: record.type, text: record.text, relation: 'uncertain', source: 'app',
          startAt: record.observedAt, endAt: record.observedAt,
          ...(record.sampleId ? { sampleIds: [record.sampleId], sampleCount: 1 } : {})
        };

    // An annotation keeps its original timeline entry when a late analysis becomes mergeable.
    const sameScene = segment.observation && previous?.observation &&
      segment.scopeId === previous.scopeId && segment.moduleId === previous.moduleId && segment.stepId === previous.stepId &&
      segment.observation.scene === previous.observation.scene && segment.relation === previous.relation;
    if (sameScene && !corrections.has(segment.id) && !evidence.has(segment.id)) {
      previous.startAt = Math.min(previous.startAt, segment.startAt);
      previous.endAt = Math.max(previous.endAt, segment.endAt);
      previous.sampleIds.push(...segment.sampleIds);
      previous.sampleCount = previous.sampleIds.length;
      if (!previous.observationIds.includes(segment.observationId)) {
        previous.observationIds.push(segment.observationId);
        const facts = [...new Set([...previous.observation.facts, ...segment.observation.facts])];
        const uncertainties = [...new Set([...previous.observation.uncertainties, ...segment.observation.uncertainties])];
        previous.observation = { ...segment.observation, facts, uncertainties };
        previous.text = [previous.observation.scene, ...facts].join('。');
      }
      if (segment.status === 'analyzed') previous.status = 'analyzed';
    } else {
      segments.push(segment);
      previous = segment;
    }
  }

  for (const segment of segments) {
    const correction = corrections.get(segment.id);
    if (correction) {
      segment.text = correction.text;
      segment.relation = correction.relation;
      segment.source = 'user';
      delete segment.observation;
      delete segment.reason;
    }
  }

  return { segments, evidence };
}

function verifiedSummary(value, segments) {
  if (typeof value?.summary !== 'string' || !value.summary.trim() ||
      !Array.isArray(value.lines) || !value.lines.length) return null;
  const allowedIds = new Set(segments.map(segment => segment.id));
  const lines = [];
  for (const line of value.lines) {
    if (typeof line?.text !== 'string' || !line.text.trim() || !Array.isArray(line.segmentIds) ||
        !line.segmentIds.length || !line.segmentIds.every(id => allowedIds.has(id))) return null;
    lines.push({ text: line.text.trim(), segmentIds: [...new Set(line.segmentIds)] });
  }
  return { summary: value.summary.trim(), lines };
}

function roundVersions(views) {
  return views.map(({ roundId, revision, segments }) => [roundId, revision, segments.map(segment => segment.id)]);
}

function createStudyMemory({ directory }) {
  const root = path.resolve(directory);
  const rounds = path.join(root, 'rounds');

  function taskFile(taskId) {
    const safeId = createHash('sha256').update(identifier(taskId, '任务编号')).digest('hex');
    return path.join(root, 'tasks', safeId + '.json');
  }

  function taskOperation(taskId, operation) {
    const file = taskFile(taskId);
    return serialize(file, () => operation(file));
  }

  function roundFile(roundId) {
    if (typeof roundId !== 'string' || !ROUND_ID.test(roundId)) throw new TypeError('无效的轮次编号');
    return path.join(rounds, `${roundId}.jsonl`);
  }

  function evidenceName(roundId, segmentId) {
    const name = createHash('sha256').update(segmentId).digest('hex') + '.jpg';
    return path.join('evidence', roundId, name);
  }

  async function loadRound(file, roundId) {
    let data;
    try {
      data = await fs.readFile(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      data = Buffer.alloc(0);
    }

    const completeBytes = data.lastIndexOf(0x0a) + 1;
    const records = data.subarray(0, completeBytes).toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    const taskId = records[0]?.taskId ?? null;
    const sequence = records.at(-1)?.sequence ?? 0;
    const revision = records.findLast(record => record.type !== 'summary')?.sequence ?? 0;
    if (records.some(record => record.roundId !== roundId || record.taskId !== taskId)) {
      throw new TypeError('轮次和任务编号不一致');
    }
    return { records, taskId, roundId, completeBytes, partialTail: completeBytes !== data.length, sequence, revision };
  }

  function roundOperation(roundId, operation) {
    const file = roundFile(roundId);
    return serialize(file, async () => operation(file, await loadRound(file, roundId)));
  }

  async function editRound(roundId, operation) {
    const taskId = await roundOperation(roundId, (_file, state) => state.taskId);
    if (!taskId) return null;
    return taskOperation(taskId, summaryFile => roundOperation(roundId, (file, state) =>
      state.taskId === taskId ? operation(file, state, summaryFile) : null));
  }

  function savedRecord(state, fields) {
    return { version: 1, taskId: state.taskId, roundId: state.roundId, sequence: state.sequence + 1, ...fields };
  }

  async function appendRecord(file, state, record) {
    await fs.mkdir(rounds, { recursive: true });
    if (state.partialTail) await fs.truncate(file, state.completeBytes);
    await fs.appendFile(file, jsonLines([record]), { mode: 0o600 });
  }

  async function roundView(state) {
    const { segments, evidence } = buildSegments(state.records);
    for (const segment of segments) {
      if (!evidence.has(segment.id)) continue;
      const name = evidenceName(state.roundId, segment.id);
      try {
        await fs.access(path.join(root, name));
        segment.evidence = name;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    const stored = state.records.findLast(record => record.type === 'summary' && record.revision === state.revision);
    return {
      taskId: state.taskId, roundId: state.roundId, revision: state.revision, segments,
      summary: stored?.content ?? null
    };
  }

  async function append(value) {
    const event = eventFields(value);
    return taskOperation(event.taskId, () => roundOperation(event.roundId, async (file, state) => {
      const { records, taskId } = state;
      if (taskId !== null && taskId !== event.taskId) throw new TypeError('轮次已归属于其他任务');
      if (records.some(record => record.id === event.id ||
          (record.type === 'deleted' && record.eventIds.includes(event.id)))) return false;
      if (event.type === 'sample' && records.some(record => (record.type === 'sample' && record.sampleId === event.sampleId) ||
          (record.type === 'deleted' && record.sampleIds.includes(event.sampleId)))) return false;
      if (event.type === 'analysis' && !records.some(record => record.type === 'sample' && record.sampleId === event.sampleId)) return false;

      await appendRecord(file, state, savedRecord(state, event));
      return true;
    }));
  }

  async function read(roundId) {
    return roundOperation(roundId, (_file, state) => roundView(state));
  }

  async function roundIds() {
    try {
      const files = await fs.readdir(rounds, { withFileTypes: true });
      return files.filter(file => file.isFile() && file.name.endsWith('.jsonl'))
        .map(file => file.name.slice(0, -6)).filter(roundId => ROUND_ID.test(roundId));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }

  async function list(taskId) {
    identifier(taskId, '任务编号');
    const matches = [];
    for (const roundId of await roundIds()) {
      const round = await roundOperation(roundId, async (_file, state) => {
        if (state.taskId !== taskId) return null;
        const startAt = state.records.reduce((first, record) => Math.min(first, record.observedAt), Infinity);
        return { view: await roundView(state), startAt };
      });
      if (round) matches.push(round);
    }
    return matches.sort((a, b) => a.startAt - b.startAt || a.view.roundId.localeCompare(b.view.roundId))
      .map(round => round.view);
  }

  async function saveSummary(roundId, revision, input) {
    return roundOperation(roundId, async (file, state) => {
      if (state.revision !== revision) return false;
      const { segments } = buildSegments(state.records);
      const content = verifiedSummary(input, segments);
      if (!content) return false;
      await appendRecord(file, state, savedRecord(state, {
        id: randomUUID(), type: 'summary', observedAt: Date.now(), revision, content
      }));
      return true;
    });
  }

  async function readTaskSummary(task, expectedViews) {
    return taskOperation(task.id, async file => {
      let stored;
      try {
        stored = JSON.parse(await fs.readFile(file, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
        return null;
      }
      if (stored?.version !== 1 || stored.taskId !== task.id || stored.title !== task.title) return null;
      const current = await list(task.id);
      const versions = JSON.stringify(roundVersions(current));
      if (versions !== JSON.stringify(stored.rounds) ||
          (expectedViews && versions !== JSON.stringify(roundVersions(expectedViews)))) return null;
      return verifiedSummary(stored.content, current.flatMap(round => round.segments));
    });
  }

  async function saveTaskSummary(task, expectedViews, input, isCurrent = () => true) {
    return taskOperation(task.id, async file => {
      if (!isCurrent()) return false;
      const current = await list(task.id);
      const versions = roundVersions(current);
      if (JSON.stringify(versions) !== JSON.stringify(roundVersions(expectedViews))) return false;
      const content = verifiedSummary(input, current.flatMap(round => round.segments));
      if (!content || !isCurrent()) return false;
      await replaceFile(file, JSON.stringify({ version: 1, taskId: task.id, title: task.title, rounds: versions, content }) + '\n');
      if (isCurrent()) return true;
      await fs.rm(file, { force: true });
      return false;
    });
  }

  function invalidateTaskSummary(taskId) {
    return taskOperation(taskId, file => fs.rm(file, { force: true }));
  }

  async function correct(roundId, segmentId, input) {
    identifier(segmentId, '片段编号');
    const text = requiredText(input?.text);
    if (input.relation != null && !RELATIONS.has(input.relation)) throw new TypeError('无效的任务相关性');
    return editRound(roundId, async (file, state, summaryFile) => {
      const segment = buildSegments(state.records).segments.find(item => item.id === segmentId);
      if (!segment) return null;
      const record = savedRecord(state, {
        id: randomUUID(), type: 'correction', observedAt: Date.now(), segmentId, text,
        relation: input.relation ?? segment.relation
      });
      await fs.rm(summaryFile, { force: true });
      await appendRecord(file, state, record);
      return roundView(await loadRound(file, roundId));
    });
  }

  async function remove(roundId, segmentId) {
    identifier(segmentId, '片段编号');
    return editRound(roundId, async (file, state, summaryFile) => {
      const segment = buildSegments(state.records).segments.find(item => item.id === segmentId);
      if (!segment) return null;

      const sampleIds = new Set(segment.type === 'observation' ? segment.sampleIds : []);
      const affected = state.records.filter(record => record.id === segmentId || record.segmentId === segmentId ||
        ((record.type === 'sample' || record.type === 'analysis') && sampleIds.has(record.sampleId)));
      const removed = new Set(affected);
      const marker = savedRecord(state, {
        id: randomUUID(), type: 'deleted', observedAt: segment.startAt, boundarySequence: affected[0].sequence,
        eventIds: affected.map(record => record.id), sampleIds: [...sampleIds]
      });
      const remaining = state.records.filter(record => !removed.has(record) && record.type !== 'summary');
      await fs.rm(summaryFile, { force: true });
      await fs.rm(path.join(root, evidenceName(roundId, segmentId)), { force: true });
      await replaceFile(file, jsonLines([...remaining, marker]));
      return roundView(await loadRound(file, roundId));
    });
  }

  async function saveEvidence(roundId, segmentId, jpegBytes) {
    identifier(segmentId, '片段编号');
    if (!(jpegBytes instanceof Uint8Array) || jpegBytes.length < 4 ||
        jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8 ||
        jpegBytes[jpegBytes.length - 2] !== 0xff || jpegBytes[jpegBytes.length - 1] !== 0xd9) {
      throw new TypeError('需要 JPEG 证据图');
    }
    const bytes = Buffer.from(jpegBytes);
    return editRound(roundId, async (file, state) => {
      const { segments } = buildSegments(state.records);
      if (!segments.some(segment => segment.id === segmentId)) return null;
      // Link the path before replacing the image, so an interrupted save is still removable.
      const record = savedRecord(state, { id: randomUUID(), type: 'evidence', observedAt: Date.now(), segmentId });
      await appendRecord(file, state, record);
      await replaceFile(path.join(root, evidenceName(roundId, segmentId)), bytes);
      return roundView(await loadRound(file, roundId));
    });
  }

  async function removeTask(taskId) {
    return taskOperation(taskId, async summaryFile => {
      await fs.rm(summaryFile, { force: true });
      let removed = 0;
      for (const roundId of await roundIds()) {
        removed += await roundOperation(roundId, async (file, state) => {
          if (state.taskId !== taskId) return 0;
          const evidenceRoot = path.join(root, 'evidence');
          const evidenceDirectory = path.resolve(evidenceRoot, roundId);
          if (path.dirname(evidenceDirectory) !== evidenceRoot) throw new TypeError('无效的轮次证据目录');
          await fs.rm(evidenceDirectory, { recursive: true, force: true });
          await fs.rm(file, { force: true });
          return 1;
        });
      }
      return removed;
    });
  }

  return { append, read, list, saveSummary, readTaskSummary, saveTaskSummary, invalidateTaskSummary,
    correct, remove, saveEvidence, removeTask };
}

module.exports = { createStudyMemory };
