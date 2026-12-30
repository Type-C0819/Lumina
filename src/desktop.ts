// Desktop actions are handled in the native window, not by the gallery HTTP API.
// A normal browser (including one with the same URL fragment) gets no controls.
const host = (window as Window & { chrome?: { webview?: { postMessage: (message: string) => void } } })
  .chrome?.webview
export const desktop = location.hash === '#desktop' && !!host
export function desktopAction(action: 'browser' | 'folder' | 'shortcut' | 'tray') {
  if (desktop) host?.postMessage('lumina:' + action)
}
