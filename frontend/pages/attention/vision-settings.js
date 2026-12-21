'use strict';

const VisionSettings = (() => {
  const resolve = typeof module === 'object' ? require('./vision-endpoint.js').resolveVisionEndpoint : resolveVisionEndpoint;
  const providers = {
    openai:{label:'ChatGPT（OpenAI）',endpoint:'https://api.openai.com/v1/chat/completions',protocol:'openai',model:'gpt-4.1-mini'},
    claude:{label:'Claude（Anthropic）',endpoint:'https://api.anthropic.com/v1/messages',protocol:'anthropic',model:'claude-haiku-4-5-20251001'},
    gemini:{label:'Gemini（Google）',endpoint:'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',protocol:'openai',model:'gemini-3.1-flash-lite'},
    deepseek:{label:'DeepSeek',endpoint:'https://api.deepseek.com/chat/completions',protocol:'openai',model:'deepseek-flash'},
    custom:{label:'自定义 API',endpoint:'',protocol:'',model:''}
  };

  function providerId(state) {
    return Object.keys(providers).find(id=>providers[id].endpoint===state.endpoint &&
      providers[id].protocol===state.protocol) || 'custom';
  }

  // Only fixed preset labels enter this markup. User values stay in the form controls.
  function providerOptions(state) {
    const selected=providerId(state);
    return Object.entries(providers).map(([id,p])=>
      '<option value="'+id+'"'+(id===selected?' selected':'')+'>'+p.label+'</option>').join('');
  }

  function setProvider(prefix, id, fill) {
    const field=name=>document.getElementById(prefix+'-'+name);
    if(!Object.hasOwn(providers,id))return;
    const preset=providers[id];
    field('provider').value=id;
    field('endpoint').readOnly=id!=='custom';
    field('protocol').disabled=id!=='custom';
    if(fill){
      field('key').value='';
      for(const name of ['endpoint','protocol','model'])field(name).value=preset[name];
      field('destination').textContent=addressHint(preset.endpoint,preset.protocol);
    }
    const extras=field('extras');
    if(extras)extras.hidden=id!=='custom';
  }

  const intervals = Object.freeze([10,60,180,300,600]);
  const periodLabel = seconds => seconds < 60 ? seconds+' 秒' : (seconds/60)+' 分钟';
  const supportsSequence = seconds => seconds === 10 || seconds === 60;
  function intervalSeconds(options, fallback = intervals[0]) {
    // Older task cards only supplied minutes. Never interpret 10 minutes as 10 seconds.
    const value = options.intervalSeconds ?? (options.minutes * 60);
    return intervals.includes(value) ? value : fallback;
  }

  const fieldMessages = {
    endpoint: '请填写 HTTPS 根地址、/v1 地址或完整推理端点。地址不能包含账号、密码、查询参数或片段。',
    protocol: '请选择服务商支持的接口协议。',
    protocol_mismatch: '地址中的接口路径与所选协议不匹配。请改用服务商的根地址、/v1 或与该协议匹配的完整地址。',
    model: '请输入服务商当前提供、支持图像输入的完整模型 ID，最多 128 个字符。',
    key: '首次配置或更换请求地址、协议时须填写密钥。密钥只能包含可见 ASCII 字符，最多 2048 个字符。'
  };

  function fieldError(field) {
    return fieldMessages[field] || '配置未应用，请检查地址、协议、模型 ID 和密钥。';
  }

  function addressHint(address, protocol) {
    if (!address) return '可填写 HTTPS 根地址、/v1 或完整推理端点。';
    if (!protocol) return '选择接口协议后可预览最终请求地址。';
    const result = resolve(address, protocol);
    return result.error ? fieldError(result.error) : '最终请求地址 · ' + result.endpoint;
  }

  function needsKey(endpoint, protocol, previous) {
    return !previous.endpoint || previous.endpoint !== endpoint || previous.protocol !== protocol;
  }

  function validate(address, protocol, model, key, previous) {
    const result = resolve(address, protocol);
    if (result.error) return {error:fieldError(result.error)};
    if (!model || model.length > 128 || /[\x00-\x1f\x7f]/.test(model)) return {error:fieldError('model')};
    if (key ? !/^[!-~]{1,2048}$/.test(key) : needsKey(result.endpoint, protocol, previous)) {
      return {error:fieldError('key')};
    }
    return {input:{endpoint:result.endpoint, protocol, model, ...(key ? {key} : {})}};
  }

  function verificationText(code) {
    if(!code)return '待验证 · 首次屏幕分析时将验证服务响应。应用配置不会发送截图。';
    if(code==='ok')return '验证通过 · 最近一次分析收到了有效分类。';
    const hints={
      auth_error:'请核对密钥和模型权限',model_not_found:'请核对视觉模型 ID',
      endpoint_not_found:'请核对请求路径和协议',request_rejected:'请检查模型是否支持图片',
      invalid_response:'服务返回的分类无法识别',rate_limited:'请检查额度或稍后重试',
      service_error:'服务返回错误，请稍后重试',denied:'请检查录屏权限'
    };
    return '最近分析失败 · '+(hints[code] || '请检查截图权限、显示器和网络')+'。可继续手动检查。';
  }

  return {providers, providerId, providerOptions, setProvider, intervals, intervalSeconds, periodLabel, supportsSequence, verificationText, addressHint, needsKey, validate, fieldError};
})();
if (typeof module === 'object') module.exports = VisionSettings;
