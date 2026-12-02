'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { createAIService } = require('../study/ai-service.cjs');

const key = 'fake-private-key-for-test';
const fileId = 'file-api-AB123_test';
const plan = {
  goal: '解释图中两个步骤的关系', why: '先找出两个步骤', successCheck: '按顺序说明理由',
  steps: [{ action: '在图中圈出第一步', check: '能指出起点' }, { action: '画出箭头', check: '能解释箭头的方向' }]
};

function sendJson(res, body, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function answer(res) {
  sendJson(res, { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(plan) } }] });
}

function uploaded(res, id = fileId) {
  sendJson(res, { id, object: 'file', bytes: 20, created_at: 1762790000, filename: 'material.pdf',
    purpose: 'rich_layout_recognition', expires_at: 1762793600 });
}

function input(requestId = 'test-plan') {
  return { requestId, consent: true, kind: 'plan', context: { intent: '学习课件里的一张图' } };
}

async function harness(t, handler, options = {}) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const call = { method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks) };
    calls.push(call);
    handler(call, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const urls = [];
  const service = createAIService({
    settings: { credentials: () => ({ mode: 'deepseek', apiKey: key, model: 'deepseek-v4-pro' }) },
    transport: (url, ...args) => {
      urls.push(url.href);
      return http.request(`http://127.0.0.1:${server.address().port}${url.pathname}`, ...args);
    },
    ...options
  });
  return { calls, service, urls };
}

async function createMaterial(t, format = 'pdf', content = 'original test material') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'studypet-ai-'));
  const originalPath = path.join(root, `original.${format}`);
  t.after(async () => { await fs.rm(originalPath, { force: true }); await fs.rmdir(root); });
  await fs.writeFile(originalPath, content);
  return { id: 'local-material-id', name: `Local lecture.${format}`, format, originalPath };
}

function reply(call, res) {
  if (call.path === '/files') return uploaded(res);
  if (call.method === 'DELETE') return sendJson(res, { id: fileId, object: 'file', deleted: true });
  return answer(res);
}

test('uses the official file and chat endpoints, supplies diagrams, and deletes the returned ID', async t => {
  const { service, calls, urls } = await harness(t, reply);
  const bytes = Buffer.from([25, 73, 68, 70, 0, 255, 10]);
  const material = await createMaterial(t, 'pptx', bytes);
  const response = await service.request(input(), { material });

  assert.equal(response.ok, true);
  assert.deepEqual(response.result, plan);
  assert.deepEqual(urls, ['https://api.deepseek.com/files', 'https://api.deepseek.com/chat/completions', `https://api.deepseek.com/files/${fileId}`]);
  assert.deepEqual(calls.map(call => call.method), ['POST', 'POST', 'DELETE']);
  for (const call of calls) assert.equal(call.headers.authorization, `Bearer ${key}`);
  const upload = calls[0];
  assert.match(upload.headers['content-type'], /^multipart\/form-data; boundary=/);
  assert.equal(Number(upload.headers['content-length']), upload.body.length);
  const fields = upload.body.toString('latin1');
  assert.match(fields, /name="purpose"\r\n\r\nrich_layout_recognition[\s\S]*name="file"; filename="[^"\r\n]+\.pptx"/);
  assert.match(fields, /name="expires_after\[anchor\]"\r\n\r\ncreated_at/);
  assert.match(fields, /name="expires_after\[seconds\]"\r\n\r\n3600/);
  assert.notEqual(upload.body.indexOf(bytes), -1);
  const chat = JSON.parse(calls[1].body);
  assert.equal(chat.model, 'deepseek-flash');
  assert.equal(chat.response_format.type, 'json_object');
  assert.deepEqual(chat.messages[1].content[0], { type: 'file', file_id: fileId });
  assert.equal(chat.messages[1].content[1].type, 'text');
  assert.equal(JSON.parse(chat.messages[1].content[1].text).intent, '学习课件里的一张图');
  assert.equal(response.source.model, 'deepseek-flash');
  for (const secret of [key, fileId, material.originalPath]) assert.equal(JSON.stringify(response).includes(secret), false);
});

