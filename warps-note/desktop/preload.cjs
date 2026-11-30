// Minimal, explicit bridge from the web app to the desktop shell.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('warpsDesktop', {
  platform: process.platform,
  googleAuth: (opts) => ipcRenderer.invoke('google-auth', opts),
});
