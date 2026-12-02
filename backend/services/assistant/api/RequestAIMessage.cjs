'use strict';
class RequestAIMessage {
  static channel = 'study:ai-request';

  constructor(input) {
    this.input = input;
  }

  async plan({ service, engine, networkEnabled }) {
    let input = this.input;
    if(!networkEnabled)return {ok:false,code:'AI_SIMULATION_ONLY',error:'当前版本使用模拟建议，没有调用真实 API。'};
    if(!input||typeof input!=='object'||Array.isArray(input)||JSON.stringify(input).length>24000||!input.context||typeof input.context!=='object'||Array.isArray(input.context))return {ok:false,code:'AI_INVALID_INPUT',error:'本次发送内容格式不正确或过长。'};
    if(input.kind==='review'){
      const s=engine.snapshot(),t=s.tasks.find(t=>t.id===input.taskId&&t.id===s.activeTaskId);
      if(!t)return {ok:false,code:'AI_STALE',error:'当前任务已改变，请重新打开自己的回顾。'};
      const draft=input.reflectionId?[s.reflectionDrafts?.[t.id],...(s.reflectionDraftArchive||[]),...(s.reflections||[])].find(v=>v?.id===input.reflectionId&&v.taskId===t.id):null;
      if(input.reflectionId&&!draft)return {ok:false,code:'AI_STALE',error:'这份回顾已经改变，请重新打开。'};
      const ids=new Set((Array.isArray(input.context.evidence)?input.context.evidence:[]).map(v=>v?.id));
      input={...input,context:{...input.context,goal:draft?.contextGoal||t.title,action:draft?.contextAction??(t.steps.find(v=>v.id===t.currentStepId)?.text||''),successCheck:draft?.contextSuccessCheck??(t.successCheck||''),evidence:s.events.filter(v=>ids.has(v.id)&&v.taskId===t.id&&(!draft||v.roundId===draft.roundId)&&!v.hidden&&!v.inaccurate).map(v=>({id:v.id,time:v.time||'',observation:v.observation,explanation:v.explanation||'',source:v.source}))}};
    }
    return service.request(input);
  }
}
module.exports = RequestAIMessage;
