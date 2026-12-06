// Which computer the app runs on, the bridge to the desktop shell (electron/preload.ts), and key labels.

export interface DesktopBridge {
  platform: 'darwin' | 'win32' | 'linux';
  /** Tells the window which theme the app shows, so the title bar and the launch background match it. */
  setTheme(theme: 'dark' | 'light'): void;
  /** Commands from the app menu (macOS), such as 'toggle-sidebar'. Returns a function that stops listening. */
  onCommand(cb: (command: string) => void): () => void;
}

declare global {
  interface Window { noorDesktop?: DesktopBridge }
}

export const desktop: DesktopBridge | undefined = window.noorDesktop;

const ua = `${navigator.platform || ''} ${navigator.userAgent}`;
export const platform: 'mac' | 'win' | 'linux' = desktop
  ? (desktop.platform === 'darwin' ? 'mac' : desktop.platform === 'win32' ? 'win' : 'linux')
  : /Mac|iPhone|iPad/.test(ua) ? 'mac' : /Win/.test(ua) ? 'win' : 'linux';
export const isMac = platform === 'mac';

/** The modifier for app shortcuts: Command on a Mac, Control elsewhere. */
export const MOD = isMac ? '⌘' : 'Ctrl';
/** Key names as people expect to read them on this computer. 'Mod' becomes ⌘ or Ctrl. */
export const keyName = (k: string) => (k === 'Mod' ? MOD : k);
/** A shortcut as one string, for labels: ['Mod', 'K'] is "⌘K" on a Mac and "Ctrl+K" elsewhere. */
export const shortcut = (keys: string[]) => keys.map(keyName).join(isMac ? '' : '+');

document.documentElement.dataset.platform = platform;
if (desktop) document.documentElement.dataset.desktop = '';
