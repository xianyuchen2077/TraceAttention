'use strict';

const https = require('node:https');
const {resolveVisionEndpoint} = require('../../../../frontend/pages/attention/vision-endpoint.js');

const MIN_INTERVAL = 60_000;
const JPEG_LIMIT = 768 * 1024;
const RESPONSE_LIMIT = 16 * 1024;
const ERROR_LIMIT = 4 * 1024;
const MODEL_ERROR_STATUSES = new Set([400, 404, 422]);
const MODEL_ERRORS = new Set(['model_not_found', 'invalid_model']);
const {system,parseAnswer,fingerprint,classify,sequence} = require('./screen-sequence.cjs');

function requestAssessment({endpoint, headers, body, signal}) {
  return new Promise((resolve, reject) => {
    // https.request does not follow redirects.
    const request = https.request(endpoint, {
      method: 'POST', signal,
      headers
    }, response => {
      const {statusCode} = response;
      const success = statusCode === 200;
      if (!success && !MODEL_ERROR_STATUSES.has(statusCode)) {
        response.destroy();
        resolve({statusCode});
        return;
      }
      const chunks = [];
      const limit = success ? RESPONSE_LIMIT : ERROR_LIMIT;
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > limit) {
          if (success) reject(new Error('response_limit'));
          else resolve({statusCode});
          response.destroy();
        } else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('aborted', () => reject(new Error('interrupted')));
      response.on('end', () => {
        try { resolve({statusCode, data:JSON.parse(Buffer.concat(chunks).toString('utf8'))}); }
        catch {
          if (success) reject(new Error('invalid_response'));
          else resolve({statusCode});
        }
      });
    });
    request.on('error', reject);
    request.end(JSON.stringify(body));
  });
}