test('uses the plain-text purpose and a .md filename for a .markdown original', async t => {
  const { service, calls } = await harness(t, reply);
  const material = await createMaterial(t, 'markdown', '# 原始标题');
  const response = await service.request(input(), { material });
  assert.equal(response.ok, true);
  const upload = calls[0].body.toString('utf8');
  assert.match(upload, /name="purpose"\r\n\r\nuser_data[\s\S]*name="file"; filename="[^"\r\n]+\.md"/);
  assert.match(upload, /# 原始标题/);
});

test('preflights oversized and missing files before contacting DeepSeek', async t => {
  const { service, calls } = await harness(t, reply);
  const markdown = await createMaterial(t, 'md');
  await fs.truncate(markdown.originalPath, 8 * 1024 * 1024 + 1);
  assert.equal((await service.request(input(), { material: markdown })).code, 'AI_FILE_TOO_LARGE');
  const pdf = await createMaterial(t);
  await fs.truncate(pdf.originalPath, 100 * 1024 * 1024 + 1);
  assert.equal((await service.request(input(), { material: pdf })).code, 'AI_FILE_TOO_LARGE');
  await fs.unlink(pdf.originalPath);
  const missing = await service.request(input(), { material: pdf });
  assert.equal(missing.code, 'AI_FILE_UNAVAILABLE');
  assert.equal(JSON.stringify(missing).includes(pdf.originalPath), false);
  assert.equal(calls.length, 0);
});

test('uploads for trusted material on a plan only and preserves the text-only model', async t => {
  const { service, calls } = await harness(t, reply);
  const material = await createMaterial(t);
  const review = { ...input(), kind: 'review', context: { phase: 'stage' } };
  assert.equal((await service.request(review, { material })).code, 'AI_INVALID_INPUT');
  assert.equal((await service.request({ ...input(), consent: false }, { material })).code, 'AI_CONSENT_REQUIRED');
  assert.equal(calls.length, 0);
  const result = await service.request({ ...input(), material, fileId, originalPath: material.originalPath });
  assert.equal(result.ok, true);
  assert.deepEqual(calls.map(call => call.path), ['/chat/completions']);
  const chat = JSON.parse(calls[0].body);
  assert.equal(chat.model, 'deepseek-v4-pro');
  assert.equal(typeof chat.messages[1].content, 'string');
  assert.equal(calls[0].body.toString().includes(fileId), false);
});

test('cleans up after chat rejection and keeps provider error details private', async t => {
  const { service, calls } = await harness(t, (call, res) => {
    if (call.path === '/chat/completions') return sendJson(res, { error: `${key} ${fileId}` }, 400);
    if (call.method === 'DELETE') return sendJson(res, { error: key }, 503);
    return reply(call, res);
  });
  const material = await createMaterial(t);
  const result = await service.request(input(), { material });
  assert.equal(result.code, 'AI_FILE_CHAT_FAILED');
  assert.deepEqual(calls.map(call => call.path), ['/files', '/chat/completions', `/files/${fileId}`]);
  for (const secret of [key, fileId, material.originalPath]) assert.equal(JSON.stringify(result).includes(secret), false);
});

test('rejects an invalid returned file ID without sending or deleting another resource', async t => {
  const { service, calls } = await harness(t, (_call, res) => uploaded(res, 'file-api-../other?private=true'));
  const material = await createMaterial(t);
  assert.equal((await service.request(input(), { material })).code, 'AI_FILE_UPLOAD_FAILED');
  assert.deepEqual(calls.map(call => call.path), ['/files']);
});

test('stays busy during upload and cancels without starting chat before a file ID arrives', async t => {
  const arrived = Promise.withResolvers();
  const { service, urls } = await harness(t, (call, res) => {
    if (call.path === '/files') return arrived.resolve();
    return answer(res);
  });
  const material = await createMaterial(t);
  const pending = service.request(input(), { material });
  await Promise.race([arrived.promise, pending]);
  assert.equal((await service.request(input('another'))).code, 'AI_BUSY');
  assert.equal(service.cancel('other-id'), false);
  assert.equal(service.cancel('test-plan'), true);
  assert.equal((await pending).code, 'AI_CANCELLED');
  assert.deepEqual(urls, ['https://api.deepseek.com/files']);
  assert.equal(service.isBusy(), false);
});

test('cancels during chat and deletes the known file ID', async t => {
  const arrived = Promise.withResolvers();
  const { service, calls } = await harness(t, (call, res) => {
    if (call.path === '/chat/completions') return arrived.resolve();
    return reply(call, res);
  }, { timeoutMs: 1000 });
  const material = await createMaterial(t);
  const pending = service.request(input(), { material });
  await Promise.race([arrived.promise, pending]);
  assert.equal(service.cancel('test-plan'), true);
  assert.equal((await pending).code, 'AI_CANCELLED');
  assert.deepEqual(calls.map(call => call.path), ['/files', '/chat/completions', `/files/${fileId}`]);
});

test('times out during file parsing and sends no chat without a successful upload', async t => {
  const { service, urls } = await harness(t, () => {}, { timeoutMs: 75 });
  const material = await createMaterial(t);
  assert.equal((await service.request(input(), { material })).code, 'AI_TIMEOUT');
  assert.deepEqual(urls, ['https://api.deepseek.com/files']);
  assert.equal(service.isBusy(), false);
});

test('uses a single timeout across upload and chat, then deletes the known file ID', async t => {
  const { service, calls } = await harness(t, (call, res) => {
    if (call.method === 'DELETE') return reply(call, res);
    setTimeout(() => reply(call, res), 250);
  }, { timeoutMs: 400 });
  const material = await createMaterial(t);
  assert.equal((await service.request(input(), { material })).code, 'AI_TIMEOUT');
  assert.deepEqual(calls.map(call => call.path), ['/files', '/chat/completions', `/files/${fileId}`]);
  assert.equal(service.isBusy(), false);
});
