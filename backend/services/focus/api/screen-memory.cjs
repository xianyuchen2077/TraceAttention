'use strict';
const fs=require('node:fs');
const path=require('node:path');
const labels={aligned:'相关',mixed:'多种活动',off_task:'可能偏离',uncertain:'无法判断'};
const recentBytes=128*1024;
const validId=value=>Number.isSafeInteger(value) && value>0 && value<=8640000000000000;
function stamp(value){
  const d=new Date(value),pad=n=>String(n).padStart(2,'0');
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+' '+pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds());
}
const {randomUUID}=require('node:crypto');
const {plain,safeSummary,buildReview,repeatLabel,sanitizeDraft,formatReview,parseReview}=require('./study-review.cjs');

function createScreenMemory(folder){
  function checkFolder(create){
    if(create)fs.mkdirSync(folder,{recursive:true,mode:0o700});
    const info=fs.lstatSync(folder,{throwIfNoEntry:false});
    if(!info)return false;
    if(!info.isDirectory() || info.isSymbolicLink())throw Error('Invalid journal directory');
    return true;
  }
  function fileFor(id,prefix="study"){
    if(!validId(id))throw Error('Invalid study session');
    const file=path.join(folder,prefix+'-'+id+'.md');
    const info=fs.lstatSync(file,{throwIfNoEntry:false});
    if(info && (!info.isFile() || info.isSymbolicLink() || info.nlink!==1))throw Error('Invalid journal file');
    return {file,size:info?.size || 0};
  }
  // One small, flushed append per completed analysis. No in-memory transcript or second database.
  function append({started,goal,step,assessment,summary,at}){
    if(!validId(at) || !Object.hasOwn(labels,assessment))throw Error('Invalid observation');
    checkFolder(true);
    const {file,size}=fileFor(started);
    const head=size?'':'# 注意力回顾 · '+plain(goal,180)+'\n\n开始于 '+stamp(started)+
      '（本地时间）  \n以下是 AI 对屏幕的观察，页码与内容请以原材料为准。\n\n'+
      '| 观察时间 | 当前步骤 | 画面判断 | 学习内容与位置 |\n| --- | --- | --- | --- |\n';
    const row='| '+[stamp(at),plain(step,180),labels[assessment],safeSummary(assessment,summary) || '—'].join(' | ')+' |\n';
    const fd=fs.openSync(file,'a',0o600);
    try{fs.writeFileSync(fd,head+row,'utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }
  function list(){
    if(!checkFolder(false))return [];
    return fs.readdirSync(folder,{withFileTypes:true}).filter(d=>d.isFile() && /^study-[1-9]\d{0,15}\.md$/.test(d.name))
      .map(d=>Number(d.name.slice(6,-3))).filter(validId).sort((a,b)=>b-a);
  }
  function read(started){
    if(!validId(started))return {status:'invalid_task'};
    if(!checkFolder(false))return {status:'empty'};
    const {file,size}=fileFor(started);
    if(!size)return {status:'empty'};
    const fd=fs.openSync(file,'r');
    function chunk(offset,len){
      const b=Buffer.alloc(Math.min(size,len));
      return b.toString('utf8',0,fs.readSync(fd,b,0,b.length,offset));
    }
    try{
      const goal=chunk(0,1024).split(/\r?\n/)[0].replace(/^# (?:学习记忆|注意力回顾) · /,'');
      const lines=chunk(Math.max(0,size-recentBytes),recentBytes).split(/\r?\n/);
      const entries=[];
      for(const line of lines){
        if(!/^\| \d{4}-\d\d-\d\d \d\d:\d\d:\d\d \| /.test(line) || line.length>1200)continue;
        const [,at,step,label,summary,tail]=line.split('|').map(s=>s.trim());
        if(tail!=='' || !Object.values(labels).includes(label))continue;
        entries.push({at,step,label,summary:summary==='—'?'':summary});
      }
      const doc={status:'ok',started,goal,entries:entries.slice(-100),truncated:size>recentBytes || entries.length>100};
      doc.review=buildReview(doc,size);
      if(doc.review)doc.review.lines=doc.review.repeats.slice(0,5).map(repeatLabel);
      doc.savedReview=null;
      try{
        const sidecar=fileFor(started,'review');
        if(sidecar.size>32*1024)throw Error('Large review');
        if(sidecar.size)doc.savedReview=parseReview(fs.readFileSync(sidecar.file,'utf8'),doc.review?.digest);
        else if(fs.existsSync(sidecar.file))doc.reviewBlocked=true;
      }catch{doc.reviewBlocked=true;}
      return doc;
    }finally{fs.closeSync(fd);}
  }
  function saveReview(input){
    const doc=read(input?.started);
    if(doc.status!=='ok')return {status:doc.status};
    if(doc.reviewBlocked)return {status:'protected'};
    if(!doc.review || doc.review.digest!==input.digest || (doc.savedReview?.version ?? null)!==input.version)
      return {status:'changed'};
    const draft=sanitizeDraft(input);
    if(!draft)return {status:'invalid_input'};
    const {file}=fileFor(input.started,'review');
    const text=formatReview(doc,draft);
    const savedReview=parseReview(text,doc.review.digest);
    const tmp=file+'.'+randomUUID()+'.tmp';
    fs.writeFileSync(tmp,text,{flag:'wx',mode:0o600});
    try{
      if(doc.savedReview)fs.renameSync(tmp,file);
      else fs.copyFileSync(tmp,file,fs.constants.COPYFILE_EXCL);
    }finally{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}
    return {status:'ok',savedReview};
  }
  return {append,list,read,saveReview,directory(){checkFolder(true);return folder;}};
}
module.exports={createScreenMemory,safeSummary,validId};