function createScreenVision(electron, options = {}) {
  const {getDisplay, canCapture = () => true, now = Date.now, request = requestAssessment,
    platform = process.platform, timeoutMs = 25000} = options;
  let config = null, session = null, flight = null, lastAttempt = -Infinity;
  function status() {
    return {configured:Boolean(config), model:config?.model || '', endpoint:config?.endpoint || '',
      protocol:config?.protocol || '', active:Boolean(session), display:session?.label || '', displayId:session?.id || ''};
  }
  function stop() {
    if (session) session.frames = [];
    session = null;
    flight?.abort('inactive');
    return {status:'ok'};
  }
  function cancelFrame() {
    flight?.abort('panel_open');
    return {status:'panel_open'};
  }
  function captureAllowed() {
    try { return canCapture() === true; } catch { return false; }
  }
  function clear() {
    stop();
    config = null;
    return {status:'ok'};
  }
  function configure(input = {}) {
    if (!input || typeof input !== 'object') return {status:'invalid_config'};
    const protocol = input.protocol ?? config?.protocol;
    const {endpoint, error} = resolveVisionEndpoint(input.endpoint ?? config?.endpoint, protocol);
    if (error) return {status:'invalid_config',field:error};
    const model = input.model ?? config?.model;
    if (typeof model !== 'string' || !model.trim() || model.length > 128 || /[\x00-\x1f\x7f]/.test(model))
      return {status:'invalid_config',field:'model'};
    const sameRecipient = endpoint === config?.endpoint && protocol === config?.protocol;
    const key = input.key ?? (sameRecipient ? config.key : undefined);
    if (typeof key !== 'string' || !/^[!-~]{1,2048}$/.test(key)) return {status:'invalid_config',field:'key'};
    stop();
    config = {endpoint, key, model, protocol};
    return {status:'ok', ...status()};
  }
  function permission() {
    if (platform !== 'darwin') return 'ok';
    try {
      const access = electron.systemPreferences.getMediaAccessStatus('screen');
      return access === 'granted' ? 'ok' :
        ['denied','restricted','not-determined'].includes(access) ? 'denied' : 'unavailable';
    } catch { return 'unavailable'; }
  }
  function start(task = {}) {
    stop();
    if (!config) return {status:'unconfigured'};
    if (!task || !['goal','step'].every(k => typeof task[k] === 'string' &&
      task[k].trim() && task[k].length <= 2048)) return {status:'invalid_task'};
    const access = permission();
    if (access !== 'ok') return {status:access};
    try {
      const display = getDisplay();
      if (!display || display.id == null) return {status:'unavailable'};
      session = {id:String(display.id), label:String(display.label || '显示器 '+display.id),
        goal:task.goal, step:task.step, frames:[]};
      return {status:'ok', display:session.label};
    } catch {return {status:'unavailable'};}
  }
  async function analyze() {
    if (!session) return {status:'inactive'};
    if (!captureAllowed()) return {status:'panel_open'};
    if (flight) return {status:'busy'};
    if (now() - lastAttempt < MIN_INTERVAL) return {status:'throttled'};
    const access = permission();
    if (access !== 'ok') {stop();return {status:access};}
    const target = session, controller = new AbortController();
    flight = controller; lastAttempt = now();
    const timer = setTimeout(() => controller.abort('unavailable'), timeoutMs);
    function interruption() {
      if (session !== target) return 'inactive';
      if (controller.signal.aborted) return controller.signal.reason;
      return null;
    }
    try {
      const capture = electron.desktopCapturer.getSources({
        types:['screen'], thumbnailSize:{width:1280,height:800}, fetchWindowIcons:false
      });
      const aborted = new Promise((_, reject) => controller.signal.addEventListener('abort',
        () => reject(new Error('aborted')), {once:true}));
      const sources = await Promise.race([capture, aborted]);
      if (interruption()) return {status:interruption()};
      if (!captureAllowed()) return {status:'panel_open'};
      const source = sources.find(item => item.display_id !== '' && String(item.display_id) === target.id);
      if (!source || source.thumbnail.isEmpty()) return {status:'unavailable'};
      const jpeg = source.thumbnail.toJPEG(70);
      if (!jpeg.length || jpeg.length > JPEG_LIMIT) return {status:'unavailable'};
      if (interruption()) return {status:interruption()};
      const {endpoint, key, model, protocol} = config;
      const current = {at:lastAttempt, jpeg, grid:fingerprint(source.thumbnail)};
      const frames = sequence(target.frames,current);
      const prompt = JSON.stringify({goal:target.goal,step:target.step,
        ...(frames.length>1 ? {secondsAgo:frames.map(frame=>Math.round((current.at-frame.at)/1000))} : {})});
      const images = frames.map(frame => {
        const data = frame.jpeg.toString('base64');
        return protocol === 'anthropic'
          ? {type:'image',source:{type:'base64',media_type:'image/jpeg',data}}
          : {type:'image_url',image_url:{url:'data:image/jpeg;base64,'+data}};
      });
      const user = {role:'user',content:[{type:'text',text:prompt},...images]};
      const headers = {'Content-Type':'application/json'};
      let body;
      if (protocol === 'anthropic') {
        headers['x-api-key'] = key;
        headers['anthropic-version'] = '2023-06-01';
        body = {model,max_tokens:128,system,messages:[user]};
      } else {
        headers.Authorization = 'Bearer ' + key;
        const budget = /^gpt-[56]/.test(model) ? {max_completion_tokens:512} : {max_tokens:128};
        body = {model,...budget,messages:[{role:'system',content:system},user]};
      }
      if (!captureAllowed()) return {status:'panel_open'};
      const reply = await Promise.race([request({body, endpoint, headers, signal:controller.signal}), aborted]);
      if (interruption()) return {status:interruption()};
      if ([401,403].includes(reply.statusCode)) {stop();return {status:'auth_error'};}
      if (reply.statusCode !== 200) {
        const error = reply.data?.error ?? reply.data;
        if (MODEL_ERROR_STATUSES.has(reply.statusCode) && (MODEL_ERRORS.has(error?.code) || MODEL_ERRORS.has(error?.type)))
          return {status:'model_not_found'};
        if ([404,405].includes(reply.statusCode)) return {status:'endpoint_not_found'};
        if ([400,422].includes(reply.statusCode)) return {status:'request_rejected'};
        if (reply.statusCode === 429) return {status:'rate_limited'};
        return {status:'service_error'};
      }
      const content = protocol === 'anthropic' ? reply.data?.content : reply.data?.choices?.[0]?.message?.content;
      const value = Array.isArray(content) && content.length === 1 && content[0]?.type === 'text'
        ? content[0].text : protocol === 'openai' ? content : '';
      const answer = typeof value === 'string' ? value.trim() : '';
      const verdict = parseAnswer(answer);
      if (!verdict) return {status:'invalid_response'};
      const scene = classify(frames,verdict);
      current.repeat = verdict.change==='repeat' && verdict.novelty==='same' && verdict.relation==='aligned';
      target.frames = frames.slice(-3);
      return {status:'ok',assessment:verdict.relation,...(scene!==verdict.relation ? {scene} : {})};
    } catch {return {status:interruption() || 'unavailable'};}
    finally { clearTimeout(timer); if (flight === controller) flight = null; }
  }
  return {status, configure, start, analyze, cancelFrame, stop, clear};
}
module.exports = {createScreenVision};
