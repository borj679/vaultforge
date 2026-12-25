'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('vf', {
  // window controls
  minimize: () => ipcRenderer.send('win:minimize'),
  maximize: () => ipcRenderer.send('win:maximize'),
  close: () => ipcRenderer.send('win:close'),
  onWinState: (cb) => ipcRenderer.on('win:state', (_e, p) => cb(p)),

  // settings + saved session
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (o) => ipcRenderer.invoke('settings:set', o),
  sessionStatus: () => ipcRenderer.invoke('session:status'),
  clearSession: () => ipcRenderer.invoke('session:clear'),
  revealSessions: () => ipcRenderer.invoke('session:reveal'),

  // updates
  appVersion: () => ipcRenderer.invoke('app:version'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdate: (cb) => ipcRenderer.on('update:status', (_e, p) => cb(p)),

  // stage 1 — convert
  openDialog: () => ipcRenderer.invoke('file:open'),
  openPath: (filePath) => ipcRenderer.invoke('file:drop', filePath),
  clear: () => ipcRenderer.invoke('file:clear'),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch { return null; } },
  exportFormat: (format) => ipcRenderer.invoke('export', format),
  exportBoth: () => ipcRenderer.invoke('export:both'),
  reveal: (filePath) => ipcRenderer.invoke('reveal', filePath),

  // stage 2 — decrypt
  vaultsInfo: () => ipcRenderer.invoke('vaults:info'),
  loadVaults: () => ipcRenderer.invoke('vaults:load'),
  pick: (kind) => ipcRenderer.invoke('pick:file', kind),
  startEngine: (opts) => ipcRenderer.invoke('engine:start', opts),
  stopEngine: () => ipcRenderer.invoke('engine:stop'),
  saveScan: () => ipcRenderer.invoke('engine:save'),
  revealSeed: (password) => ipcRenderer.invoke('engine:reveal-seed', password),
  onLog: (cb) => ipcRenderer.on('engine:log', (_e, p) => cb(p)),
  onDone: (cb) => ipcRenderer.on('engine:done', (_e, p) => cb(p)),
});
