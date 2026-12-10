// Bridge to the Tauri desktop app (apps/desktop). Tauri injects __TAURI_INTERNALS__ into every page it shows;
// remote pages may only call the commands allowed in apps/desktop/src-tauri/capabilities/remote.json.
type Internals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
const internals = () => (globalThis as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__;

export const inDesktop = () => !!internals();
// desktopOrThrow keeps the error (unknown command in an older app, a failed join); desktop swallows it.
export const desktopOrThrow = (cmd: string, args?: Record<string, unknown>) => internals()?.invoke(cmd, args) ?? Promise.reject(new Error('no desktop app'));
export const desktop = (cmd: string, args?: Record<string, unknown>) => internals()?.invoke(cmd, args).catch(() => null) ?? Promise.resolve(null);
export const callDtmf = (code: number, digit: string) => desktop('call_dtmf', { code, digit });
// Desktop app: a call opens in its own window, so the chats stay usable. Older apps without call_window: this window.
// ponytail: 1.0.11 knows the window only for /call/ and returns quietly for /phone/call/; drop the check once it is gone.
const old = (path: string) => path.startsWith('/phone/') && /PieCard\/1\.0\.11\b/.test(navigator.userAgent);
export const openCall = (path: string, push: (p: string) => void) => {
  if (!inDesktop() || old(path)) return push(path);
  desktopOrThrow('call_window', { path }).catch(() => push(path));
};
// Leaving: the call window closes; anywhere else (browser, call in the main window) go to the chat.
export const closeCall = async (exit: string, push: (p: string) => void) => { await desktop('call_window'); push(exit); };
