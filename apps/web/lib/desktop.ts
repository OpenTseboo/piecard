// Bridge to the Tauri desktop app (apps/desktop). Tauri injects __TAURI_INTERNALS__ into every page it shows;
// remote pages may only call the commands allowed in apps/desktop/src-tauri/capabilities/remote.json.
type Internals = { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
const internals = () => (globalThis as { __TAURI_INTERNALS__?: Internals }).__TAURI_INTERNALS__;

export const inDesktop = () => !!internals();
export const desktop = (cmd: string, args?: Record<string, unknown>) => internals()?.invoke(cmd, args).catch(() => null) ?? Promise.resolve(null);
