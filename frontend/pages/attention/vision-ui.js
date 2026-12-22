'use strict';

function createAttentionVision(bridge, {clock = Date.now, changed, result, remind, giveMoreTime=()=>false, lifecycle=()=>{}}) {
  if (!['visionStatus','visionStart','visionConfigure','visionStop','visionClear','visionAnalyze'].every(key => typeof bridge?.[key] === 'function')) return null;
  const form = typeof module === 'object' ? require('./vision-settings.js') : VisionSettings;
  const failures = {
    denied:'请先在系统设置中允许屏幕录制，再重新开始。',
    unconfigured:'请先应用连接配置。', invalid_config:'请核对地址、协议、模型和密钥。',
    invalid_task:'任务或步骤过长，请缩短后重试。', auth_error:'服务拒绝访问（HTTP 401 或 403）。请检查密钥和该账号的模型使用权限。',
    model_not_found:'服务商找不到所填的模型。请从当前账号的可用模型列表复制支持图像输入的完整 ID，再应用配置。',
    endpoint_not_found:'服务未找到接口或不支持该请求方法。请核对所选协议和最终请求地址中的路径。',
    rate_limited:'服务商限制了请求频率或额度。请检查配额，稍后重新开始分析。',
    request_rejected:'服务商拒绝了请求参数。请检查模型是否支持图像输入，以及协议是否匹配。',
    service_error:'服务返回错误。请核对最终请求地址、模型 ID，以及该模型是否支持图像输入。',
    invalid_response:'服务已响应，但未返回可识别的图像判断。请核对所选协议和模型。',
    unavailable:'当前无法完成截图或访问推理服务。请检查录屏权限和网络后重试。',
    inactive:'本轮屏幕分析已停止。'
  };
  const labels = {aligned:'画面与当前步骤相关',mixed:'画面中有多种活动',off_task:'画面线索可能偏离任务',uncertain:'画面信息不足以判断'};
  const trends = {progress:'看到了新进展',explore:'似乎在探索资料或思路',loop:'看起来在反复尝试'};
  let lastScene='', lastObservation=0, multiFrame=false, stepIndex=0;
  const position=task=>(task.completed?.length || 0)+(task.skipped?.length || 0);
  let active=false, busy=false, generation=0, flight=null, next=0, streak=0, model='', endpoint='', protocol='', configured=false, display='', displayId='', denied=false, message='';
  let verification, revision=0, refreshQueued=false, connectionProblem=false, permissionRequest=null;
  let memoryId=null, intervalSeconds=form.intervals[0], step='', memoryError=false;
  const state=()=>({multiFrame,memoryId,intervalSeconds,periodLabel:form.periodLabel(intervalSeconds),memoryError,verification,revision,active,busy,model,endpoint,protocol,configured,display,displayId,denied,message,connectionProblem});
  async function perform(action) {
    if (busy) return;
    const ticket=generation;
    busy=true; changed();
    try {await action(()=>ticket===generation);}
    catch {if(ticket===generation){connectionProblem=true;message='操作未完成，请重试。';}}
    finally {if(ticket===generation){busy=false;changed();}if(refreshQueued && !busy)void refreshConfig();}
  }
  function reset() {
    if(active)lifecycle('vision_stop');
    multiFrame=false;stepIndex=0;lastScene='';lastObservation=0;
    memoryId=null;intervalSeconds=form.intervals[0];step='';memoryError=false;
    generation++; active=false;busy=false;flight=null;next=0;streak=0;connectionProblem=false;message='';
  }
  function stop() {
    const shouldStop=active || busy;
    reset();
    if(shouldStop) Promise.resolve(bridge.visionStop()).catch(()=>{});
  }
  function settings(value) {
    if(Number.isSafeInteger(value.revision)){
      if(value.revision<revision)return;
      revision=value.revision;
    }
    verification=value.verification;
    configured=Boolean(value.configured);model=value.model || '';endpoint=value.endpoint || '';protocol=value.protocol || '';display=value.display || '';displayId=value.displayId || '';
  }
  const configNotice='连接配置已更改，请核对最新接收方并重新勾选同意。未应用的输入需要重新填写。';
  async function refreshConfig(){
    refreshQueued=true;
    if(busy)return;
    refreshQueued=false;
    try {
      const value=await bridge.visionStatus();
      if(busy){refreshQueued=true;return;}
      if(value.revision>revision){
        reset();settings(value);message=configNotice;changed();
      }
    }catch{
      if(busy){refreshQueued=true;return;}
      configured=false;connectionProblem=true;message='无法读取最新配置，请重新打开配置页。';changed();
    }
  }
  async function conflict(current){
    configured=false;message=configNotice;
    const value=await bridge.visionStatus();
    if(current()){settings(value);connectionProblem=!configured;message=configNotice;}
  }
  bridge.onVisionConfigChanged?.(refreshConfig);
  async function load(){
    await perform(async current=>{
      configured=false;
      const value=await bridge.visionStatus();
      if(!current())return;
      settings(value);
      connectionProblem=!configured;
      message=configured?'':failures.unconfigured;
      if(bridge.openRecordingSettings && bridge.permissionStatus){
        const permission=await bridge.permissionStatus();
        if(current())denied=permission?.status==='denied';
      }
    });
  }
  async function configure(input){
    await perform(async current=>{
      const value=await bridge.visionConfigure({...input,expectedRevision:revision});
      if(!current())return;
      if(value.status==='ok'){
        settings(value);connectionProblem=false;message='配置已应用，仅本次运行有效。';
      }else if(value.status==='config_changed')await conflict(current);
      else {connectionProblem=!configured;message=value.status==='invalid_config' ? form.fieldError(value.field) : failures[value.status] || '配置未生效，请重试。';}
    });
  }
  async function clear(){
    if(busy)return;
    stop();
    await perform(async current=>{
      const value=await bridge.visionClear({expectedRevision:revision});
      if(!current())return;
      if(value.status==='ok'){settings({...value,configured:false});message='连接配置已清除。';}
      else if(value.status==='config_changed')await conflict(current);
      else message=failures[value.status] || '清除失败。';
    });
  }
  async function start(task,consent,options={}){
    if(!consent || !configured || busy || active)return;
    await perform(async current=>{
      const approved={goal:task.goal,step:task.step,displayId,expectedRevision:revision};
      if(options.memory && Number.isSafeInteger(task.started))Object.assign(approved,{memory:true,started:task.started});
      approved.intervalSeconds=form.intervalSeconds(options);
      if(options.multiFrame===true && form.supportsSequence(approved.intervalSeconds))approved.multiFrame=true;
      let value=await bridge.visionStart(approved);
      if(!current())return;
      if(value.status==='denied' && bridge.permissionStatus && bridge.requestPermission){
        // Only the user's Start action may open the system permission dialog.
        // Other attempts can share this dialog, but each keeps its own consent.
        permissionRequest ??= bridge.requestPermission().finally(()=>{permissionRequest=null;});
        const permission=await permissionRequest;
        if(!current())return;
        // The host checks panel visibility, receiver revision and display again.
        value=permission?.status==='ok' ? await bridge.visionStart(approved) : permission;
      }
      if(!current())return;
      if(value.status==='ok'){
        memoryId=approved.started || null;
        intervalSeconds=approved.intervalSeconds;multiFrame=approved.multiFrame===true;
        lastScene='';lastObservation=0;stepIndex=position(task);
        step=task.step;memoryError=false;
        denied=false;connectionProblem=false;active=true;display=value.display || display;
        next=clock()+intervalSeconds*1000;streak=0;
        lifecycle('vision_start',{interval:intervalSeconds,multiFrame});
        message=(memoryId?'注意力回顾已开启':'单步分析已开启')+' · 收起约 '+form.periodLabel(intervalSeconds)+'后首次分析';
      }else if(value.status==='config_changed')await conflict(current);
      else if(value.status==='display_changed'){
        display=value.display;displayId=value.displayId;message='主猫所在的显示器已更改，请重新确认截图范围。';
      }else{
        denied=value.status==='denied';
        connectionProblem=!['invalid_task','panel_closed','inactive'].includes(value.status);
        message=failures[value.status] || '当前无法开始屏幕分析。';
      }
    });
  }
  async function tick(blocked,task){
    if(active && memoryId && task?.started!==memoryId){stop();changed();return;}
    if(!active || blocked || flight || clock()<next)return;
    const ticket=generation;
    const observedAt=clock(),period=intervalSeconds*1000;
    flight={};next=observedAt+period;
    if(memoryId && (task.step!==step || position(task)!==stepIndex)){
      streak=0;lastScene='';step=task.step;stepIndex=position(task);
    }
    try {
      const progress=memoryId?{started:memoryId,step,...(multiFrame?{stepIndex}:{})}:undefined;
      const value=await bridge.visionAnalyze(progress);
      if(ticket!==generation)return;
      if(value.status==='ok' && Object.hasOwn(labels,value.assessment)){
        verification='ok';
        const scene=Object.hasOwn(trends,value.scene)?value.scene:value.assessment;
        message='服务已响应 · '+(trends[scene] || labels[scene]);
        if(memoryId && value.summary)result(value.assessment,scene,observedAt,value.summary);
        else result(value.assessment,scene,observedAt);
        const threshold=scene==='off_task'?2:scene==='loop'?1:0;
        // Allow normal timer drift, but never count across a missed sample.
        if(lastScene!==scene || observedAt<=lastObservation || observedAt-lastObservation>period+30000)streak=0;
        lastScene=scene;lastObservation=observedAt;
        if(threshold){
          streak++;
          if(streak<threshold)message+=' · 1/2，再出现一次将提示核对';
          else if(streak===threshold && giveMoreTime())message+=' · 按以往的节奏，多等一次';
          else{streak=0;remind();}
        }
        if(memoryId){
          memoryError=value.memory!=='saved';
          message+=memoryError?' · 本次未能写入，请检查磁盘和目录权限。':' · 已记入注意力回顾'+(value.summary?' · '+value.summary:'（仅分类）');
        }
      }else if(value.status==='throttled'){
        // IPC jitter can put the host a few milliseconds behind the renderer.
        next=clock()+1000;
      }else if(value.status==='panel_open' || value.status==='busy'){
        next=clock()+3000;
      }else if(value.status==='inactive'){stop();message='屏幕分析已停止。';}
      else{
        result('errors');stop();verification=value.status;connectionProblem=true;denied=value.status==='denied';message=(failures[value.status] || '屏幕分析暂不可用。')+'已停止，可手动检查。';
      }
    }catch{
      if(ticket!==generation)return;
      result('errors');stop();connectionProblem=true;message='屏幕分析失败，已停止，可手动检查。';
    }finally{if(ticket===generation)flight=null;changed();}
  }
  bridge.onVisionStopped?.(()=>{
    if (!active && !busy) return;
    reset();
    message='系统已停止本轮屏幕分析。';
    changed();
  });
  return {state,stop,load,configure,clear,start,tick};
}
if(typeof module==='object')module.exports={createAttentionVision};
