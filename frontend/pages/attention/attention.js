'use strict';

const M = AttentionSession;
const bridge = window.traceattention;
const view = document.querySelector('#view');
const notice = document.querySelector('#notice');
const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const E = escapeHTML;
const button = (action, label, primary = false) => `<button type="button" data-action="${action}" class="${primary ? 'primary' : ''}">${label}</button>`;
const field = (id, label, value = '', multi = false) => `<label>${label}${multi ? `<textarea id="${id}">${E(value)}</textarea>` : `<input id="${id}" value="${E(value)}">`}</label>`;
const val = id => document.getElementById(id)?.value ?? '';
const hero = (section, title, note = '') => `<div class="hero"><span class="eyebrow">${section}</span><h1>${E(title)}</h1><p class="muted">${E(note)}</p></div>`;
const card = (title, body) => `<section class="card"><h2>${title}</h2>${body}</section>`;
let saved;
try { saved = M.read(localStorage); } catch { saved = {active:null,recent:[],anchor:null,reports:[]}; notice.textContent = '无法读取本机记录。'; }
let screen = 'inbox', session = null, draft = null, interval = 0, due = 0, sampling = false;
let epoch = 0, pending = false, last = null, statusText = '关闭', previousExternal = null, switchSeen = false;
let visualNode=-1, reminder=null, candidate=null, cooldown=0, lastRead=0, readingKind='', petStatus='', requesting=false;
let hostTickEnabled=null, distractedUntil=0;
let retryOnReturn=false, passiveCheck=null;
let testSession=null;
function showTestState({active,failed}){
  testSession=active;
  const bar=document.getElementById('test-recording');
  bar.hidden=!active && !failed;
  bar.toggleAttribute('data-failed',Boolean(failed));
  bar.textContent=failed?'日志写入异常，请查看数据中心':active?'● 测试记录中 · '+active.participant:'';
}
if(bridge?.researchState){
  let received=false;
  bridge.onResearchState(state=>{received=true;showTestState(state);});
  bridge.researchState().then(state=>{if(!received)showTestState(state);}).catch(()=>{});
}
function logUsage(event,extra={}){
  if(!testSession)return;
  const context=session?{round:session.started,mode:session.mode,completed:session.completed.length,skipped:session.skipped.length}:{};
  bridge.researchEvent(testSession.id,{event,...context,...extra});
}
const vision = typeof createAttentionVision === 'function' ? createAttentionVision(bridge,{
  lifecycle:logUsage,
  changed(){
    if(screen==='work' && (workPage==='vision' || workPage==='rhythm')) render();
    else {
      const controls=document.getElementById('vision-controls');
      if(controls)controls.innerHTML=visionControls();
      syncPet();
    }
  },
  result(kind,scene,observedAt,summary){
    if(!session)return;
    const state=vision.state();
    logUsage(kind==='errors'?'vision_error':'observation',{
      assessment:kind,scene,reference:observedAt,interval:state.intervalSeconds,multiFrame:state.multiFrame,
      journal:Boolean(state.memoryId),summary:testSession?.summaries?summary:undefined
    });
    const counts=session.vision ??= {samples:0,aligned:0,mixed:0,off_task:0,uncertain:0,errors:0};
    if(kind!=='errors'){
      counts.samples++;
      M.rhythm.observe(session,scene,observedAt);
    }
    counts[kind]++;
  },
  giveMoreTime(){return session && M.rhythm.giveMoreTime(session.rhythm,saved.reports);},
  remind(){if(!reminder && Date.now()>=cooldown)issueReminder('visual');}
}) : null;
// The inbox holds only a session ID. Read the reviewed plan from disk each time.
async function showReviewPlan(){
  const box=document.getElementById('pending-review');
  if(!box || !bridge?.memoryRead)return;
  box.hidden=true;
  try{
    const started=Number(localStorage.getItem(M.reviewPlanKey));
    if(!started)return;
    const doc=await bridge.memoryRead(started);
    if(box!==document.getElementById('pending-review') || Number(localStorage.getItem(M.reviewPlanKey))!==started)return;
    if(!doc.savedReview || doc.savedReview.stale)return;
    box.innerHTML='<small>下次行动 · '+E(doc.goal)+'</small><p>'+E(doc.savedReview.steps[0])+'</p>'+
      buttons(button('use-review','查看行动方案'),button('dismiss-review','从首页移除'));
    box.hidden=false;
  }catch{ /* Missing journals must not block starting other tasks. */ }
}
window.addEventListener?.('storage',event=>{
  if(screen==='inbox' && event.key===M.reviewPlanKey)void showReviewPlan();
});
async function showStudyHint(){
  const box=document.getElementById('study-hint');
  if(!box || !bridge?.memoryRead || !session || vision?.state().active)return;
  const id=session.started;
  try{
    const doc=await bridge.memoryRead(id);
    if(session?.started!==id || box!==document.getElementById('study-hint'))return;
    const entry=doc.entries?.findLast(item=>item.summary);
    if(entry){
      box.hidden=false;
      if(screen==='end' && doc.review){
        const review=doc.savedReview && !doc.savedReview.stale?doc.savedReview:doc.review;
        box.textContent='本轮概览 · '+review.overview+(review.question?'\n成果与收获 · '+review.question:'')+
          '\n在「更多设置 → 注意力回顾」查看复盘和下次行动方案。';
      }else box.textContent='最近的任务线索 · '+entry.at.slice(11,19)+' · '+entry.summary;
    }
  }catch{ /* The task itself stays available when the Markdown file is missing. */ }
}
function visionControls(){
  if(!vision)return '';
  const state=vision.state();
  return buttons(button('complete','完成这步',true),
    button(state.active?'vision-stop':'vision-open',state.active?'停止屏幕分析':'AI 屏幕分析'))+
    (state.active?'<small>'+E(state.display)+' · 每 '+state.periodLabel+' · '+(state.multiFrame?'连续画面':'单张画面')+' · '+(state.memoryId?'本轮记入 Markdown':'仅当前步骤')+' · 收起后分析</small>':'')+
    (state.message?'<small role="status" class="'+(state.memoryError?'note':'')+'">'+E(state.message)+'</small>':'');
}
function rhythmPage(){
  const nodes=session.rhythm;
  const active=vision.state().active;
  const head='<div class="rhythm-head"><h1>我的节奏</h1>'+button('work-current','‹ 当前一步')+'</div>';
  if(!nodes.length)return head+'<p>第一次画面判断是起点。之后，只有 AI 的判断变化时才会出现新节点。</p>'+
    (active?'<p class="muted">收起任务卡和更多设置后，等待首次分析。</p>':button('vision-open','屏幕分析'));
  return head+RhythmChart.hint(nodes,saved.reports)+RhythmChart.chart(nodes,true)+
    '<small>标记可选，随返回点或回顾保存在本机。'+
    (active?'收起任务卡和更多设置后继续分析。':'屏幕分析已停止。')+'</small>';
}
function captureConsent(scope,seconds,multi,memory){
  const frames=multi?'1 至 4':'1';
  const source=scope?.count>1?'覆盖全部 '+scope.count+' 块屏的合成图':'整屏截图';
  return (memory?'同意本轮':'同意仅当前步骤')+'每 '+VisionSettings.periodLabel(seconds)+'发送 '+frames+' 张'+source+'和任务文字'+
    (memory?'，在本机保存注意力回顾':'，不写入注意力回顾');
}
function visionPage(){
  const state=vision.state();
  const scopes=state.displayOptions || [];
  const range=scopes.length>1?'<label>截图范围<select id="vision-display">'+
    scopes.map(s=>'<option value="'+E(s.id)+'"'+(s.id===state.displayId?' selected':'')+'>'+E(s.label)+'</option>').join('')+
    '</select></label><small>全部显示器会合成一张图。请先移开各屏的敏感信息。插拔显示器后请重新确认。</small>':
    '<p>截图范围：'+E(state.display || '未识别到显示器')+'</p>';
  let receiver='';
  try{receiver=new URL(state.endpoint).host;}catch{}
  return mini('屏幕分析',
    (state.configured?'<p class="note" role="status">'+E(VisionSettings.verificationText(state.verification))+'</p>':'')+
    '<p>定时发送所选屏幕的完整画面、目标和当前步骤。打开任务卡或更多设置时暂停。</p>'+
    '<details><summary>提醒规则与文件保存</summary><p>连续两次可能无关或出现反复尝试时会核对。相似的历史标记可能让小猫多等一次。节点随返回点或回顾保存在本机。开启注意力回顾后，核对和推进步骤时暂停，回到执行并收起窗口后继续。休息、结束、修改目标、锁屏或退出会停止分析。</p><p>注意力回顾含时间、目标、步骤、判断和摘要。在「更多设置 → 注意力回顾」读档，跳过回顾仍保留文件。截图只在内存暂存。</p></details>'+
    '<fieldset class="vision-fields"'+(state.busy?' disabled':'')+'>'+
    (state.configured?'<p>接收方：<strong>'+E(receiver)+'</strong><br>模型：'+E(state.model)+'</p>'+range+
      '<label class="vision-period">分析间隔<select id="vision-period">'+VisionSettings.intervals.map(n=>'<option value="'+n+'">每 '+VisionSettings.periodLabel(n)+'</option>').join('')+'</select></label>'+
      '<label class="check"><input id="vision-multi" type="checkbox">比较连续画面（10 秒或 1 分钟）</label>'+
      '<small>同一步骤会重发最多 3 张旧图，可能增加费用。换步后不复用。</small>'+
      '<label class="check"><input id="vision-memory" type="checkbox" checked>本轮持续保存注意力回顾</label>'+
      '<small>摘要存为本地明文 Markdown。配置 API 后打开新复盘，会自动发送最多 20 条摘要及编号，可能产生费用。关闭保存后只分析当前一步。测试日志由数据中心单独控制。</small>'+
      '<label class="check vision-scope"><input id="vision-consent" type="checkbox"><span id="vision-scope">'+captureConsent(scopes.find(s=>s.id===state.displayId),10,false,true)+'</span></label>'+
      button('vision-start','开始分析并收起',true):button('open-api','前往 API 设置'))+
    '</fieldset>'+(state.denied && bridge.openRecordingSettings?button('vision-recording-settings','打开录屏设置'):'')+buttons(button('work-current','返回'))+'<p role="status">'+E(state.message)+'</p>');

}

