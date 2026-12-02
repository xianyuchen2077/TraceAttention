'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { hashGrayscale, shouldAnalyze, createVisionService } = require('../study/screen-analysis.cjs');

const image = 'data:image/jpeg;base64,/9j/2Q==';
const goal = '理解层次任务分析';
const step = '找出一个 HTA 示例';
const observation = {
  scene: '课程视频页',
  facts: ['标题为《层次任务分析》'],
  relation: 'related',
  reason: '标题对应本轮学习目标',
  uncertainties: ['当前未显示例子的全部步骤']
};
const segments = [{ id: 's1', text: '看到课程视频页' }, { id: 's2', text: '视频出现 HTA 示例' }];
const cited = {
  summary: '查看了 HTA 的课程示例。',
  lines: [{ text: '看到了 HTA 视频和示例。', segmentIds: ['s1', 's2'] }]
};

function completion(output, options = {}) {
  return new Response(JSON.stringify({
    choices: [{
      finish_reason: options.finish ?? 'stop',
      message: { content: options.content ?? JSON.stringify(output), refusal: options.refusal }
    }]
  }));
}

function vision(fetchImpl, options) {
  return createVisionService({ credentials: () => 'sk-test-only', fetchImpl, ...options });
}

function sample(time, hash = '0000000000000000', changes = {}) {
  return { hash, capturedAt: time, contextKey: 'round-step-window', pageKey: 'course-page', ...changes };
}

test('hashes horizontal grayscale differences into a 64-bit hexadecimal string', () => {
  assert.equal(hashGrayscale(new Uint8Array(72)), '0000000000000000');
  const descending = Array.from({ length: 72 }, (_, index) => 8 - (index % 9));
  assert.equal(hashGrayscale(descending), 'ffffffffffffffff');
  const edgePixels = new Uint8Array(72);
  edgePixels[0] = 255;
  edgePixels[70] = 255;
  assert.equal(hashGrayscale(edgePixels), '8000000000000001');
  assert.throws(() => hashGrayscale(new Uint8Array(71)), TypeError);
  descending[71] = NaN;
  assert.throws(() => hashGrayscale(descending), TypeError);
});

test('three identical samples select only the first for analysis', () => {
  const first = sample(0);
  const second = sample(30_000);
  const third = sample(60_000);
  assert.equal(shouldAnalyze({ sample: first, nowMs: 0 }), true);
  assert.equal(shouldAnalyze({ sample: second, previous: first, anchor: first, nowMs: 30_000 }), false);
  assert.equal(shouldAnalyze({ sample: third, previous: second, anchor: first, nowMs: 60_000 }), false);
});

test('checks both adjacent and cumulative changes and keeps a six-bit tolerance', () => {
  const first = sample(0);
  const second = sample(30_000, '000000000000003f');
  assert.equal(shouldAnalyze({ sample: second, previous: first, anchor: first, nowMs: 30_000 }), false);
  assert.equal(shouldAnalyze({ sample: sample(60_000, '000000000000007f'), previous: second, anchor: first, nowMs: 60_000 }), true);
  assert.equal(shouldAnalyze({ sample: sample(60_000, '0000000000000040'), previous: second, anchor: first, nowMs: 60_000 }), true);
});

test('refreshes the anchor after five minutes or a change in page, step or window', () => {
  const anchor = sample(0);
  const previous = sample(270_000);
  assert.equal(shouldAnalyze({ sample: sample(299_999), previous, anchor, nowMs: 299_999 }), false);
  assert.equal(shouldAnalyze({ sample: sample(300_000), previous, anchor, nowMs: 300_000 }), true);
  for (const changes of [{ pageKey: 'other-page' }, { contextKey: 'other-step' }, { contextKey: 'other-window' }]) {
    assert.equal(shouldAnalyze({ sample: sample(280_000, anchor.hash, changes), previous, anchor, nowMs: 280_000 }), true);
  }
  assert.equal(shouldAnalyze({ sample: sample(280_000), previous: { ...previous, pageKey: 'other-page' }, anchor, nowMs: 280_000 }), true);
  assert.equal(shouldAnalyze({ sample: sample(280_000), previous: { ...previous, hash: 'garbage' }, anchor, nowMs: 280_000 }), true);
});

