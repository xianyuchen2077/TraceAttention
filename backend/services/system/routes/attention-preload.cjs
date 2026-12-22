'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const invoke = name => () => ipcRenderer.invoke('traceattention:' + name);
const subscribe = name => fn => {
  if (typeof fn !== 'function') return;
  const handler = (_, value) => fn(value);
  ipcRenderer.on('traceattention:' + name, handler);
  return () => ipcRenderer.removeListener('traceattention:' + name, handler);
};
contextBridge.exposeInMainWorld('traceattention', {
  researchState:invoke('researchState'),
  onResearchState:subscribe('researchState'),
  researchEvent:(id,data)=>ipcRenderer.send('traceattention:researchEvent',id,data),
  scalePanel: percent=>ipcRenderer.invoke('traceattention:scalePanel',percent),
  onPanelScaleChanged:subscribe('panelScaleChanged'),
  publishStatus: ({state, reminder, reminderReason, reaction, trail}) => ipcRenderer.invoke('traceattention:publishStatus', {state, reminder, reminderReason, reaction, trail}),
  setTickEnabled: enabled => ipcRenderer.invoke('traceattention:setTickEnabled', enabled === true),
  onStatus: subscribe('status'), onTick: subscribe('tick'), onOpenReminder: subscribe('openReminder'),
  ...(process.platform === 'darwin' ? {openRecordingSettings:invoke('openRecordingSettings'),
    permissionStatus:invoke('permissionStatus'), revealCurrentApp:invoke('revealCurrentApp')} : {}),
  sample: invoke('sample'), requestPermission: invoke('requestPermission'),
  visionStatus: invoke('visionStatus'), visionStop: invoke('visionStop'), visionClear: ({expectedRevision} = {}) => ipcRenderer.invoke('traceattention:visionClear', {expectedRevision}),
  visionConfigure: ({endpoint, model, protocol, key, expectedRevision}) => ipcRenderer.invoke('traceattention:visionConfigure', {endpoint, model, protocol, key, expectedRevision}),
  visionStart: ({goal, step, displayId, expectedRevision, memory, started, multiFrame, intervalSeconds}) => ipcRenderer.invoke('traceattention:visionStart',
    {goal, step, displayId, expectedRevision, intervalSeconds, ...(multiFrame===true?{multiFrame:true}:{}), ...(memory===true?{memory:true,started}:{})}),
  memoryRead: id=>ipcRenderer.invoke('traceattention:memoryRead',id),
  onVisionConfigChanged: subscribe('visionConfigChanged'),
  visionAnalyze: progress=>ipcRenderer.invoke('traceattention:visionAnalyze',
    progress?{step:progress.step,started:progress.started,stepIndex:progress.stepIndex}:undefined), onVisionStopped: subscribe('visionStopped'),
  openPanel: invoke('openPanel'), hidePanel: invoke('hidePanel'), closePanel: invoke('hidePanel'), openRecords: invoke('openRecords'),
  rememberTarget:token=>ipcRenderer.invoke('traceattention:rememberTarget',token),
  lockSwitchOrigin:token=>ipcRenderer.invoke('traceattention:lockSwitchOrigin',token),
  clearSwitchOrigin:token=>ipcRenderer.invoke('traceattention:clearSwitchOrigin',token),
  restoreTarget:token=>ipcRenderer.invoke('traceattention:restoreTarget',token), clearTarget:invoke('clearTarget'),
  startDrag: (x, y) => ipcRenderer.send('traceattention:dragStart', x, y),
  moveDrag: (x, y) => ipcRenderer.send('traceattention:dragMove', x, y),
  endDrag: () => ipcRenderer.send('traceattention:dragEnd')
});
