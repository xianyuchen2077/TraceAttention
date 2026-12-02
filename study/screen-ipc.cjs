'use strict';
const {randomUUID}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {createAISettings}=require('./ai-settings.cjs');
const {withLocalAISettings}=require('./ai-local-config.cjs');
const {createScreenCapture,windowHandle,MAX_IMAGE}=require('./screen-capture.cjs');
const {hashGrayscale,createVisionService}=require('./screen-analysis.cjs');
const {createStudyMemory}=require('./study-memory.cjs');
const {decodeTitle}=require('./focus-watch.cjs');

const MODEL='deepseek-flash';
const TASK_COMPLETED='我将这项学习任务标为完成。';
const SESSION_ACTIONS=new Set([
  '已授权记录选定窗口的学习过程。','我暂停了这轮学习。','我继续了这轮学习。','我结束了这轮学习。',TASK_COMPLETED
]);
const SOURCE_OPTIONS={types:['window'],thumbnailSize:{width:0,height:0}};
function focusSamplerPath(app) {
  return app.isPackaged?path.join(process.resourcesPath,'app.asar.unpacked','study','focus-sampler.ps1'):
    path.join(__dirname,'focus-sampler.ps1');
}

function running(state) {
  const task=state.tasks.find(t=>t.id===state.activeTaskId);
  const round=task&&[...state.rounds].reverse().find(r=>r.taskId===task.id&&r.status==='running');
  if(!round)return null;
  const module=task.modules?.find(m=>m.id===task.currentModuleId);
  const step=task.steps.find(v=>v.id===task.currentStepId);
  return {taskId:task.id,roundId:round.id,moduleId:module?.id,stepId:step?.id,
    goal:module?.goal||task.title,step:step?.text||''};
}
function handleOf(win) {
  const bytes=win?.getNativeWindowHandle();
  if(!bytes||bytes.length<4)return null;
  return (bytes.length>=8?bytes.readBigUInt64LE():bytes.readUInt32LE()).toString();
}
function confirmForeground(scriptPath,hwnd,pageKey) {
  return new Promise(resolve=>{
    execFile('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',scriptPath,'-Once'],
      {encoding:'utf8',timeout:3500,windowsHide:true,maxBuffer:6000},(error,out)=>{
        if(error)return resolve(false);
        try {
          const raw=JSON.parse(out.trim());
          resolve(!raw.unavailable&&raw.hwnd===hwnd&&decodeTitle(raw).trim().slice(0,512)===pageKey);
        }catch{resolve(false);}
      });
  });
}
function readImage(nativeImage,image) {
  try{
    const raw=nativeImage.createFromDataURL(image);
    const {width,height}=raw.getSize();
    if(raw.isEmpty()||width<32||height<32||Math.max(width,height)>1280)return null;
    const bytes=raw.resize({width:9,height:8,quality:'good'}).toBitmap();
    if(bytes.length!==9*8*4)return null;
    const grayscale=[];
    for(let i=0;i<bytes.length;i+=4)grayscale.push(Math.round((29*bytes[i]+150*bytes[i+1]+77*bytes[i+2])/256));
    if(Math.max(...grayscale)<=8)return null;
    return {image,hash:hashGrayscale(grayscale)};
  }catch{return null;}
}
function cropImage(nativeImage,image,crop=[0,0,1,1]) {
  if(!Array.isArray(crop)||crop.length!==4||crop.some(n=>!Number.isFinite(n)||n<0||n>1)||
    crop[2]<=crop[0]||crop[3]<=crop[1])throw new Error('请重新选择要发送的画面区域。');
  if(crop[0]===0&&crop[1]===0&&crop[2]===1&&crop[3]===1)return image;
  const raw=nativeImage.createFromDataURL(image);
  const {width,height}=raw.getSize();
  const x=Math.floor(width*crop[0]),y=Math.floor(height*crop[1]);
  const w=Math.ceil(width*crop[2])-x,h=Math.ceil(height*crop[3])-y;
  if(w<16||h<16)throw new Error('选中的区域太小，请重新圈选。');
  const output='data:image/jpeg;base64,'+raw.crop({x,y,width:w,height:h}).toJPEG(76).toString('base64');
  if(output.length>MAX_IMAGE)throw new Error('选中的画面太大，请缩小范围。');
  return output;
}
function sampleEvenly(items,count) {
  if(items.length<=count)return items;
  if(count<=1)return items.slice(0,count);
  return Array.from({length:count},(_,i)=>items[Math.round(i*(items.length-1)/(count-1))]);
}
function evidenceFor(segments) {
  const useful=segments.filter(v=>v.type!=='gap'&&v.text);
  const labels={vision:'模型画面观察',capture:'已取帧但未判断',app:'应用内操作',user:'用户更正'};
  return sampleEvenly(useful,40).map(({id,text,source,round})=>({
    id,text:('['+(labels[source]||'过程片段')+'] '+text).slice(0,1200),...(round?{round}:{})
  }));
}
function taskEvidence(rounds) {
  const groups=rounds.map((round,index)=>round.segments.filter(segment=>
    segment.text&&segment.type!=='gap'&&segment.source!=='capture'&&
    !(segment.source==='app'&&segment.type==='action'&&
      (SESSION_ACTIONS.has(segment.text)||segment.text.endsWith('屏幕记录已停止。')))
  ).map(segment=>({...segment,round:index+1}))).filter(group=>group.length);
  const segments=groups.flat();
  const selected=new Set(sampleEvenly(groups,40).map(group=>group[0]));
  for(const entry of sampleEvenly(segments.filter(segment=>!selected.has(segment)),40-selected.size))selected.add(entry);
  return evidenceFor(segments.filter(segment=>selected.has(segment)));
}
function createScreenFeature({electron,dataDir,engine,windows,testMode,onActiveChange,localAIConfig,fetchImpl}) {
  const {ipcMain,nativeImage,desktopCapturer,safeStorage,session,powerMonitor}=electron;
  const root=path.join(dataDir,'study-memory');
  const memory=createStudyMemory({directory:root});
  const configPath=path.join(dataDir,'study-screen-ai.json');
  const settings=withLocalAISettings(createAISettings({secure:safeStorage,read:async()=>{
    try{return JSON.parse(await fs.readFile(configPath,'utf8'));}
    catch(error){if(error.code==='ENOENT')return null;throw error;}
  },write:async payload=>{
    const temp=configPath+'.tmp';
    await fs.writeFile(temp,JSON.stringify(payload),{encoding:'utf8',mode:0o600});
    await fs.rename(temp,configPath);
  }}),localAIConfig,{vision:true});
  const allowed=process.platform==='win32'&&!testMode;
  let locked=false;
  const summaryJobs=new Map();
  const taskJobs=new Map();
  const taskErrors=new Map();
  const panel=()=>{const win=windows.getWindows().panel;return win&&!win.isDestroyed()?win:null;};
  function send(kind,data) {
    const contents=panel()?.webContents;
    if(contents&&!contents.isDestroyed())contents.send('study:screen-event',{kind,data});
  }
  function refreshCompleted(state=engine.snapshot()) {
    for(const task of state.tasks)if(task.status==='completed')send('memory-changed',{taskId:task.id});
  }
  const vision=createVisionService({credentials:()=>testMode?{mode:'local'}:settings.credentials(),fetchImpl,timeoutMs:12_000});
  const capture=createScreenCapture({
    context:()=>{const state=engine.snapshot();return allowed&&!locked&&!state.prefs.quiet?running(state):null;},
    getSources:()=>desktopCapturer.getSources(SOURCE_OPTIONS),
    allowedSource:id=>![windows.getWindows().pet,panel()].filter(w=>w&&!w.isDestroyed()).some(w=>handleOf(w)===windowHandle(id)),
    available:()=>settings.publicState().hasKey,
    send,memory,vision,onActiveChange,confirmForeground:(hwnd,pageKey)=>confirmForeground(focusSamplerPath(electron.app),hwnd,pageKey),
    readImage:image=>readImage(nativeImage,image),cropImage:(image,crop)=>cropImage(nativeImage,image,crop),
    cooldownMs:()=>engine.snapshot().focus.cooldownSec*1000,
    onFocus:async(candidate,guard)=>{
      const state=engine.snapshot();
      if(!state.focus.enabled||state.prefs.quiet)return false;
      const result=await engine.dispatch('focus.candidate',{app:candidate.app,label:candidate.label,seconds:candidate.seconds},guard);
      return result.ok&&!result.data?.suppressed;
    }
  });
  function findRound(id){
    const entry=engine.snapshot().rounds.find(r=>r.id===id);
    if(!entry)throw new Error('找不到这轮学习。');
    return entry;
  }
  function findTask(id){
    const entry=engine.snapshot().tasks.find(t=>t.id===id);
    if(!entry)throw new Error('找不到这项学习任务。');
    return entry;
  }
  function cancelTaskSummary(id) {
    taskJobs.get(id)?.controller.abort();
    taskJobs.delete(id);
    taskErrors.delete(id);
  }
  function cancelSummaries({preserveTask=false}={}) {
    for(const controller of summaryJobs.values())controller.abort();
    if(!preserveTask)for(const id of taskJobs.keys()){
      cancelTaskSummary(id);
      send('memory-changed',{taskId:id});
    }
  }
  function canRequestSummary() {
    return !testMode&&!locked&&!engine.snapshot().prefs.quiet&&settings.publicState().hasKey;
  }
  function taskRounds(state,id) {
    const stamp=round=>new Date(round.startedAt).getTime()||0;
    return state.rounds.filter(round=>round.taskId===id).sort((a,b)=>stamp(a)-stamp(b));
  }
  function orderedRounds(id,views) {
    const byId=new Map(views.map(view=>[view.roundId,view]));
    return taskRounds(engine.snapshot(),id).flatMap(round=>{
      const view=byId.get(round.id);
      return view?[{...view,startedAt:round.startedAt,status:round.status,moduleId:round.moduleId}]:[];
    });
  }
  async function summarizeRound(id) {
    const round=findRound(id);
    if(round.status!=='ended')throw new Error('结束这轮学习后可以生成回顾。');
    if(testMode||locked||engine.snapshot().prefs.quiet)throw new Error('当前暂不可生成回顾。');
    const task=findTask(round.taskId);
    const saved=await memory.read(id);
    const segments=evidenceFor(saved.segments);
    if(!segments.length)throw new Error('本轮还没有可用于回顾的过程片段。');
    if(saved.summary)return saved;
    if(summaryJobs.has(id))throw new Error('这轮回顾正在生成。');
    const controller=new AbortController();
    summaryJobs.set(id,controller);
    try{
      const summary=await vision.summarize({goal:task.title,segments},controller.signal);
      if(controller.signal.aborted)throw new Error('回顾已取消。');
      if(!await memory.saveSummary(id,saved.revision,summary))throw new Error('过程已修改，请重新生成回顾。');
      send('memory-changed',{taskId:task.id,roundId:id});
      return memory.read(id);
    }finally{summaryJobs.delete(id);}
  }
  function summarizeTask(id) {
    const task=findTask(id);
    if(task.status!=='completed')throw new Error('完成任务后可以生成任务回顾。');
    const pending=taskJobs.get(id);
    if(pending)return pending.promise;
    const job={controller:new AbortController(),started:false};
    function isCurrent() {
      const current=engine.snapshot().tasks.find(entry=>entry.id===id);
      return taskJobs.get(id)===job&&!job.controller.signal.aborted&&current?.status==='completed'&&current.title===task.title;
    }
    const stale=()=>new Error('任务过程已修改，请重新生成回顾。');
    taskErrors.delete(id);
    job.promise=Promise.resolve().then(async()=>{
      const views=await memory.list(id);
      const stored=await memory.readTaskSummary(task,views);
      if(!isCurrent())throw stale();
      if(stored)return stored;
      const segments=taskEvidence(orderedRounds(id,views));
      if(!segments.length)throw new Error('这项任务还没有可用于回顾的过程片段。');
      if(!canRequestSummary())throw new Error('当前暂不可生成任务回顾，请检查 DeepSeek 设置。');
      job.started=true;
      send('memory-changed',{taskId:id});
      const output=await vision.summarize({goal:task.title,segments,taskReview:true},job.controller.signal);
      if(!await memory.saveTaskSummary(task,views,output,()=>isCurrent()&&canRequestSummary()))throw stale();
      return output;
    }).catch(error=>{
      if(isCurrent()&&job.started)taskErrors.set(id,safeError(error));
      throw error;
    }).finally(()=>{
      if(taskJobs.get(id)!==job)return;
      taskJobs.delete(id);
      send('memory-changed',{taskId:id});
    });
    taskJobs.set(id,job);
    return job.promise;
  }
  async function taskReview(id) {
    const task=findTask(id);
    const views=await memory.list(id);
    const rounds=orderedRounds(id,views);
    let taskSummary=null,taskSummaryStatus='inactive',taskSummaryError='';
    if(task.status==='completed'){
      taskSummary=await memory.readTaskSummary(task,views);
      if(taskSummary)taskSummaryStatus='ready';
      else if(!taskEvidence(rounds).length)taskSummaryStatus='empty';
      else if(taskJobs.get(id)?.started)taskSummaryStatus='running';
      else if(!canRequestSummary())taskSummaryStatus='unavailable';
      else if(taskErrors.has(id)){
        taskSummaryStatus='failed';taskSummaryError=taskErrors.get(id);
      }else taskSummaryStatus='pending';
    }
    return {rounds,taskSummary,taskSummaryStatus,taskSummaryError};
  }
  async function editSegment(options,remove) {
    const round=findRound(options.roundId);
    const result=remove?await memory.remove(round.id,options.segmentId):
      await memory.correct(round.id,options.segmentId,{text:options.text,relation:options.relation});
    if(result){
      cancelTaskSummary(round.taskId);
      send('memory-changed',{taskId:round.taskId,roundId:round.id});
    }
    return result;
  }
  function safeError(error) {
    if(error?.code?.startsWith('AI_'))return {
      AI_TIMEOUT:'DeepSeek 响应超时，可以重试。',AI_CANCELLED:'请求已取消。',AI_NETWORK:'暂时无法连接 DeepSeek，可以重试。',
      AI_AUTH:'DeepSeek 密钥无效或需要重新配置。',AI_KEY_MISSING:'请先设置 DeepSeek API Key。',
      AI_SETTINGS:error.message,
      AI_BALANCE:'DeepSeek 账户余额不足。',AI_RATE_LIMIT:'DeepSeek 请求过于频繁，请稍后重试。',
      AI_INVALID_RESPONSE:'DeepSeek 未返回可核对的结果。'
    }[error.code]||'本次分析未能完成，可以重试。';
    return error instanceof Error&&!error.code&&!(error instanceof TypeError)?error.message:'操作暂未完成，可以重试。';
  }
  const methods={
    status:()=>({supported:allowed,session:capture.status(),settings:settings.publicState()}),
    settings:async options=>{
      const info=await settings.save({apiKey:options.apiKey,remember:options.remember,forgetKey:options.forgetKey,mode:'deepseek',model:MODEL});
      if(!info.hasKey){capture.stop('DeepSeek 密钥已移除，屏幕记录已停止。');cancelSummaries();}
      return info;
    },
    sources:async()=>{if(!allowed)throw new Error('当前平台暂不支持单窗口记录。');return (await capture.sources()).map(({id,name})=>({id,name}));},
    prepare:options=>capture.prepare(options.id,options.consent),
    started:options=>capture.started(options.epoch),
    stop:()=>capture.stop(),
    frame:options=>capture.frame(options),
    preview:()=>capture.preview(),
    clearPreview:()=>capture.clearPreview(),
    ask:options=>capture.ask(options),
    saveHelp:async options=>{const result=await capture.saveHelp(options);send('memory-changed',{taskId:engine.snapshot().activeTaskId});return result;},
    list:async options=>{const task=findTask(options.taskId);return orderedRounds(task.id,await memory.list(task.id));},
    taskReview:options=>taskReview(options.taskId),
    summary:options=>summarizeRound(options.roundId),
    taskSummary:options=>summarizeTask(options.taskId),
    correct:options=>editSegment(options,false),
    remove:options=>editSegment(options,true),
    evidence:async options=>{
      findRound(options.roundId);
      const saved=await memory.read(options.roundId);
      const key=saved.segments.find(v=>v.id===options.segmentId)?.evidence;
      if(!key)throw new Error('这段过程没有保留截图。');
      const target=path.resolve(root,key);
      if(!target.startsWith(root+path.sep))throw new Error('无法打开证据图。');
      return 'data:image/jpeg;base64,'+(await fs.readFile(target)).toString('base64');
    }
  };

  async function init() {
    await settings.init();
    session.defaultSession.setDisplayMediaRequestHandler((request,callback)=>{
      void capture.grant(request,panel()?.webContents.mainFrame).catch(()=>null).then(callback).catch(()=>{});
    });
    ipcMain.handle('study:screen',async(event,method,payload={})=>{
      const contents=panel()?.webContents;
      if(!contents||contents!==event.sender||event.senderFrame!==contents.mainFrame)
        return {ok:false,error:'当前窗口不能操作屏幕记录。'};
      if(!Object.hasOwn(methods,method)||!payload||typeof payload!=='object'||Array.isArray(payload))
        return {ok:false,error:'屏幕记录操作格式不正确。'};
      try{return {ok:true,data:await methods[method](payload)};}
      catch(error){return {ok:false,error:safeError(error)};}
    });
    function setLocked(value) {
      locked=value;
      refreshCompleted();
    }
    powerMonitor.on('lock-screen',()=>{setLocked(true);capture.stop('系统锁屏，屏幕记录已停止。');cancelSummaries();});
    powerMonitor.on('unlock-screen',()=>setLocked(false));
    powerMonitor.on('suspend',()=>{setLocked(true);capture.stop('系统休眠，屏幕记录已停止。');cancelSummaries();});
    powerMonitor.on('resume',()=>setLocked(false));
    const bound=new WeakSet();
    function watchPanel(win) {
      if(win===panel()&&win&&!bound.has(win)){
        bound.add(win);
        win.webContents.on('render-process-gone',()=>capture.stop('学习面板已断开，屏幕记录已停止。'));
        win.webContents.on('did-start-navigation',(_event,_url,inPlace,isMainFrame)=>{
          if(!inPlace&&isMainFrame)capture.stop('学习面板已重新载入，屏幕记录已停止。');
        });
        win.on('closed',()=>capture.stop('学习面板已关闭，屏幕记录已停止。'));
      }
    }
    electron.app.on('browser-window-created',(_event,win)=>setImmediate(()=>watchPanel(win)));
  }
  async function afterDispatch(before,action,payload,result) {
    if(!result.ok)return;
    const state=result.state;
    if(state.prefs.quiet!==before.prefs.quiet){
      if(state.prefs.quiet)cancelSummaries();
      refreshCompleted(state);
    }
    const taskId=payload.taskId||state.activeTaskId||before.activeTaskId;
    if(action==='task.delete'||action==='demo.load'){
      const kept=new Set(state.tasks.map(t=>t.id));
      await Promise.all(before.tasks.filter(t=>!kept.has(t.id)).map(t=>{
        cancelTaskSummary(t.id);
        return memory.removeTask(t.id);
      }));
      return;
    }
    const task=state.tasks.find(t=>t.id===taskId);
    if(!task)return;
    const previous=before.tasks.find(t=>t.id===taskId);
    if(previous&&(previous.title!==task.title||previous.status==='completed'&&task.status!=='completed')){
      cancelTaskSummary(taskId);
      await memory.invalidateTaskSummary(taskId);
      send('memory-changed',{taskId});
    }
    const round=taskRounds(state,task.id).at(-1);
    if(!round)return;
    const labels={'round.pause':'我暂停了这轮学习。','round.end':'我结束了这轮学习。',
      'step.select':'我切换了当前学习小步。','step.complete':'我完成了一个学习小步。',
      'case.page':'我将课件翻到第 '+String(task.material?.page||'')+' 页。','demo.event':'我切换了本地学习材料。',
      'task.complete':TASK_COMPLETED};
    let text=labels[action];
    if(action==='round.start'&&before.rounds.some(r=>r.id===round.id&&r.status==='paused'))text='我继续了这轮学习。';
    if(action==='focus.respond'&&result.data?.roundId===round.id)
      text={back:'我回应了提醒：我回来了。',snooze:'我回应了提醒：这次不用。',ignore:'我关闭了这次提醒。'}[payload.response];
    if(text&&(action!=='task.complete'||previous?.status!=='completed')&&(await memory.read(round.id)).taskId===task.id){
      await memory.append({id:randomUUID(),taskId:task.id,roundId:round.id,observedAt:Date.now(),type:'action',text});
      send('memory-changed',{taskId:task.id,roundId:round.id});
    }
    for(const ended of state.rounds.filter(r=>r.status==='ended'&&before.rounds.some(old=>old.id===r.id&&old.status!=='ended'))){
      if(!canRequestSummary()||!(await memory.read(ended.id)).taskId)continue;
      void summarizeRound(ended.id).catch(()=>send('memory-changed',{taskId:ended.taskId,roundId:ended.id}));
    }
    if(action==='task.complete'&&previous?.status!=='completed'&&canRequestSummary()&&
        engine.snapshot().tasks.some(entry=>entry.id===taskId&&entry.status==='completed')){
      void summarizeTask(taskId).catch(()=>{});
    }
  }
  return {capture,init,afterDispatch,cancelSummaries};
}
module.exports={createScreenFeature,focusSamplerPath};