test('sends observations to the official JSON-mode vision model with a bounded data prompt', async () => {
  let request;
  const service = vision(async (url, options) => {
    request = { url, options, body: JSON.parse(options.body) };
    return completion({ ...observation, ignored: 'extra output' });
  });

  assert.deepEqual(await service.observe({ image, goal, step, previous: observation }), observation);
  assert.equal(request.url, 'https://api.deepseek.com/chat/completions');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.redirect, 'error');
  assert.equal(new Headers(request.options.headers).get('Authorization'), 'Bearer sk-test-only');
  assert.equal(request.body.model, 'deepseek-flash');
  assert.deepEqual(request.body.response_format, { type: 'json_object' });
  const [system, user] = request.body.messages;
  assert.equal(system.role, 'system');
  assert.match(system.content, /JSON/);
  assert.match(system.content, /截图.*指令/);
  assert.equal(user.role, 'user');
  assert.deepEqual(JSON.parse(user.content[0].text), { goal, step, previous: observation });
  assert.deepEqual(user.content[1], { type: 'image_url', image_url: { url: image } });
  assert.doesNotMatch(request.options.body, /sk-test-only/);
});

test('validates visible facts and the exact relation vocabulary', async () => {
  for (const result of [
    { ...observation, relation: 'focused' },
    { ...observation, facts: [' '] },
    { ...observation, facts: Array(20).fill('visible') },
    { ...observation, uncertainties: 'unknown' },
    { ...observation, scene: 'x'.repeat(401) },
    { ...observation, reason: null }
  ]) {
    const service = vision(async () => completion(result));
    await assert.rejects(service.observe({ image, goal, step }), { code: 'AI_INVALID_RESPONSE' });
  }
});

test('rejects malformed, empty, refused, truncated or oversized model replies', async () => {
  const responses = [
    () => completion(null, { content: 'not json' }),
    () => completion(null, { content: ' ' }),
    () => completion(observation, { refusal: 'refused' }),
    () => completion(observation, { finish: 'length' }),
    () => new Response(JSON.stringify({ choices: [], padding: 'x'.repeat(128 * 1024) }))
  ];
  for (const response of responses) {
    const service = vision(async () => response());
    await assert.rejects(service.observe({ image, goal, step }), { code: 'AI_INVALID_RESPONSE' });
  }
});

test('answers the user question in a separate output with no automatic relation', async () => {
  let content;
  const service = vision(async (_url, options) => {
    content = JSON.parse(options.body).messages[1].content;
    return completion({ answer: '先看图中最上层的目标。', relation: 'unrelated' });
  }, { credentials: () => ({ apiKey: 'sk-test-only', mode: 'deepseek', model: 'ignored' }) });
  const question = '应当从哪一层开始读这张图？';
  assert.deepEqual(await service.ask({ image, goal, step, question }), { answer: '先看图中最上层的目标。' });
  assert.deepEqual(JSON.parse(content[0].text), { goal, step, question });
  assert.equal(content[1].image_url.url, image);
});

test('summarizes only supplied segment IDs without an image', async () => {
  let messages;
  const service = vision(async (_url, options) => {
    messages = JSON.parse(options.body).messages;
    return completion(cited);
  });
  assert.deepEqual(await service.summarize({ goal, segments }), cited);
  assert.deepEqual(JSON.parse(messages[1].content), { goal, segments });
  for (const ids of [[], ['unknown'], ['s1', 'unknown']]) {
    const bad = vision(async () => completion({ ...cited, lines: [{ text: '引用', segmentIds: ids }] }));
    await assert.rejects(bad.summarize({ goal, segments }), { code: 'AI_INVALID_RESPONSE' });
  }
});

