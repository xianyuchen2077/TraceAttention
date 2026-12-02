'use strict';
const {LOCAL_AI_FILE}=require('./ai-local-config.cjs');
function bindAIIPC({ipcMain,ownsPanel,settings,service,engine,getMaterialForUpload,networkEnabled=true}){
  const rejected=()=>({ok:false,code:'SENDER_REJECTED',error:'只有学习面板可以使用 AI 辅助。'});
  const publicSettings=()=>({...settings.publicState(),simulationOnly:!networkEnabled});
  ipcMain.handle('study:ai-settings',event=>ownsPanel(event)?{ok:true,settings:publicSettings()}:rejected());
  ipcMain.handle('study:ai-save-settings',async(event,input)=>{
    if(!ownsPanel(event))return rejected();
    const current=publicSettings();
    if(current.fileManaged)return {ok:false,code:'AI_SETTINGS',error:'请编辑 '+LOCAL_AI_FILE+' 并重启 StudyPet。',settings:current};
    service.cancel();
    try{return {ok:true,settings:{...await settings.save(input),simulationOnly:!networkEnabled}};}catch{return {ok:false,code:'AI_SETTINGS',error:'设置未能保存。请检查密钥格式；加密不可用时可取消本机保存。',settings:publicSettings()};}
  });
  ipcMain.handle('study:ai-cancel',(event,id)=>ownsPanel(event)?{ok:true,cancelled:service.cancel(typeof id==='string'?id:undefined)}:rejected());
  ipcMain.handle('study:ai-request',async(event,input)=>{
    if(!ownsPanel(event))return rejected();
    if(!networkEnabled)return {ok:false,code:'AI_SIMULATION_ONLY',error:'当前版本使用模拟建议，没有调用真实 API。'};
    if(!input||typeof input!=='object'||Array.isArray(input)||JSON.stringify(input).length>24000||!input.context||typeof input.context!=='object'||Array.isArray(input.context))return {ok:false,code:'AI_INVALID_INPUT',error:'本次发送内容格式不正确或过长。'};
    if(input.consent!==true)return {ok:false,code:'AI_CONSENT_REQUIRED',error:'请先查看本次发送内容，再确认发送。'};
    if(input.kind==='plan'&&(input.draftId!=null||input.materialId!=null)){
      const lookup=()=>engine.snapshot().intentDrafts?.find(item=>item.id===input.draftId&&item.status!=='confirmed');
      const draft=lookup();
      const materialId=typeof input.materialId==='string'?input.materialId:'';
      const stale={ok:false,code:'AI_STALE',error:'草稿里的课件已改变，请返回任务入口重新确认。'};
      if(!draft||(draft.materialLibraryId||'')!==materialId)return stale;
      if(materialId){
        let material;
        try{material=await getMaterialForUpload(materialId);}catch{}
        if(!material||material.id!==materialId)return {ok:false,code:'MATERIAL_NOT_FOUND',error:'找不到要发送的课件，请重新导入或选择。'};
        if(lookup()?.materialLibraryId!==materialId)return stale;
        const {kind,requestId,consent,context}=input;
        return service.request({kind,requestId,consent,context:{...context,materialMode:'external'}},{material});
      }
    }
    if(input.kind==='review'){
      const s=engine.snapshot(),t=s.tasks.find(t=>t.id===input.taskId&&t.id===s.activeTaskId);
      if(!t)return {ok:false,code:'AI_STALE',error:'当前任务已改变，请重新打开自己的回顾。'};
      if(t.caseId)return {ok:false,code:'AI_SIMULATION_ONLY',error:'内置教程案例使用本地回顾。'};
      const draft=input.reflectionId?[s.reflectionDrafts?.[t.id],...(s.reflectionDraftArchive||[]),...(s.reflections||[])].find(v=>v?.id===input.reflectionId&&v.taskId===t.id):null;
      if(input.reflectionId&&!draft)return {ok:false,code:'AI_STALE',error:'这份回顾已经改变，请重新打开。'};
      const ids=new Set((Array.isArray(input.context.evidence)?input.context.evidence:[]).map(v=>v?.id));
      input={...input,context:{...input.context,goal:draft?.contextGoal||t.title,action:draft?.contextAction??(t.steps.find(v=>v.id===t.currentStepId)?.text||''),successCheck:draft?.contextSuccessCheck??(t.successCheck||''),evidence:s.events.filter(v=>ids.has(v.id)&&v.taskId===t.id&&(!draft||v.roundId===draft.roundId)&&!v.hidden&&!v.inaccurate).map(v=>({id:v.id,time:v.time||'',observation:v.observation,explanation:v.explanation||'',source:v.source}))}};
    }
    return service.request(input);
  });
}
module.exports={bindAIIPC};
