'use strict';

const https = require('node:https');
const http = require('node:http');
const { normalizeInput, validateResult, buildMessages } = require('./ai-contract.cjs');
const { FILE_ID, prepareUpload } = require('./ai-files.cjs');

const ENDPOINT = 'https://api.deepseek.com/chat/completions';
const CHAT_TIMEOUT_MS = 45_000;
// DeepSeek allows 120 seconds each for document upload and parsing.
const DOCUMENT_TIMEOUT_MS = 240_000 + CHAT_TIMEOUT_MS;
const CLEANUP_TIMEOUT_MS = 2_000;
const DOCUMENT_MODEL = 'deepseek-flash';
const messages = {
  AI_DISABLED: '当前使用本地模式，可以手写或使用标明的离线示例。',
  AI_KEY_MISSING: '请先在“设置 → DeepSeek”中填写 API Key。',
  AI_CONSENT_REQUIRED: '请先查看本次发送内容，再确认发送。',
  AI_BUSY: '已有一个 AI 请求在处理中，可以先取消。',
  AI_AUTH: 'DeepSeek 未接受这枚密钥，请在设置中核对。',
  AI_BALANCE: 'DeepSeek 余额不足，请在服务平台检查。',
  AI_RATE_LIMIT: 'DeepSeek 暂时限流，原稿仍保留，可稍后手动重试。',
  AI_TIMEOUT: '等待 AI 超时，原稿仍保留，可手写或手动重试。',
  AI_CANCELLED: '本次请求已取消，原稿保留。',
  AI_NETWORK: '暂时无法连接 DeepSeek，请检查网络后手动重试。',
  AI_HTTP: 'DeepSeek 暂时无法完成请求，原稿仍保留。',
  AI_INVALID_INPUT: '发送内容格式或长度不正确，请精简后重试。',
  AI_INVALID_RESPONSE: 'AI 返回的内容为空或格式不完整，原稿仍保留，可手动重试。',
  AI_TRUNCATED: 'AI 返回内容被截断，未采用任何内容，可手动重试。',
  AI_FILE_FORMAT: '此格式不能发送到 DeepSeek。请使用 PDF、Word、PowerPoint 或 Markdown。',
  AI_FILE_UNAVAILABLE: '无法读取本地资料，请重新导入后重试。',
  AI_FILE_TOO_LARGE: '这份资料超过 DeepSeek 的大小限制。Markdown 上限为 8 MiB，其余资料为 100 MiB，请拆分或改为仅发送文字。',
  AI_FILE_UNREADABLE: 'DeepSeek 无法解析这份资料，请检查文件格式、编码或密码保护，也可以导出为 PDF 后重试。',
  AI_FILE_UPLOAD_FAILED: 'DeepSeek 未能完成资料上传或解析。请稍后重试，也可以仅发送文字。',
  AI_FILE_CHAT_FAILED: 'DeepSeek 无法使用这份资料生成计划。可以拆分资料或仅发送文字后重试。'
};
const statusErrors = { 401: 'AI_AUTH', 402: 'AI_BALANCE', 429: 'AI_RATE_LIMIT' };
const uploadErrors = { 400: 'AI_FILE_UNREADABLE', 408: 'AI_TIMEOUT', 413: 'AI_FILE_TOO_LARGE', 504: 'AI_TIMEOUT' };
const documentChatErrors = { 400: 'AI_FILE_CHAT_FAILED', 413: 'AI_FILE_CHAT_FAILED' };

function failure(code) {
  return Object.assign(new Error(messages[code]), { code });
}

function exchange(send, url, { apiKey, signal, method = 'POST', headers, body, stream, documentChat }) {
  const errors = stream ? uploadErrors : documentChat ? documentChatErrors : null;
  const httpError = stream ? 'AI_FILE_UPLOAD_FAILED' : 'AI_HTTP';
  const invalidResponse = stream ? 'AI_FILE_UPLOAD_FAILED' : 'AI_INVALID_RESPONSE';
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const networkError = () => reject(signal.reason || failure('AI_NETWORK'));
    let req;
    try {
      req = send(url, { method, signal, headers: { ...headers, Authorization: `Bearer ${apiKey}` } }, res => {
        res.on('error', networkError);
        if (method === 'DELETE') {
          res.resume();
          resolve();
          return;
        }
        if (res.statusCode !== 200 && !(stream && res.statusCode === 201)) {
          res.resume();
          reject(failure(statusErrors[res.statusCode] || errors?.[res.statusCode] || httpError));
          if (stream) req.destroy();
          return;
        }

        const chunks = [];
        let bytes = 0;
        res.on('data', chunk => {
          bytes += chunk.length;
          if (bytes > 128 * 1024) {
            reject(failure(invalidResponse));
            req.destroy();
          } else {
            chunks.push(chunk);
          }
        });
        res.on('end', () => {
          try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
          catch { reject(failure(invalidResponse)); }
        });
      });
      req.on('error', networkError);
      if (stream) {
        stream.on('error', error => {
          reject(signal.reason || failure(error.code === 'AI_FILE_UNAVAILABLE' ? error.code : 'AI_FILE_UPLOAD_FAILED'));
          req.destroy();
        });
        stream.pipe(req);
      } else {
        req.end(body);
      }
    } catch {
      req?.destroy();
      networkError();
    }
  });
}

