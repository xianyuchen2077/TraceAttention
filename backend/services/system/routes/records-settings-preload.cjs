'use strict';
const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('traceattentionSettings', {
  research: (action,input)=>ipcRenderer.invoke('traceattention:research',action,input),
  memorySave: input=>ipcRenderer.invoke('traceattention:memorySave',input),
  memoryReview: input=>ipcRenderer.invoke('traceattention:memoryReview',input),
  memoryRead: id=>ipcRenderer.invoke('traceattention:memoryRead',id),
  memoryList: ()=>ipcRenderer.invoke('traceattention:memoryList'),
  memoryFolder: ()=>ipcRenderer.invoke('traceattention:memoryFolder'),
  visionStatus: () => ipcRenderer.invoke('traceattention:visionStatus'),
  visionConfigure: ({endpoint, model, protocol, key, expectedRevision}) =>
    ipcRenderer.invoke('traceattention:visionConfigure', {endpoint, model, protocol, key, expectedRevision}),
  visionClear: ({expectedRevision} = {}) => ipcRenderer.invoke('traceattention:visionClear', {expectedRevision}),
  onShowRecords(callback) {
    if (typeof callback !== 'function') return;
    const handler = (_,tab) => callback(tab==='api'?'api':'records');
    ipcRenderer.on('traceattention:showRecords', handler);
    return () => ipcRenderer.removeListener('traceattention:showRecords', handler);
  },
  onVisionConfigChanged(callback) {
    if (typeof callback !== 'function') return;
    const handler = (_event, revision) => callback(revision);
    ipcRenderer.on('traceattention:visionConfigChanged',handler);
    return () => ipcRenderer.removeListener('traceattention:visionConfigChanged',handler);
  }
});
