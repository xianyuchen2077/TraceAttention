function bindLearningRoutes({ipcMain, owned, senderError, engine, windows}) {
  const targets=new Set(['home','guide','plan','study','resume','tasks','feedback','reflection','preferences','case']);
  ipcMain.handle('study:get-state',event=>owned(event)?{ok:true,state:engine.snapshot()}:senderError());
  ipcMain.handle('study:dispatch',async(event,action,payload={})=>{
    if(!owned(event))return senderError();
    if(typeof action!=='string'||action.length>70||!payload||typeof payload!=='object'||Array.isArray(payload)||JSON.stringify(payload).length>60000)return {ok:false,error:'操作内容太长或格式不正确',code:'INVALID_INPUT',state:engine.snapshot()};
    const before=engine.snapshot().invitation;
    const result=await engine.dispatch(action,payload);
    if(action==='invitation.respond'&&payload.response==='accept'&&before)windows.openPanel(before.node==='resume'?'resume':'reflection');
    // 学习者点了“我回来了”才打开面板：回到当前小步，不再替他觉得已经专注。
    if(action==='focus.respond'&&payload.response==='back')windows.openPanel(result.data?.mode==='idle'?'home':'study');
    return result;
  });
  ipcMain.on('study:open-panel',(event,target)=>{
    if(!owned(event))return;
    const panel=windows.getWindows().panel;
    const restored=targets.has(engine.snapshot().runtime.view)?engine.snapshot().runtime.view:'home';
    windows.openPanel(target===undefined?(panel&&!panel.isDestroyed()?null:restored):(targets.has(target)?target:'home'));
  });
  ipcMain.on('study:pet-menu',event=>{if(owned(event))windows.showPetMenu();});
  ipcMain.on('study:pet-drag-start',event=>{if(owned(event))windows.startPetDrag();});
  ipcMain.on('study:pet-drag-end',event=>{if(owned(event))windows.endPetDrag();});
}
module.exports = { bindLearningRoutes };
