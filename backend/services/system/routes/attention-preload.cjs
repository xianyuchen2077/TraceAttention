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
  publishStatus: ({state, reminder, reminderReason, reaction, trail}) => ipcRenderer.invoke('traceattention:publishStatus', {state, reminder, reminderReason, reaction, trail}),
  setTickEnabled: enabled => ipcRenderer.invoke('traceattention:setTickEnabled', enabled === true),
  onStatus: subscribe('status'), onTick: subscribe('tick'), onOpenReminder: subscribe('openReminder'),
  ...(process.platform === 'darwin' ? {openRecordingSettings:invoke('openRecordingSettings'),
    permissionStatus:invoke('permissionStatus'), revealCurrentApp:invoke('revealCurrentApp')} : {}),
  sample: invoke('sample'), requestPermission: invoke('requestPermission'),
  visionStatus: invoke('visionStatus'), visionStop: invoke('visionStop'), visionClear: ({expectedRevision} = {}) => ipcRenderer.invoke('traceattention:visionClear', {expectedRevision}),
  visionConfigure: ({endpoint, model, protocol, key, expectedRevision}) => ipcRenderer.invoke('traceattention:visionConfigure', {endpoint, model, protocol, key, expectedRevision}),
  visionStart: ({goal, step, displayId, expectedRevision}) => ipcRenderer.invoke('traceattention:visionStart', {goal, step, displayId, expectedRevision}),
  onVisionConfigChanged: subscribe('visionConfigChanged'),
  visionAnalyze: invoke('visionAnalyze'), onVisionStopped: subscribe('visionStopped'),
  openPanel: invoke('openPanel'), hidePanel: invoke('hidePanel'), closePanel: invoke('hidePanel'), openRecords: invoke('openRecords'),
  rememberTarget:token=>ipcRenderer.invoke('traceattention:rememberTarget',token),
  lockSwitchOrigin:token=>ipcRenderer.invoke('traceattention:lockSwitchOrigin',token),
  clearSwitchOrigin:token=>ipcRenderer.invoke('traceattention:clearSwitchOrigin',token),
  restoreTarget:token=>ipcRenderer.invoke('traceattention:restoreTarget',token), clearTarget:invoke('clearTarget'),
  startDrag: (x, y) => ipcRenderer.send('traceattention:dragStart', x, y),
  moveDrag: (x, y) => ipcRenderer.send('traceattention:dragMove', x, y),
  endDrag: () => ipcRenderer.send('traceattention:dragEnd')
});
