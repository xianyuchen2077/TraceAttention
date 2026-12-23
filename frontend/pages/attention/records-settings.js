'use strict';
(() => {
  const bridge = window.traceattentionSettings;
  if (!bridge) return;

  const el = id => document.getElementById(id);
  const navRecords = el('nav-records'), navApi = el('nav-api'), page = el('api-page');
  const fields = el('api-fields'), status = el('api-status'), reload = el('api-reload');
  const endpoint = el('api-endpoint'), protocol = el('api-protocol');
  const model = el('api-model'), key = el('api-key');
  let revision = null, visit = 0, readNumber = 0;
  let savedEndpoint = '', savedProtocol = '';
  let dirty = false, writing = false, refreshAfterWrite = false;

  function requireKeyForDestination() {
    const address = endpoint.value.trim();
    const result = resolveVisionEndpoint(address, protocol.value);
    key.required = VisionSettings.needsKey(result.endpoint, protocol.value, {endpoint:savedEndpoint, protocol:savedProtocol});
    el('api-destination').textContent = VisionSettings.addressHint(address, protocol.value);
  }

  function loadState(state) {
    if (!Number.isSafeInteger(state?.revision)) throw Error('Invalid revision');
    revision = state.revision;
    endpoint.value = savedEndpoint = state.endpoint || '';
    protocol.value = savedProtocol = state.protocol || '';
    model.value = state.model || '';
    VisionSettings.setProvider('api',VisionSettings.providerId(state),false);
    key.value = '';
    requireKeyForDestination();
    dirty = false;
    reload.hidden = true;
    fields.disabled = false;
    el('api-clear').disabled = !state.configured && state.persistence!=='unreadable';
    el('api-active').hidden = !state.active;
    const stored=state.persistence==='saved'?'已加密保存在本机，重启自动载入。':'本机加密保存不可用，仅本次运行有效。';
    status.textContent = state.configured ? stored+VisionSettings.verificationText(state.verification) :
      state.persistence==='unreadable'?'无法解密已存配置，请重新填写或清除。':'尚未配置连接。';
    key.placeholder=state.configured?'同一地址和协议可留空沿用':'请输入 API 密钥';
  }

  function requireReload(message) {
    key.value = '';
    fields.disabled = true;
    reload.hidden = false;
    status.textContent = message;
  }

  const conflict = '连接已在另一窗口更新。请重新载入配置，再确认你的修改。';
  async function read(force) {
    const ticket = ++readNumber;
    try {
      const state = await bridge.visionStatus();
      if (ticket !== readNumber || page.hidden || writing) return;
      if (force || (!dirty && reload.hidden)) loadState(state);
      else if (revision !== state.revision) requireReload(conflict);
      else el('api-active').hidden = !state.active;
    } catch {
      if (ticket === readNumber && !page.hidden) requireReload('无法读取配置，请重新载入。');
    }
  }

  function navigate(tab,started=0) {
    const api=tab==='api';
    if(!el(tab+'-page').hidden)return;
    visit++;
    readNumber++;
    key.value = '';
    dirty = false;
    writing = false;
    refreshAfterWrite = false;
    revision = null;
    for(const name of ['records','memory','research','api']){
      el(name+'-page').hidden=tab!==name;
      if(tab===name)el('nav-'+name).setAttribute('aria-current','page');
      else el('nav-'+name).removeAttribute('aria-current');
    }
    if(tab==='memory')void StudyMemoryReader.refresh(false,started);
    if(tab==='research')void ResearchPanel.refresh();
    window.scrollTo(0,0);
    if (api) {
      fields.disabled = true;
      reload.hidden = true;
      status.textContent = '正在读取配置…';
      void read(true);
    }
  }

  async function apply(clear) {
    if (writing || fields.disabled || revision === null) return;
    const currentVisit = visit;
    const input = {expectedRevision: revision};
    if (!clear) {
      const result = VisionSettings.validate(endpoint.value.trim(), protocol.value, model.value.trim(), key.value,
        {endpoint:savedEndpoint, protocol:savedProtocol});
      if (result.error) { status.textContent = result.error; return; }
      Object.assign(input, result.input);
    }
    key.value = '';
    writing = true;
    fields.disabled = true;
    try {
      const state = await (clear ? bridge.visionClear(input) : bridge.visionConfigure(input));
      if (currentVisit !== visit) return;
      if (state?.status === 'config_changed') requireReload(conflict);
      else if (state?.status === 'ok') {
        loadState(state);
        if (clear) status.textContent = '连接已清除。';
      } else {
        fields.disabled = false;
        status.textContent = state?.status === 'storage_error' ? '无法更新本机加密配置，原配置已保留。请检查目录权限。' : state?.status === 'invalid_config' ? VisionSettings.fieldError(state.field) : '配置未生效。请保持设置窗口打开并重试。';
      }
    } catch {
      if (currentVisit === visit) requireReload('操作未确认，请重新载入配置。');
    } finally {
      if (currentVisit === visit) {
        writing = false;
        if (refreshAfterWrite) {
          refreshAfterWrite = false;
          void read(false);
        }
      }
    }
  }

  function refresh() {
    if (page.hidden) return;
    if (writing) refreshAfterWrite = true;
    else void read(false);
  }

  el('records').addEventListener('click',event=>{
    const button=event.target.closest('[data-study-id]');
    if(button && !button.hidden)navigate('memory',Number(button.dataset.studyId));
  });
  navRecords.onclick = () => navigate('records');
  navApi.onclick = () => navigate('api');
  el('nav-research').onclick=()=>navigate('research');
  el('nav-memory').onclick=()=>navigate('memory');
  const provider=el('api-provider');
  provider.innerHTML=VisionSettings.providerOptions({});
  provider.onchange=()=>{
    dirty=true;
    VisionSettings.setProvider('api',provider.value,true);
    requireKeyForDestination();
    status.textContent=provider.value==='custom'?'请填写 HTTPS 地址、协议、模型 ID 和密钥。':
      '已预填官方接口和推荐模型。请核对地址并填写该服务的 API 密钥。';
  };
  el('api-preset').onclick = () => {
    VisionSettings.setProvider('api','custom',true);
    dirty = true;
    // Never carry a typed secret to a different provider.
    key.value = '';
    endpoint.value = 'https://apiclaude.cc';
    protocol.value = 'openai';
    model.value = 'gpt-6-luna';
    requireKeyForDestination();
    status.textContent = '已填入第三方服务和模型。请核对接收地址，应用配置后仍需在任务卡中同意发送画面。';
    key.focus();
  };
  el('api-form').oninput = event => {
    dirty = true;
    if (event.target === endpoint || event.target === protocol) key.value = '';
    requireKeyForDestination();
  };
  el('api-form').onsubmit = event => { event.preventDefault(); void apply(false); };
  el('api-clear').onclick = () => void apply(true);
  reload.onclick = () => { fields.disabled = true; void read(true); };
  bridge.onShowRecords(tab => {
    if(tab==='api'){navigate('api');navApi.focus();return;}
    if (!el('records-page').hidden) return;
    navigate('records');
    navRecords.focus();
  });
  bridge.onVisionConfigChanged(refresh);
  window.addEventListener('focus', refresh);
  el('workspace-nav').hidden = false;
})();
