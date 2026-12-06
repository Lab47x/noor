// Preload for the Noor window (sandboxed). It gives the page one small, fixed bridge, window.noorDesktop
// (src/client/lib/platform.ts): which computer it runs on, the theme it shows, and commands from the app menu.
// Nothing else from Electron or Node reaches the page.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

contextBridge.exposeInMainWorld('noorDesktop', {
  platform: process.platform,
  setTheme: (theme: unknown) => ipcRenderer.send('noor:theme', theme === 'light' ? 'light' : 'dark'),
  onCommand: (cb: (command: string) => void) => {
    const h = (_e: IpcRendererEvent, command: unknown) => cb(String(command));
    ipcRenderer.on('noor:command', h);
    return () => { ipcRenderer.removeListener('noor:command', h); };
  },
});
