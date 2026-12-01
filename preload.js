const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', {
  startSession: () => ipcRenderer.invoke('session:start'),
  getSession: () => ipcRenderer.invoke('session:get'),
  saveProject: (p) => ipcRenderer.invoke('project:save', p),
  loadProject: () => ipcRenderer.invoke('project:load'),
  exportPng: (dataUrl, suggested) => ipcRenderer.invoke('png:export', dataUrl, suggested),
});