function startReads(){
  previousExternal=null;candidate=null;switchSeen=false;last=null;
  lastRead=0;readingKind='';sampling=true;statusText='等待首次采样';
}

async function refreshPermissionOnReturn(){
  if (!retryOnReturn || requesting || passiveCheck!==null || screen!=='work' ||
      document.visibilityState==='hidden' || !document.hasFocus() || !bridge?.permissionStatus) return;
  const ticket=epoch;
  passiveCheck=ticket;
  try {
    const result=await bridge.permissionStatus();
    if (ticket!==epoch || !retryOnReturn || requesting || screen!=='work') return;
    if (result?.status==='ok') {
      retryOnReturn=false;startReads();render();await poll();
    } else {
      statusText=result?.status==='pending'?'等待系统确认授权':
        result?.status==='denied'?'权限未授予':'权限状态暂不可用';
      render();
    }
  } catch { /* Manual retry remains available when a passive read fails. */ }
  finally {if(passiveCheck===ticket)passiveCheck=null;}
}
window.addEventListener?.('focus', refreshPermissionOnReturn);
document.addEventListener('visibilitychange', refreshPermissionOnReturn);
const detectionLabels = {idle:'等待任务',off:'检测关闭',waiting:'等待读取',sampling:'检测中',denied:'未获授权',unavailable:'检测不可用',paused:'已暂停'};
function detectionState() {
  return session && screen!=='work' ? 'paused' : !session && saved.anchor ? 'paused'
    : !session ? 'idle' : requesting ? 'waiting' : sampling ? (lastRead?'sampling':'waiting')
    : statusText==='等待系统确认授权'?'waiting':statusText.includes('权限未授予')?'denied': /无法采样|不可用/.test(statusText)?'unavailable':'off';
}
function syncPet() {
  const visual=vision?.state();
  const distracted=screen==='work' && distractedUntil>Date.now();
  const needsTick=Boolean(session && screen==='work' && (sampling || due || visual?.active || distracted));
  if(needsTick!==hostTickEnabled){
    hostTickEnabled=needsTick;
    Promise.resolve(bridge?.setTickEnabled?.(needsTick)).catch(()=>{hostTickEnabled=null;});
  }
  const state = detectionState();
  const payload={state,reminder:Boolean(reminder),reminderReason:['timed','activity','visual'].includes(reminder)?reminder:null};
  if(visual?.active){
    payload.visionActive=true;
    if(session?.rhythm.length)payload.trail=session.rhythm.slice(-5).map(node=>node.scene);
  }
  if(distracted)payload.reaction='distracted';
  else if(screen==='work' && visual?.connectionProblem)payload.reaction='disconnected';
  const key=JSON.stringify(payload);
  if(key!==petStatus) {petStatus=key;Promise.resolve(bridge?.publishStatus?.(payload)).catch(()=>{petStatus='';});}
}
function setupStatus(enabled,sustained) {
  if(!enabled)return '窗口检测已关闭';
  return sustained?'默认开启':'切换提醒已关闭';
}
function setupChoice(){
  return {enabled:Boolean(document.getElementById('enable-sampling')?.checked),
    sustained:Boolean(document.getElementById('sustained')?.checked),minutes:Number(val('frequency'))};
}
function scheduleControls(minutes, sustained) {
  return `<label>定时提醒<select id="frequency">${[0,1,5,15,30].map(n=>`<option value="${n}" ${n===minutes?'selected':''}>${n?'每 '+n+' 分钟':'仅手动'}</option>`).join('')}</select></label>
    <label class="check"><input id="sustained" type="checkbox" ${sustained?'checked':''}>检测开启时，切换后停留 1 分钟提醒</label>`;
}
function issueReminder(reason) {
  if(reminder || !session || screen!=='work')return;
  if(reason==='activity' && candidate?.origin && bridge?.lockSwitchOrigin){
    const origin=candidate.origin;
    reminderOrigin=origin;
    Promise.resolve(bridge.lockSwitchOrigin(origin.token)).then(result=>{
      if(reminderOrigin===origin && result?.status!=='ok'){
        reminderOrigin=null;if(screen==='check')render();
      }
    }).catch(()=>{if(reminderOrigin===origin){reminderOrigin=null;if(screen==='check')render();}});
  }
  reminder=reason;M.recordReminder(session,reason);due=0;candidate=null;
  logUsage('reminder',{reason,reference:session.reminderLog.at(-1).triggeredAt,scene:reason==='visual'?session.rhythm.at(-1)?.scene:undefined});
  visualNode=session.reminderLog.at(-1)?.rhythmIndex ?? -1;
  syncPet();refreshSummary();
  const banner=document.getElementById('pending-check');
  if(banner)banner.hidden=false;
}
function refreshSummary() {
  const el=document.getElementById('live-summary');
  if(!el || !session)return;
  const state = detectionState();
  const time = date => new Date(date).toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit'});
  const next = reminder ? '有待检查提醒' : due ? '下次 ' + time(due) + ' 提醒' : '仅手动检查';
  const recent = lastRead ? time(lastRead) + ' · ' + readingKind : '尚无读数';
  el.innerHTML = `<span class="status-row"><strong class="detector" data-state="${state}">窗口${detectionLabels[state]}</strong><span>${next}</span></span><small>窗口读取 · ${E(recent)}（${session.activity.valid}/${session.activity.attempts} 次有效）</small>`;
}
let recallDraft = '', reveal = false, lastPoll = 0;
function store(change) { saved = M.write(localStorage, change); }
let targetApp='', targetToken=null, reminderOrigin=null;
function releaseOrigin(origin){
  if(origin)Promise.resolve(bridge?.clearSwitchOrigin?.(origin.token)).catch(()=>{});
}
function clearTarget(){
  targetApp='';targetToken=null;reminderOrigin=null;
  Promise.resolve(bridge?.clearTarget?.()).catch(()=>{});
}
function keepTask(){
  const active=M.activeTask(session);
  if(JSON.stringify(active)!==JSON.stringify(saved.active)){
    try{store({active});}catch{notice.textContent='本机未能保存续接点，本轮仍可继续。';}
  }
}
function goto(next) {
  const journal=vision?.state().memoryId;
  const inRound=journal && journal===session?.started && ['work','complete','choose-change','check','custom-check','help'].includes(next);
  if(!inRound && ((screen==='work' && next!=='work') || journal))vision?.stop();
  if(next!=='work')distractedUntil=0;
  if(next==='pause')clearTarget();
  retryOnReturn=false;
  passiveCheck=null;
  requesting=false;
  candidate=null;
  screen=next;
  if(next==='work'){workPage='current';keepTask();}
  epoch++;
  notice.textContent='';
  due=next==='work' && interval ? Date.now()+interval*60000 : 0;
  render();
}
function resetLive() {
  reviewDraft=null;anchorDraft=null;stepDraft='';beforeFinish=null;
  distractedUntil=0;
  vision?.stop();
  clearTarget();
  sampling=false;reminder=null;visualNode=-1;candidate=null;cooldown=0;
  lastRead=0;readingKind='';requesting=false;epoch++;
  previousExternal=null;switchSeen=false;last=null;statusText='关闭';
  interval=0;due=0;lastPoll=0;
}
function reminderHistory(record) {
  const entries=record.reminderLog || [];
  const time=t=>new Date(t).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  return entries.length ? '<ol class="reminder-log">'+entries.map(entry=>
    `<li>${time(entry.triggeredAt)} · ${entry.reason==='timed'?'定时提醒':entry.reason==='visual'?'屏幕分析核对':'持续切换线索'}<br><small>${entry.answeredAt==null?'未回应':time(entry.answeredAt)+' · '+E(entry.response || '已处理')}</small></li>`
  ).join('')+'</ol>' : '<p>暂无逐条提醒记录。</p>';
}
function evidence(record) {
  const a=record.activity;
  return (a ? `<p>实际采样 · ${a.valid} 次取得读数 / ${a.attempts} 次尝试，外部窗口切换 ${a.switches} 次，工作台读数 ${a.workbench} 次。</p>` : '')+
    `<p>提醒 · 定时 ${record.reminders?.timed||0} 次，持续活动 ${record.reminders?.activity||0} 次${record.reminders?.visual?'，屏幕分析 '+record.reminders.visual+' 次':''}，已回应 ${record.reminders?.answered||0} 次。</p><details><summary>提醒记录</summary>${reminderHistory(record)}</details>${record.pauseNote?`<p>上次离开前 · ${E(record.pauseNote)}</p>`:""}<p>已跳过 · ${E(record.skipped?.join('、') || '无')}</p><p>自选保存的检查 · ${E(record.checks?.join('、') || '无')}</p><p>成功线索 · ${E(record.success || '未填写')}</p><p>暂存旁支 · ${E(record.branches?.join('、') || '无')}</p>`;
}
function stepList(items) {
  return '<ol class="step-list">'+items.map(t=>'<li>'+E(t)+'</li>').join('')+'</ol>';
}
function recap(record) {
  const left=record.remaining || M.remaining(record);
  const v=record.vision;
  return '<div class="totals"><b>已完成 '+record.completed.length+'</b><b>跳过 '+record.skipped.length+'</b><b>待做 '+left.length+'</b></div>'+
    (record.completed.length?'<p>最近完成 · '+E(record.completed.at(-1))+'</p>':'')+
    (left.length?'<p>待做 · '+E(left.join(' → '))+'</p>':'<p>本轮没有待做步骤。</p>')+
    (record.changes?.length?'<details><summary>计划变更 · '+record.changes.length+' 次</summary>'+stepList(record.changes)+'</details>':'')+
    (v && (v.samples || v.errors)?'<p>AI 画面线索 · 相关 '+v.aligned+'，多种活动 '+v.mixed+'，可能偏离 '+v.off_task+'，不确定 '+v.uncertain+'，失败 '+v.errors+'。仅供核对。</p>':'')+
    (record.checks?.length?'<p>我的核对 · '+E(record.checks.join('、'))+'</p>':'');
}
let anchorDraft=null, stepDraft='', endAfterChoice=false, reviewDraft=null;
function requestAnchor(choice) {
  const {source,previous,next}=anchorDraft;
  if(!next.trim())throw Error('请写下回来时要做的第一步。');
  if(choice===undefined && M.anchorMatches(session,next).length){goto('match-anchor');return;}
  const proposed=M.anchor(session,previous,next,Date.now(),choice);
  if(source==='pause' && saved.anchor && saved.anchor.started!==session.started){
    anchorDraft.proposed=proposed;goto('confirm-anchor');return;
  }
  if(source==='pause'){savePause(proposed);return;}
  if(saved.active && saved.active.started!==session.started &&
    !window.confirm('用「'+session.goal+'」替换进行中的「'+saved.active.goal+'」？当前任务未保存的进展会丢失。'))return;
  store({anchor:proposed,active:M.activeTask(proposed)});
  session=proposed;anchorDraft=null;interval=session.settings.minutes;
  logUsage('task_resume');
  const latest=session.reminderLog.at(-1);
  reminder=latest?.answeredAt===null?latest.reason:null;
  visualNode=reminder==='visual'?(latest.rhythmIndex ?? session.rhythm.length-1):-1;
  goto('work');
}
function savePause(proposed) {
  const change={active:null,anchor:proposed};
  if(saved.anchor && saved.anchor.started!==session.started)change.backup=saved.anchor;
  store(change);logUsage('task_pause');session=null;anchorDraft=null;resetLive();goto('inbox');
}
function advance(next,intent) {
  const advanced=M.completeStep(session,next,skipCount,intent,endAfterChoice);
  beforeFinish=endAfterChoice?session:null;
  session=advanced;stepDraft='';
  logUsage('step_done');
  goto(endAfterChoice?'end':'work');
}
let workPage='current', skipCount=0, beforeFinish=null;
function mini(title, body, kicker='') {
  return (kicker ? '<small class="kicker">'+E(kicker)+'</small>' : '')+'<h1>'+E(title)+'</h1>'+body;
}
const buttons=(...children)=>'<div class="actions">'+children.join('')+'</div>';
const keepResponse='<label class="check"><input type="checkbox" id="keep-check" checked>把这次回应加入本轮回顾</label>';
function toggleCustomCheck(open){
  const keep=document.getElementById('keep-check')?.checked;
  goto(open?'custom-check':'check');
  const checkbox=document.getElementById('keep-check');
  if(checkbox)checkbox.checked=Boolean(keep);
  if(open)document.getElementById('custom-response')?.focus();
  else view.querySelector?.('[data-action="custom-check"]')?.focus();
}
function workMenu(mode) {
  function item(action,label,hint,path) {
    const icon='<svg aria-hidden="true" viewBox="0 0 24 24"><path d="'+path+'"/></svg>';
    return '<div class="menu-item"><button type="button" data-action="'+action+'" aria-describedby="tip-'+action+'">'+
      icon+label+'</button><span id="tip-'+action+'" role="tooltip">'+hint+'</span></div>';
  }
  const group=(id,title,...items)=>'<section aria-labelledby="group-'+id+'"><h2 id="group-'+id+'">'+title+
    '</h2><div class="menu-row">'+items.join('')+'</div></section>';
  const extra=mode==='recall'
    ?item('recall','自由回忆','先凭记忆写下内容，再查看线索。','M9 18h6m-5 3h4M8 15c0-3-3-3-3-7a7 7 0 0 1 14 0c0 4-3 4-3 7Z')
    :mode==='deliver'
      ?item('work-progress','记录进展','写下这一轮已经完成的成果。','M4 20V9m7 11V4m7 16v-7')
      :'';
  return '<div class="work-menu"><div class="menu-heading"><h1>更多操作</h1>'+
    item('work-current','返回任务','回到当前步骤，继续本轮任务。','M20 12H4m7-7-7 7 7 7')+'</div>'+
    group('task','任务工具',
      item('edit','修改目标','调整任务模式、目标或当前步骤。','M13 5H4v15h15v-9M10 14l1-4 8-8 3 3-8 8Z'),
      item('work-branches','暂存想法','记下临时想法，稍后取回。','M4 3h16v12l-6 6H4ZM14 21v-6h6M8 8h8m-8 4h4'),extra)+
    group('attention','检测与提醒',
      item('work-samples','窗口活动','开关窗口检测，查看切换次数。','M2 4h20v16H2ZM2 9h20M6 6.5h.3m3.7 0h.3'),
      item('work-timer','提醒设置','设置定时提醒或窗口切换提醒。','M4 17h16l-2-4V9a6 6 0 0 0-12 0v4ZM10 20q2 3 4 0M12 3V1'),
      item('work-history','提醒记录','查看本轮提醒和你的回应。','M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v6l4 2'))+
    group('session','暂停与结束',
      item('pause','休息 / 切换','记下停在哪一步，保存后再离开。','M8 5v14M16 5v14'),
      item('end','结束并回顾','核对完成情况，再决定是否保存回顾。','M5 22V3m0 1q4-3 8 0t8 0v10q-4 3-8 0t-8 0'))+
    '</div>';
}
document.addEventListener('keydown',event=>{
  if(event.key==='Escape' && !event.isComposing){
    if(screen==='custom-check'){event.preventDefault();toggleCustomCheck(false);return;}
    for(const item of view.querySelectorAll('.menu-item:hover, .menu-item:focus-within'))item.dataset.dismissed='true';
  }
});
for(const type of ['pointerover','focusin']){
  document.addEventListener(type,event=>{
    const item=event.target.closest('.menu-item');
    if(item && !item.contains(event.relatedTarget))delete item.dataset.dismissed;
  });
}
function render() {
  view.scrollTop=0; syncPet();
  if (screen === 'inbox') {
    const active=saved.active, paused=saved.anchor && saved.anchor.started!==active?.started;
    view.innerHTML=mini(active?'接着上次做？':'现在想做什么？',
      (active?`<p><strong>${E(active.goal)}</strong> · ${E(active.step)}</p>${button('resume-active','继续当前步骤',true)}`:'')+
      (paused?'<div class="resume-card"><small>已暂存 · '+E(saved.anchor.goal)+'</small><p>'+E(saved.anchor.step)+'</p>'+button('load','续接上次',!active)+'</div>':'')+
      (saved.backup && !active?'<details><summary>上一个返回点 · '+E(saved.backup.goal)+'</summary><p>'+E(saved.backup.step)+'</p>'+button('restore-backup',paused?'交换两个返回点':'恢复返回点')+'</details>':'')+
      '<div class="resume-card" id="pending-review" hidden></div>'+
      '<label>选个任务<select id="quick-task"><option value="">从模板开始…</option>'+
      [ ['最近任务 · 复用为新一轮',M.recentTasks(saved)], ['常用任务',M.starters] ].map(([name,tasks],group)=>
        tasks.length?`<optgroup label="${name}">${tasks.map((t,i)=>`<option value="${group}-${i}" data-goal="${E(t.goal)}">${E(t.goal)}${group?'':' · '+M.modes[t.mode].name+' · '+E(t.step)}</option>`).join('')}</optgroup>`:'').join('')+'</select></label>'+
      field('raw','或写下任务，每行一件','',true)+buttons(button('plan','下一步',!active && !paused),assistButton())+
      '<details><summary>第一次使用？</summary><p>选一个任务即可开始。小猫提醒时，点击它就能找回眼前这一步。当前任务和最近使用的步骤保存在本机。</p></details>');
    void showReviewPlan();
  } else if (screen === 'reports') {
    view.innerHTML=mini('本机报告',button('home','‹ 返回')+(saved.reports.map(r=>`<details><summary>${E(r.goal)} · ${E(new Date(r.saved).toLocaleDateString())}</summary><p>${E(r.mode)} · ${E(r.progress || '未填写进展')}</p><p>已完成 · ${E(r.completed?.join("、") || "未标记")}</p><p>自由回忆 · ${E(r.recall || "未保存")}</p><p>自述活动线索 · ${E(r.corrections?.join("、") || "未添加")}</p>${r.remaining?recap(r):""}${evidence(r)}<p>${E(r.notes)}</p><p>${E(r.followup)}</p></details>`).join('') || '<p>还没有保存的回顾。</p>'));
  } else if (screen==='groups') {
    view.innerHTML=mini('怎样整理这些条目？',buttons(button('suggest','建议分组'),button('reject','手动重置'))+
      draft.items.map((x,i)=>`<div class="row"><span>${E(x.raw)}</span><select aria-label="第 ${i+1} 项分组" data-group="${i}">${M.groups.map(g=>`<option ${x.group===g?'selected':''}>${g}</option>`).join('')}</select></div>`).join('')+button('choose-mode','继续',true));
  } else if (screen==='mode') {
    view.innerHTML=mini('这次要怎样工作？',Object.entries(M.modes).map(([key,m])=>`<button class="mode" data-mode="${key}" aria-pressed="${draft.mode===key}">${m.name}<small>${E(m.note)}</small></button>`).join(''));
  } else if (screen==='goal') {
    view.innerHTML=mini('这次想做到什么？',field('goal','本轮目标',draft.goal)+buttons(button('choose-step','下一步',true),assistButton(),button('choose-mode','‹ 换模式')),M.modes[draft.mode].name);
  } else if(screen==='assist-plan'){
    view.innerHTML=mini('AI辅助设计',
      '<label>描述任务、时间和要求<textarea id="plan-description" maxlength="2000" placeholder="例如，45 分钟复习自动控制第 15 讲，并完成作业第二题。">'+E(assistantPlan.text)+'</textarea></label>'+
      buttons(button('generate-plan','生成计划',true),button('cancel-plan','返回'))+
      '<small role="status" id="plan-status">只发送上方文字，生成后可编辑。</small>');
  } else if (screen==='plan') {
    view.innerHTML=planEditor();
  } else if(screen==='setup') {
    const {enabled,sustained,minutes}=draft.detection ?? {enabled:true,sustained:true,minutes:0};
    view.innerHTML=mini('准备开始',`<p class="note setup-preview"><strong>${E(draft.goal)}</strong><span>第一步 · ${E(draft.step)}${draft.queue?.length?'（共 '+(1+draft.queue.length)+' 步）':''}</span></p>`+
      buttons(button('start','开始执行',true),button('return-plan','编辑步骤'),assistButton(),button('home','重选任务'))+
      '<details><summary>查看完整计划</summary>'+stepList([draft.step,...(draft.queue || [])])+'</details>'+
      '<details><summary>检测与提醒 · <span id="setup-status">'+setupStatus(enabled,sustained)+'</span></summary>'+
      '<label class="check"><input id="enable-sampling" type="checkbox"'+(enabled?' checked':'')+'>授权读取前台应用及窗口标题</label>'+scheduleControls(minutes,sustained)+
      '<p>执行期间约每 10 秒读取。窗口标题仅暂留内存；任务步骤自动保存在本机；统计和自述仅在保存返回点或报告时写入。</p></details>');
  } else if (screen === 'work') {
    const more=button('work-menu','更多操作');
    const back=button('work-current','‹ 当前一步');
    if(workPage==='current'){
      view.innerHTML=mini(session.goal,`<section class="focus"><div class="focus-title"><small>第 ${session.completed.length+session.skipped.length+1} / ${session.completed.length+session.skipped.length+1+session.queue.length} 步</small>${vision?button('work-rhythm','我的节奏 ›'):''}</div><h2>${E(session.step)}</h2>${session.queue[0]?'<small class="preview">接下来 · '+E(session.queue[0])+'</small>':''}${session.pauseNote && session.pauseNote===session.previous?'<small class="preview">离开前 · '+E(session.pauseNote)+'</small>':''}${session.success?'<small>成功线索 · '+E(session.success)+'</small>':''}</section>`+(session.undoStep?button('undo-step','撤销'+(session.undoStep.intent==='insert'?'插入':'替换')+'，恢复「'+E(session.undoStep.original)+'」'):'')+
        (vision?'<div id="vision-controls">'+visionControls()+'</div>':buttons(button('complete','完成这步',true)))+
        buttons(button('check','检查'),more,button('sampling',sampling?'关闭窗口检测':'窗口检测'))+
        '<p id="study-hint" class="study-hint" hidden></p><p id="live-summary"></p>',M.modes[session.mode].name);
      refreshSummary();
    } else if(workPage==='rhythm' && vision){
      view.innerHTML=rhythmPage();
    } else if(workPage==='vision' && vision){
      view.innerHTML=visionPage();
    } else if(workPage==='menu'){
      view.innerHTML=workMenu(session.mode);
    } else if(workPage==='branches'){
      view.innerHTML=mini('暂存想法',field('branch','想到什么？')+buttons(button('park','暂存',true),back)+session.branches.map((b,i)=>`<div class="row"><span>${E(b)}</span><button data-branch="${i}">取回</button></div>`).join(''));
    } else if(workPage==='history'){
      view.innerHTML=mini('本轮提醒记录',back+reminderHistory(session));
    } else if(workPage==='timer'){
      view.innerHTML=mini('提醒设置',scheduleControls(interval,session.settings.sustained)+back);
    } else if(workPage==='progress'){
      view.innerHTML=mini('记录进展',field('progress','目前已产出什么？',session.progress)+buttons(button('progress','更新进展',true),back));
    } else if(workPage==='samples'){
      view.innerHTML=mini('窗口活动',buttons(button('sampling',sampling?'关闭窗口检测':'开启窗口检测',true),back)+'<p>约每 10 秒读取前台应用和窗口标题。</p><div id="samples"></div>');renderSamples();
    }
  } else if(screen==='custom-check'){
    view.innerHTML=mini('自定义回应',
      '<label for="custom-response" class="response-label">你刚才在做什么？<small id="response-length">0 / 120</small></label>'+
      '<textarea id="custom-response" maxlength="120" placeholder="例如，正在和同学核对课件里的例题。" aria-describedby="response-hint"></textarea>'+
      keepResponse+'<small id="response-hint">未勾选时，不保存这段文字。</small>'+
      buttons(button('custom','确认并继续',true),button('cancel-custom','取消')));
  } else if (screen === 'check' || screen === 'help') {
    // In journal mode later observations may arrive while a reminder is pending.
    const nodes=reminder==='visual'?session.rhythm.slice(0,visualNode+1):[];
    const looping=nodes.at(-1)?.scene==='loop';
    const hint=nodes.length?RhythmChart.hint(nodes,saved.reports):'';
    view.innerHTML = hero('注意力检查',screen==='help'?'把下一步变小一点':looping?'好像试了几次，要换个思路吗？':reminder==='visual'?'刚才这段时间，你在做什么？':reminder==='activity'?'切换后停留了一会儿，仍与目标有关吗？':'现在的活动和目标有什么关系？',session.goal+' · 当前步骤：'+session.step)+hint+card(screen==='help'?'可编辑建议':'由你决定',
      screen==='help' ? field('suggestion','试试这个起点','先花两分钟开始：'+session.step)+button('apply-help','采用这一步',true)+button('back','拒绝 / 稍后') :
      (reminder==='visual'?'<p>'+(looping?'画面出现反复尝试的线索。':'连续两次画面可能偏离当前步骤。查资料也可能触发，请按实际情况核对。')+(vision?.state().memoryId?'核对时暂停，收起后继续记录。':'屏幕分析已停止。')+'</p>':'')+
      keepResponse+'<div class="actions">'+(reminder==='visual'?button('misclassified','判断有误，仍在做任务'):'')+button('refocus',targetApp?'回到 '+E(targetApp)+' · 继续这步':reminderOrigin?'切回刚才的 '+E(reminderOrigin.app):'回到当前步骤',true)+button('continuing',looping?'继续试试':'还在做')+(reminder==='visual'?button('thinking','在思考')+button('exploring','查资料')+button('stuck','卡住了'):'')+
      '<button type="button" data-action="custom-check" title="填写其他情况，说明你正在做什么">自定义</button>'+
      button('distracted','我刚走神了')+button('help','需要帮助')+button('pause','休息或切换')+button('back','跳过')+button('later','稍后提醒')+'</div>');
  } else if (screen === 'pause' || screen === 'anchor') {
    const held=screen==='anchor';
    view.innerHTML=hero('返回锚点',held?'上次留在这里':'留一条回来的路',session.goal)+card(M.modes[session.mode].name,
      '<p id="study-hint" class="study-hint" hidden></p>'+field('previous','离开前做到哪里？',anchorDraft?.previous ?? (session.previous || session.completed.at(-1) || ''))+field('next','回来后的第一步',anchorDraft?.next ?? session.step)+
      '<p>暂存旁支 · '+E(session.branches.join('、') || '暂无')+'</p><div class="actions">'+(held?button('resume','确认续接',true)+button('defer','稍后再说')+button('delete-anchor','删除返回点'):button('save-anchor','保存并休息',true)+button('back','继续工作'))+'</div>');
  } else if(screen==='match-anchor'){
    const matches=M.anchorMatches(session,anchorDraft.next);
    view.innerHTML=mini('后面已有这一步',
      matches.map(i=>'<section class="choice">'+
        button('jump-'+i,'从第 '+(session.completed.length+session.skipped.length+i+2)+' 步继续',true)+
        '<p>将跳过 · '+E([session.step,...session.queue.slice(0,i)].join('、'))+'</p><small>'+E(session.queue.slice(i).join(' → '))+'</small></section>').join('')+
      '<section class="choice">'+button('separate-step','保留为独立步骤')+'<p>同名步骤会做多次</p><small>'+E([anchorDraft.next,...session.queue].join(' → '))+'</small></section>'+
      button('cancel-anchor','返回修改'),anchorDraft.next);
  } else if(screen==='confirm-anchor'){
    const old=saved.anchor, proposed=anchorDraft.proposed;
    view.innerHTML=mini('替换返回点？','<p>原任务 · '+E(old.goal)+'<br>'+E(old.step)+'</p><p>新任务 · '+E(proposed.goal)+'<br>'+E(proposed.step)+'</p>'+
      '<small>原任务将保留在「上一个返回点」。'+(saved.backup?'更早的「'+E(saved.backup.goal)+'」备份将被替换。':'')+'</small>'+
      buttons(button('cancel-anchor','取消',true),button('replace-anchor','替换返回点')));
  } else if (screen === 'recall') {
    view.innerHTML=hero('学习回忆','先说说你记得什么',session.goal)+card('自己的解释',field('answer','自由回忆',recallDraft,true)+
      (reveal?'<p class="note">材料线索 · '+E(session.clue || session.success || session.step)+'</p>':button('reveal','查看本轮线索'))+
      '<div class="actions">'+button('save-recall','保留这段回忆',true)+button('back','跳过，不保存')+'</div>');
  } else if (screen === 'complete') {
    const queued=session.queue[skipCount] || '';
    view.innerHTML=hero('推进一步','接下来做什么？',session.step)+card('记录完成',
      (skipCount?'<p>将跳过 · '+E(session.queue.slice(0,skipCount).join('、'))+'</p>':'')+
      field('next','下一步，可编辑',stepDraft || queued)+
      (queued?button('skip-queued','跳过「'+E(queued)+'」'):'')+(skipCount?button('undo-skip','撤销跳过'):'')+
      buttons(button('next','完成并继续',true),button('finish-step','完成并结束'),button('back','返回'))+
      '<small>完成并结束会把下一步和后续计划列入待做。</small>');
  } else if(screen==='choose-change'){
    const rest=session.queue.slice(skipCount);
    view.innerHTML=mini(endAfterChoice?'怎样保留待做步骤？':'怎样调整下一步？',
      '<section class="choice">'+button('insert-step','插入，保留原步骤',true)+'<p>'+E([stepDraft,...rest].join(' → '))+'</p></section>'+
      '<section class="choice">'+button('replace-step','替换「'+E(rest[0])+'」')+'<p>'+E([stepDraft,...rest.slice(1)].join(' → '))+'</p></section>'+
      button('return-complete','返回修改'));
  } else if (screen === 'end') {
    view.innerHTML=hero('本轮回顾',session.goal)+recap(session)+'<p id="study-hint" class="study-hint" hidden></p>'+
      field('followup','下次从哪里继续？（可选）',reviewDraft?.followup ?? M.remaining(session)[0] ?? '')+
      field('notes','本轮收获或卡点（可选）',reviewDraft?.notes || '',true)+
      buttons(button('save-report','保存到本机',true),button('back',beforeFinish?'撤回完成，继续工作':'继续工作'),button('skip-report','跳过保存并结束'))+
      '<details><summary>查看本轮记录</summary><p>已完成 · '+E(session.completed.join('、') || '尚未标记')+'</p>'+
      '<p>交付进展 · '+E(session.progress || '未填写')+'</p><p>自由回忆 · '+E(session.recall || '未保存')+'</p>'+
      '<p>活动说明 · '+E(session.corrections.join('、') || '未添加')+'</p>'+evidence(session)+'</details>';
  }
  if(session && bridge?.memoryRead)void showStudyHint();
  if(screen==='work'){
    const detector = detectionState();
    if (detector === 'denied' || detector === 'unavailable' || retryOnReturn) {
      const mac = typeof bridge?.openRecordingSettings === 'function';
      const hint = detector === 'waiting' ? '等待系统确认授权。返回任务卡后会重新核对。' : mac && detector === 'denied'
        ? '在录屏设置中允许当前应用。开关已启用？定位当前应用，将它重新加入录屏设置，并按系统提示重启。'
        : '当前无法读取前台窗口。请回到已解锁的本机桌面，再重新检测。';
      const existing = view.querySelector('[data-action="sampling"]');
      if (existing) existing.remove();
      view.insertAdjacentHTML('afterbegin','<section class="note"><p>'+hint+'</p>'+buttons(
        mac && detector === 'denied' ? button('recording-settings','打开录屏设置',true) : '',
        mac && detector === 'denied' && bridge?.revealCurrentApp ? button('reveal-app','定位当前应用') : '',
        button('sampling','重新检测'), retryOnReturn ? button('cancel-retry','关闭检测') : '')+'</section>');
    }
    view.insertAdjacentHTML('afterbegin',`<button id="pending-check" data-action="check" title="打开待处理的注意力提醒" ${reminder?'':'hidden'}>小猫提醒 · 现在核对</button>`);
  }
}