test('blocks invalid or excessive inputs before invoking fetch', async () => {
  let calls = 0;
  const service = vision(async () => { calls++; });
  for (const invalid of ['https://example.invalid/frame.jpg', 'data:image/jpeg;base64,AAAA', `${image}\n`, `data:image/jpeg;base64,/9j/${'A'.repeat(2 * 1024 * 1024)}`]) {
    await assert.rejects(service.observe({ image: invalid, goal, step }), { code: 'AI_INVALID_INPUT' });
  }
  await assert.rejects(service.observe({ image, goal: 'x'.repeat(3000) }), { code: 'AI_INVALID_INPUT' });
  await assert.rejects(service.ask({ image, question: '  ' }), { code: 'AI_INVALID_INPUT' });
  await assert.rejects(service.summarize({ goal, segments: [] }), { code: 'AI_INVALID_INPUT' });
  await assert.rejects(service.summarize({ goal, segments: [segments[0], segments[0]] }), { code: 'AI_INVALID_INPUT' });
  assert.equal(calls, 0);
});

test('rejects missing input through the same safe input error contract', async () => {
  const service = vision(() => assert.fail('fetched despite missing input'));
  await assert.rejects(service.observe(null), { code: 'AI_INVALID_INPUT' });
  await assert.rejects(service.ask(), { code: 'AI_INVALID_INPUT' });
  await assert.rejects(service.summarize(null), { code: 'AI_INVALID_INPUT' });
});

test('blocks disabled and unconfigured visual connections without sending anything', async () => {
  let calls = 0;
  for (const mode of ['local', 'offline', 'disconnected']) {
    const service = vision(async () => { calls++; }, { credentials: () => ({ mode, apiKey: 'sk-test-only' }) });
    await assert.rejects(service.observe({ image }), { code: 'AI_DISABLED' });
  }
  const service = vision(async () => { calls++; }, { credentials: () => ({ mode: 'deepseek', apiKey: '' }) });
  await assert.rejects(service.observe({ image }), { code: 'AI_KEY_MISSING' });
  assert.equal(calls, 0);
});

test('returns sanitized provider and transport errors', async () => {
  const secret = 'sk-test-only';
  const limited = vision(async () => new Response(secret + image, { status: 429 }));
  const broken = vision(async () => { throw Object.assign(new Error(secret + image), { code: 'AI_AUTH' }); });
  const settings = vision(() => { assert.fail('fetched despite settings failure'); }, {
    credentials: () => { throw new Error(secret + image); }
  });
  for (const [service, code] of [[limited, 'AI_RATE_LIMIT'], [broken, 'AI_NETWORK'], [settings, 'AI_NETWORK']]) {
    await assert.rejects(service.observe({ image }), error => {
      assert.equal(error.code, code);
      assert.doesNotMatch(String(error.stack), /sk-test-only|base64/);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});

test('cancels a pending response and ignores a late reply even if transport skips abort', async () => {
  let resolveFetch;
  let requestSignal;
  const service = vision((_url, options) => {
    requestSignal = options.signal;
    return new Promise(resolve => { resolveFetch = resolve; });
  });
  const controller = new AbortController();
  const pending = service.observe({ image }, controller.signal);
  controller.abort(new Error('sensitive cancel reason'));
  await assert.rejects(pending, { code: 'AI_CANCELLED' });
  assert.equal(requestSignal.aborted, true);
  resolveFetch(completion(observation));
  await assert.rejects(service.observe({ image }, controller.signal), { code: 'AI_CANCELLED' });
});

test('times out while consuming the response body', async () => {
  let requestSignal;
  let cancelled = false;
  const service = vision(async (_url, options) => {
    requestSignal = options.signal;
    return new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  }, { timeoutMs: 20 });
  await assert.rejects(service.observe({ image }), { code: 'AI_TIMEOUT' });
  assert.equal(requestSignal.aborted, true);
  assert.equal(cancelled, true);
});
