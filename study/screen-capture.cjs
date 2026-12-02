'use strict';
const {randomUUID}=require('node:crypto');
const {shouldAnalyze}=require('./screen-analysis.cjs');

const INTERVAL=30_000;
const FRAME_TTL=5_000;
const GRANT_TTL=30_000;
const HELP_TTL=120_000;
const HELP_WAIT=30_000;
const MAX_IMAGE=1_500_000;
const jpeg=/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

function windowHandle(id) {
  const match=typeof id==='string'&&/^window:(\d+):\d+$/.exec(id);
  return match&&match[1]!=='0'?match[1]:null;
}
function contextKey(value) {
  return value&&JSON.stringify([value.taskId,value.roundId,value.moduleId??null,value.stepId??null,value.goal,value.step]);
}

function createScreenCapture({now=Date.now,context,getSources,allowedSource,available,send,readImage,cropImage,
  confirmForeground=async()=>true,memory,vision,onFocus,onActiveChange=()=>{},cooldownMs=()=>180_000}) {
  let session=null;
  const current=(s,entry=s?.context)=>!!s&&session===s&&contextKey(entry)===contextKey(context());
  const valid=(s,generation)=>current(s)&&s.scoped===true&&s.generation===generation;

  async function sources() {
    if(!context())throw new Error('请先开始一轮学习。');
    return (await getSources()).filter(source=>windowHandle(source.id)&&allowedSource(source.id));
  }
  function append(s,type,fields={},observedAt=now()) {
    return memory.append({id:randomUUID(),taskId:s.context.taskId,roundId:s.context.roundId,type,observedAt,...fields});
  }
  function record(s,type,fields,at) {
    return append(s,type,fields,at).then(()=>send('memory-changed',{taskId:s.context.taskId,roundId:s.context.roundId}),
      ()=>send('notice','本轮过程暂时无法写入本地。'));
  }
  function discard(s) {
    s.generation++;
    s.frame=s.pending=s.previous=s.anchor=s.deferred=s.lastDecision=null;
    s.analysis?.abort();
  }
  function clearHelp(s) {
    clearTimeout(s.helpTimer);
    s.preview=s.answer=null;
    s.wantsHelp=false;
    s.helpDeadline=0;
    s.helpRequest?.abort();
  }
  function expireHelp(s,delay=HELP_TTL) {
    clearTimeout(s.helpTimer);
    s.helpTimer=setTimeout(()=>{
      if(session!==s)return;
      clearHelp(s);send('clear-preview');
      if(delay===HELP_WAIT)send('notice','还没取得预览，可重新发起看图求助。');
    },delay);
    s.helpTimer.unref?.();
  }
  function stop(reason='屏幕记录已停止。') {
    const s=session;
    if(!s)return;
    session=null;
    clearTimeout(s.timer);
    discard(s);
    clearHelp(s);
    if(s.started)void record(s,'action',{text:reason});
    send('stop',{epoch:s.epoch,reason});
    onActiveChange(false);
  }
  function sync() {
    const s=session;
    if(!s)return;
    const next=context();
    if(!next||next.taskId!==s.context.taskId||next.roundId!==s.context.roundId){
      stop('本轮学习已暂停或结束，屏幕记录已停止。');
    }else if(contextKey(next)!==contextKey(s.context)){
      discard(s);
      clearHelp(s);
      send('clear-preview');
      s.context=next;
    }
  }
  async function prepare(id,consent) {
    const entry=context();
    if(consent!==true)throw new Error('请先确认选定窗口的必要截图可以发送给 DeepSeek。');
    if(!available())throw new Error('请先配置屏幕分析的 DeepSeek API Key。');
    if(!entry||session)throw new Error('请在学习进行中开启一份窗口记录。');
    if(!(await sources()).some(source=>source.id===id))throw new Error('这个窗口已不可用，请重新选择。');
    if(session||contextKey(entry)!==contextKey(context()))throw new Error('当前学习小步已改变，请重新选择窗口。');
    const s={epoch:randomUUID(),sourceId:id,hwnd:windowHandle(id),context:entry,expires:now()+GRANT_TTL,
      generation:0,started:false,granted:false,scoped:null,lastAttempt:-Infinity,lastFocus:-Infinity};
    session=s;
    s.timer=setTimeout(()=>{if(session===s&&!s.started)stop('窗口授权已过期，请重新选择。');},GRANT_TTL);
    s.timer.unref?.();
    onActiveChange(true);
    return {epoch:s.epoch};
  }
  async function grant(request,panelFrame) {
    const s=session;
    if(!current(s)||!panelFrame||!request||request.frame!==panelFrame||request.userGesture!==true||
      request.videoRequested!==true||request.audioRequested||s.granted||now()>s.expires)return null;
    s.granted=true;
    const list=await sources().catch(()=>[]);
    if(!current(s)||now()>s.expires)return null;
    const source=list.find(item=>item.id===s.sourceId);
    return source?{video:source}:null;
  }
  function started(epoch) {
    const s=session;
    if(!current(s)||s.epoch!==epoch||!s.granted||s.started||now()>s.expires)return false;
    s.started=true;
    clearTimeout(s.timer);
    void record(s,'action',{text:'已授权记录选定窗口的学习过程。'});
    send('status','屏幕记录已开启，切回选定窗口后开始采样。');
    return true;
  }
  function outside(s) {
    if(s.scoped===false)return;
    s.scoped=false;
    if(s.frame?.help&&s.helpDeadline>now())s.wantsHelp=true;
    discard(s);
    void record(s,'gap',{text:'选定窗口无法确认在前台，这段时间未采样。'});
    send('status','选定窗口不在前台或不可用，已暂停采样。');
  }
  function foreground({hwnd,title='',unavailable=false}={}) {
    const s=session;
    if(!current(s)||!s.started)return;
    if(unavailable||String(hwnd)!==s.hwnd){outside(s);return;}
    const pageKey=String(title).trim().slice(0,512);
    if(s.scoped===true&&s.pageKey!==pageKey){
      if(s.frame?.help&&s.helpDeadline>now())s.wantsHelp=true;
      discard(s);
    }
    if(s.scoped!==true)send('status','选定窗口在前台，正在记录。');
    s.scoped=true;
    s.pageKey=pageKey;
    const at=now();
    if(s.frame&&at>s.frame.expires){
      const expired=s.frame;s.frame=null;
      if(expired.help)s.wantsHelp=s.helpDeadline>at;
      else{
        s.previous=s.anchor=s.lastDecision=null;
        void record(s,'gap',{text:'未取得有效画面。'},expired.at);
      }
    }
    if(s.frame||s.confirming||(!s.wantsHelp&&at-s.lastAttempt<INTERVAL))return;
    const help=!!s.wantsHelp;
    s.wantsHelp=false;
    if(!help)s.lastAttempt=at;
    const ticket={sampleId:randomUUID(),epoch:s.epoch,at,expires:at+FRAME_TTL,help,generation:s.generation,pageKey};
    s.frame=ticket;
    send('frame',{sampleId:ticket.sampleId,epoch:s.epoch});
  }
  async function maybeFocus(s,result) {
    const candidate=s.deferred;
    if(!candidate||!valid(s,result.generation)||candidate.title?.trim()!==result.pageKey||
       now()-result.at>INTERVAL+15_000||now()-candidate.at>INTERVAL+15_000)return;
    s.deferred=null;
    if(result.relation!=='unrelated'||now()-s.lastFocus<cooldownMs())return;
    s.lastFocus=now();
    if(await onFocus(candidate,()=>valid(s,result.generation))===false&&session===s)s.lastFocus=-Infinity;
  }
  async function drain(s,job) {
    const controller=new AbortController();
    s.analysis=controller;
    try{
      const {sample,sampleId,entry,generation,image}=job;
      if(!valid(s,generation))return;
      const analyze=shouldAnalyze({sample,previous:s.previous,anchor:s.anchor,nowMs:sample.capturedAt});
      s.previous=sample;
      if(!valid(s,generation))return;
      let observation=s.anchor?.observation;
      if(!analyze){
        await record(s,'analysis',{sampleId,status:'reused',observationId:s.anchor.observationId},sample.capturedAt);
      }else{
        try{observation=await vision.observe({image,goal:entry.goal,step:entry.step,previous:observation},controller.signal);}
        catch{
          if(valid(s,generation)){
            s.anchor=s.lastDecision=s.deferred=null;
            await record(s,'analysis',{sampleId,status:'unknown',reason:'此处的画面分析不可用。'},sample.capturedAt);
            send('notice','暂时无法分析画面，本次已标为未知。');
          }
          return;
        }
        if(!valid(s,generation))return;
        s.anchor={...sample,observation,observationId:sampleId,relation:observation.relation};
        await record(s,'analysis',{sampleId,status:'analyzed',observationId:sampleId,observation},sample.capturedAt);
      }
      if(valid(s,generation)){
        s.lastDecision={generation,pageKey:sample.pageKey,at:sample.capturedAt,relation:observation?.relation};
        await maybeFocus(s,s.lastDecision);
      }
    }finally{
      if(s.analysis===controller)s.analysis=null;
      const pending=s.pending;
      s.pending=null;
      if(pending&&valid(s,pending.generation))await drain(s,pending);
    }
  }
  async function frame({epoch,sampleId,image,capturedAt}={}) {
    const s=session;
    const ticket=s?.frame;
    if(!ticket||epoch!==s.epoch||sampleId!==ticket.sampleId||now()>ticket.expires||!valid(s,ticket.generation))return false;
    s.frame=null;
    s.confirming=true;
    let isForeground;
    try{isForeground=await confirmForeground(s.hwnd,ticket.pageKey);}
    finally{s.confirming=false;}
    if(!valid(s,ticket.generation)){
      if(ticket.help&&current(s)&&s.helpDeadline>now())s.wantsHelp=true;
      return false;
    }
    if(!isForeground||now()>ticket.expires){
      outside(s);
      if(ticket.help)s.wantsHelp=s.helpDeadline>now();
      return false;
    }
    const at=Number.isSafeInteger(capturedAt)&&capturedAt>=ticket.at&&capturedAt<=now()?capturedAt:ticket.at;
    const parsed=typeof image==='string'&&image.length<=MAX_IMAGE&&jpeg.test(image)?readImage(image):null;
    if(!parsed){
      if(ticket.help)s.wantsHelp=s.helpDeadline>now();
      else{
        s.previous=s.anchor=s.lastDecision=s.deferred=null;
        await record(s,'gap',{text:'画面受保护、过暗或未能取得。'},at);
      }
      return false;
    }
    if(ticket.help){
      if(s.helpDeadline<=now())return false;
      s.helpDeadline=0;
      s.preview={id:sampleId,image:parsed.image,at,expires:now()+HELP_TTL};
      expireHelp(s);send('preview',{id:sampleId,image:parsed.image});
      return true;
    }
    const entry=s.context;
    const job={sampleId,sample:{hash:parsed.hash,pageKey:ticket.pageKey,
      contextKey:contextKey(entry),capturedAt:at},image:parsed.image,generation:ticket.generation,entry};
    await record(s,'sample',{sampleId,scopeId:s.epoch,moduleId:entry.moduleId,stepId:entry.stepId},at);
    if(!valid(s,ticket.generation))return false;
    if(s.analysis)s.pending=job;
    else await drain(s,job);
    return true;
  }
  function candidate(value) {
    const s=session;
    if(!s)return true;
    if(!current(s)||!s.started||!s.scoped||String(value.hwnd)!==s.hwnd||value.title?.trim()!==s.pageKey)return false;
    s.deferred=value;
    if(s.lastDecision&&!s.frame&&!s.confirming&&!s.analysis)void maybeFocus(s,s.lastDecision).catch(()=>{});
    return false;
  }
  function preview() {
    const s=session;
    if(!current(s)||!s.started||s.helpRequest)throw new Error('请先开启本轮窗口记录。');
    s.preview=s.answer=null;
    s.wantsHelp=true;s.helpDeadline=now()+HELP_WAIT;
    expireHelp(s,HELP_WAIT);
    send('clear-preview');
    send('status','请切回选定窗口取得求助预览。');
    return true;
  }
  function clearPreview() {
    if(!session)return;
    clearHelp(session);
    if(session.frame?.help)session.frame=null;
    send('clear-preview');
  }
  async function ask({id,question,crop}={}) {
    const s=session;
    const preview=s?.preview;
    if(!current(s)||s.helpRequest||!preview||id!==preview.id||preview.expires<now())throw new Error('预览已经失效，请重新采样。');
    if(typeof question!=='string'||!question.trim()||question.length>500)throw new Error('请输入 500 字以内的问题。');
    const image=cropImage(preview.image,crop);
    const entry=s.context;
    clearTimeout(s.helpTimer);
    const controller=new AbortController();
    s.helpRequest=controller;
    s.preview=null;
    send('clear-preview');
    try{
      const result=await vision.ask({image,goal:entry.goal,step:entry.step,question:question.trim()},controller.signal);
      if(!current(s,entry)||controller.signal.aborted)throw new Error('学习小步已发生变化，求助结果已失效。');
      const id=randomUUID();
      s.answer={id,sampleId:preview.id,image,at:preview.at,expires:now()+HELP_TTL,text:'我询问：'+question.trim()+'\nDeepSeek：'+result.answer};
      expireHelp(s);
      return {id,answer:result.answer};
    }finally{if(s.helpRequest===controller)s.helpRequest=null;}
  }
  async function saveHelp({id,retainEvidence}={}) {
    const s=session;
    const answer=s?.answer;
    if(!current(s)||!answer||answer.id!==id||answer.expires<now())throw new Error('求助结果已经失效。');
    clearTimeout(s.helpTimer);s.answer=null;
    await memory.append({id,taskId:s.context.taskId,roundId:s.context.roundId,type:'help',observedAt:answer.at,text:answer.text,sampleId:answer.sampleId});
    if(retainEvidence===true)await memory.saveEvidence(s.context.roundId,id,Buffer.from(answer.image.split(',')[1],'base64'));
    return true;
  }
  function action(entry,text) {
    const s=session;
    if(s?.started&&entry?.roundId===s.context.roundId)void record(s,'action',{text});
  }

  return {sources,prepare,grant,started,sync,stop,foreground,frame,candidate,preview,clearPreview,ask,saveHelp,action,
    samplerLost:()=>{if(session?.started)outside(session);},
    active:()=>!!session,status:()=>session?{active:session.started,prepared:!session.started,epoch:session.epoch}:null};
}
module.exports={createScreenCapture,windowHandle,MAX_IMAGE};
