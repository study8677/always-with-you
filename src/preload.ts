import { contextBridge, ipcRenderer } from 'electron'
import type { Bridge, Push } from './shared'
const bridge: Bridge = {
  platform: process.platform,
  action: (command) => ipcRenderer.invoke('action', command),
  sources: () => ipcRenderer.invoke('sources'),
  memories: () => ipcRenderer.invoke('memories'),
  listen: (fn) => {
    const forward = (_: unknown, msg: Push) => fn(msg)
    ipcRenderer.on('awy', forward)
    return () => {
      ipcRenderer.removeListener('awy', forward)
    }
  },
}
contextBridge.exposeInMainWorld('awy', bridge)