function renderSamples() {
  const box = document.getElementById('samples');
  if (!box) return;
  const current = document.getElementById('correction');
  const editing = current && (current === document.activeElement || current.value);
  if (editing) return;
  box.innerHTML = `<p>采样状态 · ${E(statusText)}</p><p><span class="numbers">${session.activity.valid}</span> 次有效 / ${session.activity.attempts} 次尝试</p><p>外部窗口切换 ${session.activity.switches} 次 · 工作台读数 ${session.activity.workbench} 次</p><small>仅统计观察到的窗口变化。是否与目标有关，由你说明。</small>${switchSeen?'<p class="note">检测到外部窗口切换，等待你确认用途。</p>':''}`+
    (last ? `<p class="note">${E(last.app || '未知应用')}<br>${E(last.title || '无窗口标题')}</p>${field('correction','我对这项活动的说明')}${button('correct','保存我的说明')}${targetToken && bridge?.rememberTarget?`<button data-action="bind-target" data-token="${E(targetToken)}" data-app="${E(last.app)}">将 ${E(last.app)} 设为任务应用</button>`:''}` : '');
}
async function poll() {
  if (pending || !M.sampleAllowed(session,screen,sampling)) return;
  const ticket = epoch;
  pending = true; session.activity.attempts++; lastPoll = Date.now();
  try {
    const result = await bridge.sample();
    if (epoch !== ticket) return;
    if (result?.status === 'ok') {
      const origin=targetToken && last?{token:targetToken,app:last.app}:null;
      const observed=M.observe(session.activity,previousExternal,result,document.hasFocus());
      previousExternal=observed.previous;
      if(observed.kind!=='empty'){
        lastRead=Date.now();readingKind=observed.kind==='workbench'?'工作台':observed.previous.app;
      }
      candidate=session.settings.sustained?M.sustainedCandidate(candidate,observed.kind,Date.now()):null;
      if(candidate && observed.kind==='switch')candidate.origin=origin;
      if(candidate?.ready && Date.now()>=cooldown)issueReminder('activity');
      if (observed.kind==='switch') {switchSeen=true;logUsage('window_switch');}
      if (observed.kind==='external' || observed.kind==='switch') {
        last=observed.previous;targetToken=result.targetToken || null;
      }
      statusText=observed.kind==='workbench'?'当前为工作台，已排除':observed.kind==='empty'?'未取得应用名称':'正在采样';
    } else {
      sampling = false; retryOnReturn=result?.status==='denied' && !!bridge?.permissionStatus; statusText=result?.status==='denied'?'权限未授予':'当前系统无法采样'; render();
    }
  } catch {
    if (epoch===ticket) {sampling=false; statusText='采样暂不可用';render();}
  } finally {pending=false;renderSamples();refreshSummary();syncPet();}
}
let assistantPlan=null;
const assistButton=()=>button('assist-plan','AI辅助设计');
const configFailures=['unconfigured','auth_error','invalid_config','model_not_found','endpoint_not_found'];
async function showApi(){
  if(!bridge?.openApi || (await bridge.openApi())?.status!=='ok')throw Error('请打开「更多设置 → API 设置」配置服务。');
}
async function designPlan(){
  const editor=document.getElementById('plan-description');
  const submit=view.querySelector('[data-action="generate-plan"]');
  const message=document.getElementById('plan-status');
  if(!editor || submit.disabled)return;
  const description=editor.value.trim();
  if(!description || description.length>2000){
    message.textContent='请用 1 至 2000 个字符描述任务。';editor.focus();return;
  }
  const ticket=epoch;
  submit.disabled=editor.readOnly=true;
  message.textContent='正在设计计划…';
  try{
    const config=await bridge.visionStatus();
    if(ticket!==epoch)return;
    const result=config.configured?await bridge.generatePlan({description,expectedRevision:config.revision}):{status:'unconfigured'};
    if(ticket!==epoch)return;
    if(configFailures.includes(result.status)){
      message.textContent='请在 API 设置中核对配置，再回来生成计划。';
      await showApi();return;
    }
    if(result.status!=='ok'){
      message.textContent=({invalid_input:'描述包含敏感内容或过长，请修改。',invalid_response:'返回格式不符合要求，请重试。',
        config_changed:'配置已更改，请确认后重试。',busy:'还有一项 AI 请求正在处理，请稍后重试。',
        rate_limited:'请求频率或额度受限，请稍后重试。'})[result.status] || '暂时无法生成，描述已保留，请稍后重试。';
      return;
    }
    const base=assistantPlan.from==='inbox'?{items:[]}:draft;
    draft={...base,...result.draft,generated:true};
    assistantPlan=null;
    goto('plan');
  }catch{
    if(ticket===epoch)message.textContent='连接不可用，请检查「更多设置 → API 设置」。';
  }finally{
    if(ticket===epoch)submit.disabled=editor.readOnly=false;
  }
}
function planEditor(){
  const generated=draft.generated;
  const mode='<label>工作模式<select id="plan-mode">'+Object.entries(M.modes).map(([k,m])=>
    '<option value="'+k+'"'+(k===draft.mode?' selected':'')+'>'+E(m.name)+'</option>').join('')+'</select></label>';
  const open=generated?' open':'';
  return mini(generated?'核对并修改计划':'从哪一小步开始？',
    (generated?mode+field('goal','本轮目标',draft.goal):'')+
    field('step',generated?'第一步':M.modes[draft.mode].step,draft.step)+
    '<details'+open+'><summary>安排后续步骤</summary>'+field('queue','每行一步，之后可调整',(draft.queue||[]).join('\n'),true)+'</details>'+
    '<details'+open+'><summary>添加成功线索</summary>'+field('success','怎样算完成？',draft.success)+'</details>'+
    buttons(button(session?'start':'setup',session?'应用修改':'下一步',true),assistButton(),button('choose-goal','‹ 返回')),generated?'AI 计划草稿':'');
}
function capturePlan() {
  if(document.getElementById("plan-mode")) draft.mode=val("plan-mode");
  if(document.getElementById('queue')) draft.queue=val('queue').split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  for(const key of ['goal','step','success']) if(document.getElementById(key)) draft[key]=val(key);
}
function finish(save) {
  const change={active:null};
  if (saved.anchor?.started===session.started) change.anchor=null;
  if (save) change.reports=[M.report(session,val('notes'),Date.now(),val('followup')),...saved.reports];
  if (Object.keys(change).length) store(change);
  logUsage(save?'report_save':'report_skip');
  session=null; beforeFinish=null; resetLive(); goto('inbox');
}
document.addEventListener('input',event=>{
  if(screen==='custom-check' && event.target.id==='custom-response'){
    document.getElementById('response-length').textContent=event.target.value.length+' / 120';
    notice.textContent='';
    return;
  }
});
document.addEventListener('change',event=>{
  if(screen==='setup' && ['enable-sampling','sustained'].includes(event.target.id)){
    const {enabled,sustained}=setupChoice();
    document.getElementById('setup-status').textContent=setupStatus(enabled,sustained);
    return;
  }
  if(workPage==='vision' && event.target.id==='vision-consent'){
    if(event.target.checked)notice.textContent='';
    return;
  }
  if(screen==='work' && workPage==='vision' && ['vision-display','vision-memory','vision-period','vision-multi'].includes(event.target.id)){
    const multi=document.getElementById('vision-multi');
    const seconds=Number(val('vision-period'));
    multi.disabled=!VisionSettings.supportsSequence(seconds);
    if(multi.disabled)multi.checked=false;
    document.getElementById('vision-consent').checked=false;
    const memory=document.getElementById('vision-memory').checked;
    const scope=vision.state().displayOptions.find(s=>s.id===val('vision-display'));
    document.getElementById('vision-scope').textContent=captureConsent(scope,seconds,multi.checked,memory);
    return;
  }
  if(event.target.id==='quick-task' && event.target.value){
    const [group,index]=event.target.value.split('-').map(Number);
    const template=(group===0?M.recentTasks(saved):M.starters)[index];
    if(template){draft={...structuredClone(template),items:[]};goto('setup');}
    return;
  }
  if (event.target.dataset.group!==undefined) draft.items[Number(event.target.dataset.group)].group=event.target.value;
  if(screen!=='work')return;
  if(workPage==='rhythm' && event.target.dataset.rhythmIndex!==undefined){
    const node=session.rhythm[Number(event.target.dataset.rhythmIndex)];
    M.rhythm.mark(node,event.target.value);
    if(node)logUsage(node.mark?'mark':'mark_clear',{scene:node.scene,reference:node.at,mark:node.mark});
    return;
  }
  if(event.target.id==='sustained'){session.settings.sustained=event.target.checked;candidate=null;}
  if (event.target.id==='frequency') {interval=Number(event.target.value); session.settings.minutes=interval; due=interval?Date.now()+interval*60000:0;syncPet();}
});
document.addEventListener('click',async event=>{
  const target=event.target.closest('button');
  if (!target) return;
  try {
    if (target.dataset.action==='hide-panel') {await bridge?.hidePanel?.();return;}
    notice.textContent='';
    if (target.dataset.mode) {capturePlan();draft.mode=target.dataset.mode;goto('goal');return;}
    if (target.dataset.branch!==undefined) {
      if(!vision?.state().memoryId)vision?.stop();
      const [next]=session.branches.splice(Number(target.dataset.branch),1);
      session.changes.push('取回旁支「'+next+'」，暂存「'+session.step+'」');
      session.undoStep=null;session.separateStep=false;
      session.branches.push(session.step);session.previous=session.step;session.step=next;keepTask();logUsage('branch');render();return;
    }
    const action=target.dataset.action;
    if(action==='custom-check' && screen==='check'){toggleCustomCheck(true);return;}
    if(action==='cancel-custom' && screen==='custom-check'){toggleCustomCheck(false);return;}
    const custom=screen==='custom-check' && action==='custom';
    const returnOrigin=screen==='check'||custom ? reminderOrigin : null;
    if (screen==='check'||custom) {
      const response=custom ? val('custom-response').trim() : {misclassified:'判断有误，仍在做任务',thinking:'在思考',exploring:'查资料',stuck:'卡住了',continuing:reminder==='activity'?'相关，继续':'还在做',refocus:'我想回到任务',distracted:'我刚走神了',help:'需要帮助',pause:'休息或切换',back:'跳过',later:'稍后提醒'}[target.dataset.action];
      if(custom && (!response || response.length>120)){
        notice.textContent='请填写 1 至 120 个字符的回应。';
        document.getElementById('custom-response')?.focus?.();
        return;
      }
      if(response){
        const keep=Boolean(document.getElementById('keep-check')?.checked);
        if(reminder)logUsage('response',{reason:reminder,reference:session.reminderLog.at(-1)?.triggeredAt,
          response:keep?target.dataset.action:undefined});
        reminderOrigin=null;
        if(target.dataset.action!=='refocus')releaseOrigin(returnOrigin);
        if(keep){
          session.checks.push(response);
          if(reminder==='visual' && !custom){
            const mark={misclassified:'working',continuing:'working',thinking:'thinking',exploring:'exploring',stuck:'stuck',distracted:'wandering'}[target.dataset.action];
            M.rhythm.mark(session.rhythm[visualNode],mark);
            const node=session.rhythm[visualNode];
            if(mark && node)logUsage('mark',{scene:node.scene,reference:node.at,mark});
          }
        }
        if(reminder){M.answerReminder(session,response,keep);reminder=null;cooldown=Date.now()+300000;}
        if(custom){goto('work');return;}
      }
    }
    if(target.dataset.action?.startsWith('work-')) {
      if(workPage==='vision')vision?.stop();
      workPage=target.dataset.action.slice(5);
      if(workPage==='rhythm')logUsage('rhythm_open');
      render();return;
    }
    if(screen==='match-anchor' && target.dataset.action?.startsWith('jump-')){
      requestAnchor(Number(target.dataset.action.slice(5)));return;
    }
    switch(target.dataset.action) {
      case 'assist-plan':{
        const inbox=screen==='inbox';
        if(screen==='setup')draft.detection=setupChoice();
        else if(!inbox)capturePlan();
        const text=inbox?val('raw'):[draft.goal,draft.step,...(draft.queue||[]),draft.success].filter(Boolean).join('\n');
        assistantPlan={from:screen,text};
        goto('assist-plan');
        const ticket=epoch;
        document.getElementById('plan-description')?.focus();
        if(bridge?.visionStatus && !(await bridge.visionStatus()).configured && ticket===epoch)await showApi();
        break;
      }
      case 'cancel-plan':{
        const {from}=assistantPlan;
        const text=val('plan-description');
        assistantPlan=null;
        goto(from);
        if(from==='inbox')document.getElementById('raw').value=text;
        break;
      }
      case 'generate-plan':await designPlan();break;
      case 'home':goto('inbox');break;
      case 'reports':if(bridge?.openRecords)await bridge.openRecords();else goto('reports');break;
      case 'dismiss-review':
        localStorage.removeItem(M.reviewPlanKey);
        void showReviewPlan();break;
      case 'use-review':{
        const started=Number(localStorage.getItem(M.reviewPlanKey));
        const doc=await bridge.memoryRead(started);
        if(screen!=='inbox' || Number(localStorage.getItem(M.reviewPlanKey))!==started)break;
        if(!doc?.savedReview || doc.savedReview.stale){
          notice.textContent='复盘已更改，请到注意力回顾重新读档。';void showReviewPlan();break;
        }
        const [step,...queue]=doc.savedReview.steps;
        const source=[...saved.reports,saved.anchor,saved.backup,saved.active].find(item=>item?.started===started);
        const mode=Object.hasOwn(M.modes,source?.mode)?source.mode:'explore';
        draft={mode,goal:doc.goal,step,queue,items:[],success:'',reviewId:started};
        goto('setup');break;
      }
      case 'resume-active':
        if(saved.active){resetLive();session=M.recover(saved.active,saved.anchor);logUsage('task_resume');goto('work');}
        break;
      case 'bind-target':{
        const ticket=epoch,token=target.dataset.token;
        if(!token || !bridge?.rememberTarget)break;
        const result=await bridge.rememberTarget(token);
        if(ticket!==epoch)break;
        if(result?.status==='ok'){targetApp=result.app || target.dataset.app;notice.textContent='任务应用已确认：'+targetApp;}
        else notice.textContent='线索已过期，请等下一次读取后再确认。';
        break;
      }
      case 'choose-mode':capturePlan();goto('mode');break;
      case 'choose-goal':capturePlan();goto('goal');break;
      case 'choose-step':capturePlan();if(!draft.goal.trim())throw Error('请填写本轮目标。');goto('plan');break;
      case 'plan':
        draft={mode:'explore',goal:'',step:'',success:'',items:M.entries(val('raw'))};
        draft.goal=draft.items[0]?.raw || '';
        goto(draft.items.length>1 ? 'groups':'mode'); break;
      case 'edit': draft={...session,items:session.items.map(x=>({...x}))};goto('mode');break;
      case 'suggest':case 'reject': {
        capturePlan();const suggested=M.suggest(draft.items);
        draft.items.forEach((item,i)=>item.group=target.dataset.action==='suggest'?suggested[i]:'待整理');render();break;
      }
      case 'return-plan':draft.detection=setupChoice();goto('plan');break;
      case 'setup':capturePlan();M.start(draft);goto('setup');break;
      case 'start': {
        const {enabled:wantsSampling,minutes,sustained}=setupChoice();
        capturePlan();const confirmed=M.start(draft);
        if (session) {
          const newBranches=confirmed.branches.filter(x=>!session.items.some(i=>i.group==='旁支'&&i.raw===x));
          const oldPlan=[session.goal,session.step,...session.queue], newPlan=[confirmed.goal,confirmed.step,...confirmed.queue];
          if(JSON.stringify(oldPlan)!==JSON.stringify(newPlan)){
            session.changes.push('修改计划 · '+oldPlan.join(' → ')+' 改为 '+newPlan.join(' → '));
            session.undoStep=null;session.separateStep=false;
          }
          Object.assign(session,{mode:confirmed.mode,goal:confirmed.goal,step:confirmed.step,success:confirmed.success,items:confirmed.items,queue:confirmed.queue});
          session.branches.push(...newBranches);
          logUsage('task_edit');
        } else {
          if(saved.active && !window.confirm('开始新任务并替换当前续接点？'))break;
          const template=M.taskTemplate(confirmed);
          store({recent:[template,...M.recentTasks(saved).filter(t=>t.goal!==template.goal || t.mode!==template.mode)].slice(0,5)});
          resetLive();session=confirmed;interval=minutes;session.settings={minutes,sustained};logUsage('task_start');}
        if(draft.reviewId && Number(localStorage.getItem(M.reviewPlanKey))===draft.reviewId)
          localStorage.removeItem(M.reviewPlanKey);
        goto('work');if(wantsSampling)document.querySelector('[data-action="sampling"]').click();break;
      }
      case 'cancel-retry':
        retryOnReturn=false;epoch++;passiveCheck=null;requesting=false;statusText='关闭';render();break;
      case 'reveal-app': {
        if(screen!=='work' || detectionState()!=='denied' || !bridge?.revealCurrentApp)break;
        const result=await bridge.revealCurrentApp();
        notice.textContent=result?.status==='ok'?'Finder 已选中正在运行的应用。':'未能在 Finder 定位当前应用。';
        break;
      }
      case 'recording-settings': {
        if (screen !== 'work' || detectionState() !== 'denied' || !bridge?.openRecordingSettings) break;
        let opened = false;
        try { opened = (await bridge.openRecordingSettings())?.status === 'ok'; } catch {}
        notice.textContent = opened ? '授权后返回任务卡，或点「重新检测」。' :
          '未能打开设置。请在系统设置的「隐私与安全性」中打开屏幕录制权限。';
        break;
      }
      case 'vision-recording-settings': {
        if(screen!=='work' || workPage!=='vision' || !vision?.state().denied || !bridge?.openRecordingSettings)break;
        const opened=await bridge.openRecordingSettings().catch(()=>null);
        notice.textContent=opened?.status==='ok'?'授权后返回，重新开始分析。':'未能打开录屏设置。';
        break;
      }
      case 'vision-open':
        if(screen==='work' && vision){
          workPage='vision';render();await vision.load();
          if(screen==='work' && workPage==='vision' && (!vision.state().configured || configFailures.includes(vision.state().verification)))await showApi();
        }
        break;
      case 'vision-stop':
        vision?.stop();render();notice.textContent='屏幕分析已停止。已保存的注意力回顾可在更多设置中查看。';break;
      case 'open-api': await showApi();break;
      case 'vision-start':{
        if(screen!=='work' || workPage!=='vision' || !vision || vision.state().busy)break;
        if(!vision.state().configured){await showApi();break;}
        if(!document.getElementById('vision-consent')?.checked){document.getElementById('vision-consent')?.focus?.();notice.textContent='请确认本轮截图的发送范围。';break;}
        await vision.start(session,true,{displayId:val('vision-display') || vision.state().displayId,memory:Boolean(document.getElementById('vision-memory')?.checked),
          multiFrame:Boolean(document.getElementById('vision-multi')?.checked),intervalSeconds:Number(val('vision-period'))});
        if(vision.state().active && screen==='work' && workPage==='vision'){
          workPage='current';render();await bridge?.hidePanel?.();
        }
        break;
      }
      case 'sampling': {
        if(requesting)break;
        if (sampling) {clearTarget();sampling=false;candidate=null;epoch++;previousExternal=null;last=null;switchSeen=false;statusText='关闭';render();break;}
        if (!bridge?.requestPermission || !bridge?.sample) {statusText='当前环境无法采样';render();break;}
        const ticket=++epoch;
        passiveCheck=null;retryOnReturn=false;target.disabled=true;requesting=true;
        statusText='等待授权';refreshSummary();syncPet();
        try {
          const {status}=await bridge.requestPermission();
          if(ticket!==epoch || screen!=='work')break;
          if(['ok','granted','authorized'].includes(status))startReads();
          else {
            retryOnReturn=status==='denied' && !!bridge.permissionStatus;
            statusText=status==='denied'?'权限未授予':'当前系统无法采样';
          }
        } catch {
          if(ticket===epoch)statusText='检测不可用';
        } finally {
          target.disabled=false;
          if(ticket===epoch){requesting=false;render();}
        }
        if(ticket===epoch && sampling)await poll();
        break;
      }
      case 'correct': if (val('correction').trim()) {session.corrections.push(val('correction').trim());switchSeen=false;render();notice.textContent='已添加你的说明，回顾时可选择保存。';}break;
      case 'progress':session.progress=val('progress').trim();notice.textContent='已更新本轮交付进展。';break;
      case 'park':if (val('branch').trim()) {session.branches.push(val('branch').trim());keepTask();render();}break;
      case 'recall':recallDraft=session.recall;reveal=false;goto('recall');break;
      case 'reveal':recallDraft=val('answer');reveal=true;render();break;
      case 'save-recall':session.recall=val('answer');goto('work');break;
      case 'complete':skipCount=0;stepDraft='';goto('complete');break;
      case 'skip-queued':case 'undo-skip':{
        const edited=val('next').trim();
        stepDraft=edited!==session.queue[skipCount]?edited:'';
        skipCount=Math.max(0,Math.min(session.queue.length,skipCount+(target.dataset.action==='undo-skip'?-1:1)));
        render();break;
      }
      case 'check': case 'help': case 'end': case 'pause':goto(target.dataset.action);break;
      case 'next':case 'finish-step':{
        endAfterChoice=target.dataset.action==='finish-step';
        const next=val('next').trim();
        if (!next && !endAfterChoice) throw Error('请先写下下一步。');
        if(next && session.queue[skipCount] && session.queue[skipCount]!==next){
          stepDraft=next;goto('choose-change');
        }else advance(next);
        break;
      }
      case 'return-complete':goto('complete');break;
      case 'insert-step':advance(stepDraft,'insert');break;
      case 'replace-step':advance(stepDraft,'replace');break;
      case 'undo-step':
        if(!vision?.state().memoryId)vision?.stop();
        session=M.undoChange(session);logUsage('step_undo');goto('work');break;
      case 'apply-help':if (val('suggestion').trim()) {
        session.changes.push('将「'+session.step+'」细化为「'+val('suggestion').trim()+'」');
        session.undoStep=null;session.separateStep=false;
        session.step=val('suggestion').trim();goto('work');
      }break;
      case 'distracted':
        if(screen==='check' && session){distractedUntil=Date.now()+4000;goto('work');}
        break;
      case 'refocus':{
        const app=targetApp || returnOrigin?.app;
        const round=session.started;
        goto('work');
        const ticket=epoch;
        const stillOnStep=()=>session?.started===round && epoch===ticket && screen==='work' && workPage==='current';
        if(app && bridge?.restoreTarget){
          try{
            const restored=targetApp?await bridge.restoreTarget():await bridge.restoreTarget(returnOrigin.token);
            if(stillOnStep()){
              if(restored?.status==='ok')await Promise.resolve(bridge.hidePanel?.()).catch(()=>{});
              else notice.textContent='已恢复当前步骤，请手动切回 '+app+'。';
            }
          }catch{if(stillOnStep())notice.textContent='已恢复当前步骤，请手动切回 '+app+'。';}
          finally{releaseOrigin(returnOrigin);}
        }
        break;
      }
      case 'stuck':goto('help');break;
      case 'misclassified':case 'thinking':case 'exploring':case 'continuing':case 'back':
        if(screen==='end'){
          const followup=val('followup');
          reviewDraft={notes:val('notes'),followup:followup===M.remaining(session)[0]?undefined:followup};
        }
        if(screen==='pause')anchorDraft=null;
        if(screen==='end' && beforeFinish){session=beforeFinish;beforeFinish=null;logUsage('step_undo');}
        goto('work');break;
      case 'later':goto('work');due=Date.now()+5*60000;syncPet();refreshSummary();notice.textContent='5 分钟后再次检查。';break;
      case 'save-anchor':case 'resume':
        anchorDraft={source:screen,previous:val('previous'),next:val('next')};
        requestAnchor();break;
      case 'separate-step':requestAnchor('separate');break;
      case 'cancel-anchor':goto(anchorDraft.source);break;
      case 'replace-anchor':savePause(anchorDraft.proposed);break;
      case 'restore-backup':
        if(!saved.active && saved.backup){store({anchor:saved.backup,backup:saved.anchor});render();}
        break;
      case 'load':session=M.restore(saved.anchor);resetLive();goto('anchor');break;
      case 'defer':session=null;anchorDraft=null;goto('inbox');break;
      case 'delete-anchor':if (window.confirm('删除这个返回点和其中的暂存项？')) {store({anchor:null});session=null;goto('inbox');}break;
      case 'save-report':finish(true);break;
      case 'skip-report':finish(false);break;
    }
  } catch (error) {notice.textContent=error.message || '操作未完成，请重试。';}
});
function tick(){
  if (screen!=='work') return;
  if(distractedUntil && Date.now()>=distractedUntil){distractedUntil=0;syncPet();}
  if (!reminder && due && Date.now()>=due) issueReminder('timed');
  if (Date.now()-lastPoll>=10000) void poll();
}
setInterval(tick,1000);
bridge?.onTick?.(()=>{
  tick();
  void vision?.tick(screen!=='work' || workPage==='vision' || (Boolean(reminder) && !vision.state().memoryId) || document.hasFocus(),session);
});
if(vision)window.addEventListener('pagehide',()=>vision.stop());
bridge?.onOpenReminder?.(()=>{if(reminder && screen==='work')goto('check');});
render();
