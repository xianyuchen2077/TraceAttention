'use strict';
const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('traceattentionSettings', {
  visionStatus: () => ipcRenderer.invoke('traceattention:visionStatus'),
  visionConfigure: ({endpoint, model, protocol, key, expectedRevision}) =>
    ipcRenderer.invoke('traceattention:visionConfigure', {endpoint, model, protocol, key, expectedRevision}),
  visionClear: ({expectedRevision} = {}) => ipcRenderer.invoke('traceattention:visionClear', {expectedRevision}),
  onShowRecords(callback) {
    if (typeof callback !== 'function') return;
    const handler = () => callback();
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
