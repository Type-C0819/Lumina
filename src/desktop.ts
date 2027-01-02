// Desktop actions are handled in the native window, not by the gallery HTTP API.
// A normal browser (including one with the same URL fragment) gets no controls.
type WebView = EventTarget & { postMessage: (message: string) => void }
const host = (window as Window & { chrome?: { webview?: WebView } }).chrome?.webview
export const desktop = location.hash === '#desktop' && !!host
export function desktopAction(action: 'browser' | 'folder' | 'shortcut' | 'tray' | 'choose-download-folder') {
  if (desktop) host?.postMessage('lumina:' + action)
}

export function onDownloadFolderChosen(choose: (path: string) => void) {
  if (!desktop || !host?.addEventListener) return
  function receive(event: Event) {
    const folder = (event as MessageEvent).data?.downloadFolder
    if (typeof folder === 'string') choose(folder)
  }
  host.addEventListener('message', receive)
  return () => host.removeEventListener('message', receive)
}
