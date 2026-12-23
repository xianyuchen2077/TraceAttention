'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {safeSummary, validId} = require('./screen-memory.cjs');
const {scenes, marks} = require('../../../../frontend/pages/attention/rhythm.js');

// Only these codes and bounded numbers can cross the logging boundary.
// The optional observation summary is checked separately. Never serialize a UI event or task.
const labels = {
  test_start:'开始测试', test_stop:'结束测试', app_quit:'退出应用',
  task_start:'开始任务', task_resume:'续接任务', task_edit:'调整计划', task_pause:'暂停任务',
  step_done:'完成步骤', step_undo:'撤销步骤', branch:'切换旁支',
  report_save:'保存任务回顾', report_skip:'跳过保存', review_save:'保存复盘',
  window_switch:'切换窗口', rhythm_open:'查看我的节奏', vision_start:'开始分析', vision_stop:'停止分析',
  observation:'画面判断', vision_error:'分析失败', reminder:'发出提醒', response:'回应提醒',
  mark:'个人标记', mark_clear:'取消标记'
};
const reasons = {visual:'画面核对', activity:'窗口切换', timed:'定时检查'};
const modes = {explore:'发散探索',recall:'学习回忆',deliver:'完成交付'};
const responses = {
  custom:'自定义回应',
  misclassified:'判断有误',thinking:'在思考',exploring:'查资料',stuck:'卡住了',continuing:'还在做',
  refocus:'回到任务',distracted:'走神了',help:'需要帮助',pause:'休息或切换',back:'跳过',later:'稍后提醒'
};
const groups = {
  attention:['observation','vision_start','vision_stop','vision_error','mark','mark_clear','rhythm_open'],
  prompts:['reminder','response'],
  tasks:['task_start','task_resume','task_edit','task_pause','step_done','step_undo','branch','report_save','report_skip','review_save']
};
const schema = `
  PRAGMA user_version=1;
  CREATE TABLE IF NOT EXISTS tests(
    test_id TEXT PRIMARY KEY, participant TEXT NOT NULL, started_ms INTEGER NOT NULL,
    ended_ms INTEGER, status TEXT NOT NULL, summaries INTEGER NOT NULL, build TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS events(
    id INTEGER PRIMARY KEY, test_id TEXT NOT NULL REFERENCES tests(test_id) ON DELETE CASCADE,
    at_ms INTEGER NOT NULL, round_ms INTEGER, event TEXT NOT NULL, label TEXT NOT NULL,
    mode TEXT, completed INTEGER, skipped INTEGER, assessment TEXT, scene TEXT,
    mark TEXT, reason TEXT, response TEXT, reference_ms INTEGER, interval_s INTEGER,
    multi_frame INTEGER, summary TEXT
  );
  CREATE INDEX IF NOT EXISTS test_time ON events(test_id,id);
  CREATE VIEW IF NOT EXISTS timeline AS
    SELECT t.participant, strftime('%Y-%m-%dT%H:%M:%fZ',e.at_ms/1000.0,'unixepoch') AS time_utc,
      e.* FROM events e JOIN tests t USING(test_id);
  CREATE VIEW IF NOT EXISTS attention_reviews AS
    SELECT * FROM timeline WHERE event IN ('observation','mark','mark_clear','reminder','response','report_save','review_save');
`;
function open(file){
  const {Database}=require('node-sqlite3-wasm');
  const info=fs.lstatSync(file,{throwIfNoEntry:false});
  if(info && (!info.isFile() || info.nlink!==1))throw Error('Invalid data file');
  if(!info)fs.closeSync(fs.openSync(file,'wx',0o600));
  const db=new Database(file);
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA foreign_keys=ON;');
    if(db.get('PRAGMA user_version').user_version>1)throw Error('Newer database');
    db.exec(schema);
    return db;
  }catch(error){db.close();throw error;}
}
function transaction(db,work){
  db.exec('BEGIN IMMEDIATE');
  try{work();db.exec('COMMIT');}catch(error){if(db.inTransaction)db.exec('ROLLBACK');throw error;}
}
const code=(dictionary,key)=>typeof key==='string' && Object.hasOwn(dictionary,key)?key:null;
const count=n=>Number.isSafeInteger(n) && n>=0 && n<=1000000 ? n : null;
function csvCell(value){
  let text=String(value??'');
  if(typeof value==='string' && /^[\s\uFEFF]*[=+@-]/.test(text))text="'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}
function describe(row){
  const parts=[modes[row.mode],scenes[row.scene],marks[row.mark],reasons[row.reason],responses[row.response]];
  if(row.interval_s)parts.push(row.interval_s+' 秒',row.multi_frame?'连续画面':'单帧');
  if(row.completed!=null)parts.push('完成 '+row.completed+' 步','跳过 '+row.skipped+' 步');
  if(row.reference_ms && row.event==='response')parts.push('用时 '+Math.max(0,Math.round((row.at_ms-row.reference_ms)/1000))+' 秒');
  if(row.summary)parts.push(row.summary);
  return parts.filter(Boolean).join(' · ');
}
function createResearchData(folder,build='dev',clock=Date.now){
  const file=path.join(folder,'traceattention.sqlite');
  let db,active=null,failed=false;
  function connect(){
    if(db)return db;
    fs.mkdirSync(folder,{recursive:true,mode:0o700});
    if(!fs.lstatSync(folder).isDirectory())throw Error('Invalid data directory');
    const connection=open(file);
    try{
      // Recording consent never carries over to the next launch, including after a crash.
      connection.exec(`UPDATE tests SET status='interrupted',
        ended_ms=COALESCE((SELECT MAX(at_ms) FROM events WHERE events.test_id=tests.test_id),started_ms)
        WHERE status='recording'`);
    }catch(error){connection.close();throw error;}
    db=connection;
    return db;
  }
  function insert(test,data,now){
    const {event}=data;
    const observation=event==='observation';
    const assessment=observation && ['aligned','mixed','off_task','uncertain'].includes(data.assessment)?data.assessment:null;
    const scene=code(scenes,data.scene);
    const interval=[10,60,180,300,600].includes(data.interval)?data.interval:null;
    const reference=validId(data.reference)?data.reference:null;
    const summary=observation && test.summaries && data.journal===true?
      safeSummary(assessment,data.summary):'';
    db.run(`INSERT INTO events(test_id,at_ms,round_ms,event,label,mode,completed,skipped,assessment,scene,
      mark,reason,response,reference_ms,interval_s,multi_frame,summary)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,[
      test.id,now,validId(data.round)?data.round:null,event,labels[event],code(modes,data.mode),
      count(data.completed),count(data.skipped),assessment,scene,
      event==='mark'?code(marks,data.mark):null,code(reasons,data.reason),
      event==='response'?code(responses,data.response):null,reference,interval,
      interval?Number(data.multiFrame===true):null,summary || null
    ]);
  }
  function start(options){
    const participant=options?.participant;
    if(active || typeof participant!=='string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,23}$/.test(participant)
      || /^sk-/i.test(participant))return {status:'invalid_input'};
    const test={id:randomUUID(),participant,summaries:options.summaries===true,started:clock()};
    transaction(connect(),()=>{
      db.run('INSERT INTO tests VALUES (?,?,?,NULL,?,?,?)',
        [test.id,participant,test.started,'recording',Number(test.summaries),build]);
      insert(test,{event:'test_start'},test.started);
    });
    active=test;failed=false;
    return {status:'ok',active};
  }
  function record(data){
    if(!active || !code(labels,data?.event) || ['test_start','test_stop','app_quit'].includes(data.event))return false;
    if(data.event==='observation' && (!code(scenes,data.scene) ||
      !['aligned','mixed','off_task','uncertain'].includes(data.assessment) || data.reference<active.started))return false;
    try{insert(active,data,clock());return true;}
    catch{failed=true;return false;}
  }
  function stop(id,exit=false){
    if(!active || active.id!==id)return {status:'changed'};
    const test=active;
    active=null;
    const now=clock();
    try{
      transaction(db,()=>{
        insert(test,{event:exit?'app_quit':'test_stop'},now);
        db.run('UPDATE tests SET ended_ms=?,status=? WHERE test_id=?',[now,failed?'incomplete':'stopped',id]);
      });
    }catch{failed=true;return {status:'unavailable'};}
    return {status:'ok'};
  }
  function query({test='',group='',page=0}={}){
    connect();
    if(test==='latest')test=db.get('SELECT test_id FROM tests ORDER BY started_ms DESC,rowid DESC LIMIT 1')?.test_id || '';
    if(typeof test!=='string' || (group!=='' && !code(groups,group)) || count(page)===null)
      return {status:'invalid_input'};
    const tests=db.all('SELECT * FROM tests ORDER BY started_ms DESC,rowid DESC');
    const args=test?[test]:[];
    const clauses=test?['test_id=?']:[];
    if(group){clauses.push('event IN ('+groups[group].map(()=>'?').join(',')+')');args.push(...groups[group]);}
    const where=clauses.length?' WHERE '+clauses.join(' AND '):'';
    const {total}=db.get('SELECT COUNT(*) AS total FROM events'+where,args);
    const limit=30;
    const rows=db.all('SELECT * FROM timeline'+where+' ORDER BY id DESC LIMIT ? OFFSET ?',[...args,limit,page*limit]);
    return {status:'ok',active,failed,tests,test,total,limit,rows:rows.map(row=>({...row,detail:describe(row)}))};
  }
  function exportFile(dest,format,test){
    connect();
    if(!['sqlite','csv'].includes(format) || typeof test!=='string' ||
      (test && !db.get('SELECT 1 FROM tests WHERE test_id=?',[test])))throw Error('Invalid scope');
    if(!dest.toLowerCase().endsWith('.'+format) || path.resolve(dest).toLowerCase()===path.resolve(file).toLowerCase())
      throw Error('Invalid destination');
    const existing=fs.lstatSync(dest,{throwIfNoEntry:false});
    if(existing && (!existing.isFile() || existing.nlink!==1 || fs.statSync(file).ino===existing.ino))throw Error('Protected destination');
    const temp=dest+'.'+randomUUID()+'.tmp';
    const where=test?' WHERE test_id=?':'',args=test?[test]:[];
    try{
      if(format==='sqlite'){
        // Copy rows into a fresh database. Deleting other participants from a copy could leak free pages.
        const snapshot=open(temp);
        try{
          snapshot.run('ATTACH DATABASE ? AS source',[file]);
          for(const table of ['tests','events'])
            snapshot.run('INSERT INTO main.'+table+' SELECT * FROM source.'+table+where,args);
        }finally{snapshot.close();}
      }else{
        const fd=fs.openSync(temp,'wx',0o600);
        try{
          const columns=db.all('PRAGMA table_info(timeline)').map(row=>row.name);
          fs.writeFileSync(fd,'\ufeff'+columns.join(',')+'\r\n');
          let after=0;
          for(;;){
            const batch=db.all('SELECT * FROM timeline'+where+(test?' AND':' WHERE')+' id>? ORDER BY id LIMIT 500',[...args,after]);
            if(!batch.length)break;
            fs.writeFileSync(fd,batch.map(row=>columns.map(c=>csvCell(row[c])).join(',')+'\r\n').join(''));
            after=batch.at(-1).id;
          }
        }finally{fs.closeSync(fd);}
      }
      fs.renameSync(temp,dest);
    }finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
  }
  function close(){
    if(active)stop(active.id,true);
    if(db)db.close();
    db=null;
  }
  return {start,stop,record,query,exportFile,close,
    state:()=>({active,failed}),directory:()=>{connect();return folder;}};
}
module.exports={createResearchData};
