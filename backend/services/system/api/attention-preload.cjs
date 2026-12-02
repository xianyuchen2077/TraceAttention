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
  publishStatus: ({state, reminder, reminderReason}) => ipcRenderer.invoke('traceattention:publishStatus', {state, reminder, reminderReason}),
  setTickEnabled: enabled => ipcRenderer.invoke('traceattention:setTickEnabled', enabled === true),
  onStatus: subscribe('status'), onTick: subscribe('tick'), onOpenReminder: subscribe('openReminder'),
  ...(process.platform === 'darwin' ? {openRecordingSettings:invoke('openRecordingSettings'),
    permissionStatus:invoke('permissionStatus'), revealCurrentApp:invoke('revealCurrentApp')} : {}),
  sample: invoke('sample'), requestPermission: invoke('requestPermission'),
  openPanel: invoke('openPanel'), hidePanel: invoke('hidePanel'), closePanel: invoke('hidePanel'), openRecords: invoke('openRecords'),
  rememberTarget:token=>ipcRenderer.invoke('traceattention:rememberTarget',token),
  lockSwitchOrigin:token=>ipcRenderer.invoke('traceattention:lockSwitchOrigin',token),
  clearSwitchOrigin:token=>ipcRenderer.invoke('traceattention:clearSwitchOrigin',token),
  restoreTarget:token=>ipcRenderer.invoke('traceattention:restoreTarget',token), clearTarget:invoke('clearTarget'),
  startDrag() {
    ipcRenderer.send('traceattention:dragStart');
    const move = () => ipcRenderer.send('traceattention:dragMove');
    const stop = () => {
      ipcRenderer.send('traceattention:dragEnd');
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('blur', stop);
    };
    window.addEventListener('pointercancel', stop);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('blur', stop);
  }
});
