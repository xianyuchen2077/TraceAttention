'use strict';
// One contract for the main-process adapter and persisted suggestion drafts.
function invalid(message='AI 内容格式不正确，请修改输入后重试。',code='AI_INVALID_INPUT'){const error=Error(message);error.code=code;return error;}
function string(value,max,required=false){
  if(value==null&&!required)return '';
  if(typeof value!=='string'||value.length>max||required&&!value.trim())throw invalid();
  return value.trim();
}
function normalizeInput(input){
  if(!input||!['plan','review'].includes(input.kind)||!input.context||typeof input.context!=='object'||Array.isArray(input.context))throw invalid();
  const c=input.context,context={};
  const fields=input.kind==='plan'?{intent:5000,priorKnowledge:1000,difficulty:1000,goal:1000,action:1000,successCheck:1000}:{goal:1000,action:1000,successCheck:1000,selfReport:5000,uncertainty:2000,nextIntent:1000};
  for(const [key,max] of Object.entries(fields))context[key]=string(c[key],max,input.kind==='plan'&&key==='intent');
  if(input.kind==='plan'){
    context.materialMode=c.materialMode==='os-example'?'os-example':'external';
    context.variant=['smaller','other'].includes(c.variant)?c.variant:'start';
  }else{
    if(!['stage','end'].includes(c.phase))throw invalid();context.phase=c.phase;
    if(c.evidence!==undefined&&!Array.isArray(c.evidence))throw invalid();
    if((c.evidence?.length||0)>8)throw invalid('一次最多选择 8 条过程线索。');
    context.evidence=(c.evidence||[]).map(v=>({id:string(v?.id,100,true),time:string(v.time,60),observation:string(v.observation,1000,true),explanation:string(v.explanation,1000),source:v.source==='seed'?'预置示例，非真实监测':'本轮模拟操作，非桌面监测'}));
  }
  if(JSON.stringify(context).length>18000)throw invalid('本次发送内容较多，请精简自己的文字或减少线索。');
  return {kind:input.kind,context};
}
function validateResult(kind,value){
  const fail=()=>{throw invalid('AI 返回的内容不完整或格式不符合要求，原稿仍保留。','AI_INVALID_RESPONSE');};
  if(!value||typeof value!=='object'||Array.isArray(value))fail();
  const s=(key,max,required=false)=>{try{return string(value[key],max,required);}catch{fail();}};
  if(kind==='plan'){
    if(!Array.isArray(value.steps)||value.steps.length<2||value.steps.length>4)fail();
    const steps=value.steps.map(v=>{try{return {action:string(v?.action,500,true),check:string(v?.check,500,true)};}catch{fail();}});
    return {goal:s('goal',500,true),why:s('why',600,true),successCheck:s('successCheck',600,true),steps};
  }
  if(kind!=='review')fail();
  // All keys required, even if the learner supplied no text and summary is empty.
  for(const key of ['summary','uncertainty','nextStep','question','adjustment'])if(typeof value[key]!=='string')fail();
  return {summary:s('summary',3000),uncertainty:s('uncertainty',1500),nextStep:s('nextStep',800),question:s('question',800,true),adjustment:s('adjustment',800)};
}
module.exports = { normalizeInput, validateResult };
