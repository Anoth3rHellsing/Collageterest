'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  fetchBoard: (opts) => ipcRenderer.invoke('pinterest:fetchBoard', opts),
  listBoards: () => ipcRenderer.invoke('pinterest:listBoards'),
  getToken: () => ipcRenderer.invoke('settings:getToken'),
  setToken: (token) => ipcRenderer.invoke('settings:setToken', token),
  downloadImages: (list) => ipcRenderer.invoke('images:download', list),
  readLocalFiles: (paths) => ipcRenderer.invoke('files:readLocal', paths),
  pickImages: () => ipcRenderer.invoke('files:pickImages'),
  saveFile: (opts) => ipcRenderer.invoke('files:save', opts),
  pickFolder: () => ipcRenderer.invoke('files:pickFolder'),
  saveInFolder: (opts) => ipcRenderer.invoke('files:saveInFolder', opts),
  openFolder: () => ipcRenderer.invoke('files:openFolder'),
  openProject: () => ipcRenderer.invoke('files:openProject'),
  consumePendingOpen: () => ipcRenderer.invoke('files:consumePendingOpen'),
  copyImage: (data) => ipcRenderer.invoke('clipboard:writeImage', data),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  clearCache: () => ipcRenderer.invoke('cache:clear'),
  setUnsaved: (value) => ipcRenderer.send('app:setUnsaved', value),
  saveCloseDone: (ok) => ipcRenderer.send('app:saveCloseDone', ok),
  getUpdate: () => ipcRenderer.invoke('update:get'),
  runUpdate: () => ipcRenderer.invoke('update:act'),
  onUpdate: (cb) => ipcRenderer.on('update', (_e, state) => cb(state)),
  appInfo: () => ipcRenderer.invoke('app:info'),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file) || null;
    } catch {
      return null;
    }
  },
  onProgress: (cb) => ipcRenderer.on('progress', (_e, p) => cb(p)),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, action) => cb(action)),
});
