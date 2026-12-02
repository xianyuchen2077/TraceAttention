'use strict';
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('studyMaterialReader',Object.freeze({
  get:()=>ipcRenderer.invoke('study:material-reader-data')
}));