// Injectable loopback is for automated tests only. Renderers cannot set the endpoint.
function createAIService({ settings, endpoint = ENDPOINT, allowLoopbackForTests = false, timeoutMs, transport } = {}) {
  const url = new URL(endpoint);
  if (endpoint !== ENDPOINT && !(allowLoopbackForTests && url.protocol === 'http:' &&
      url.hostname === '127.0.0.1' && !url.username && !url.password)) {
    throw Error('Only official DeepSeek endpoint is allowed');
  }
  const filesUrl = new URL('/files', url);
  const send = transport || (url.protocol === 'https:' ? https : http).request;
  let active = null;

  function cancel(requestId) {
    if (!active || active.finished || active.controller.signal.aborted || (requestId && active.id !== requestId)) return false;
    active.controller.abort(failure('AI_CANCELLED'));
    return true;
  }

  async function request(input, { material } = {}) {
    let ticket, timer, apiKey, fileId;
    try {
      if (input?.consent !== true) throw failure('AI_CONSENT_REQUIRED');
      const credentials = settings.credentials();
      if (credentials.mode !== 'deepseek') throw failure('AI_DISABLED');
      apiKey = credentials.apiKey;
      if (!apiKey) throw failure('AI_KEY_MISSING');
      if (active) throw failure('AI_BUSY');
      if (typeof input.requestId !== 'string' || !/^[-a-zA-Z0-9_]{1,100}$/.test(input.requestId)) throw failure('AI_INVALID_INPUT');
      const normalized = normalizeInput(input);
      if (material && normalized.kind !== 'plan') throw failure('AI_INVALID_INPUT');

      const controller = new AbortController();
      const { signal } = controller;
      ticket = { id: input.requestId, controller, finished: false };
      active = ticket;
      timer = setTimeout(() => controller.abort(failure('AI_TIMEOUT')),
        timeoutMs ?? (material ? DOCUMENT_TIMEOUT_MS : CHAT_TIMEOUT_MS));

      const chatMessages = buildMessages(normalized, { material: Boolean(material) });
      const model = material ? DOCUMENT_MODEL : credentials.model;
      if (material) {
        const upload = await prepareUpload(material);
        try {
          const uploaded = await exchange(send, filesUrl, { apiKey, signal, headers: upload.headers, stream: upload.stream });
          if (typeof uploaded?.id !== 'string' || !FILE_ID.test(uploaded.id)) throw failure('AI_FILE_UPLOAD_FAILED');
          fileId = uploaded.id;
        } finally {
          await upload.close();
        }
        const userMessage = chatMessages[1];
        userMessage.content = [{ type: 'file', file_id: fileId }, { type: 'text', text: userMessage.content }];
      }

      const body = JSON.stringify({ model, messages: chatMessages, thinking: { type: 'disabled' },
        response_format: { type: 'json_object' }, max_tokens: 1600, stream: false });
      const response = await exchange(send, url, { apiKey, signal, documentChat: Boolean(material), body,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } });
      signal.throwIfAborted();

      const choice = response?.choices?.[0];
      if (choice?.finish_reason === 'length') throw failure('AI_TRUNCATED');
      if (choice?.finish_reason !== 'stop' || typeof choice?.message?.content !== 'string' || !choice.message.content.trim()) {
        throw failure('AI_INVALID_RESPONSE');
      }
      let json;
      try { json = JSON.parse(choice.message.content); }
      catch { throw failure('AI_INVALID_RESPONSE'); }
      const result = validateResult(normalized.kind, json);
      if (normalized.kind === 'review' && !normalized.context.selfReport && !normalized.context.uncertainty) {
        result.summary = '';
        result.uncertainty = '';
      }
      const usage = {};
      for (const key of ['prompt_tokens', 'completion_tokens']) {
        if (Number.isSafeInteger(response.usage?.[key]) && response.usage[key] >= 0) usage[key] = response.usage[key];
      }
      return { ok: true, requestId: ticket.id, result, source: { provider: 'DeepSeek', model, usage }, receivedAt: new Date().toISOString() };
    } catch (error) {
      const requestError = ticket?.controller.signal.reason || error;
      const code = Object.hasOwn(messages, requestError?.code) ? requestError.code : 'AI_INVALID_RESPONSE';
      return { ok: false, requestId: input?.requestId, code, error: messages[code] };
    } finally {
      clearTimeout(timer);
      if (ticket) {
        ticket.finished = true;
        if (fileId) {
          // Uploads whose IDs were never received can still expire server-side after one hour.
          const cleanupSignal = AbortSignal.timeout(CLEANUP_TIMEOUT_MS);
          await exchange(send, new URL(`/files/${fileId}`, filesUrl), { apiKey, signal: cleanupSignal, method: 'DELETE' })
            .catch(() => {});
        }
        if (active === ticket) active = null;
      }
    }
  }

  return { request, cancel, isBusy: () => Boolean(active) };
}

module.exports = { createAIService, ENDPOINT };
