export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  (await import('./lib/cleanup')).startCleanup();
  if (process.env.PHONE_ENABLED === '1') {
    const { syncAll, ensureTrunks } = await import('./lib/sip');
    // Not awaited, errors only logged: Asterisk or LiveKit may still be starting. The files are written before the
    // reload, so a later-starting Asterisk reads them anyway.
    syncAll().catch((e) => console.error('phone: syncAll failed', e));
    // LiveKit may come up later: retry every 30 s until the trunks exist.
    const trunks = () => ensureTrunks().catch((e) => { console.error('phone: ensureTrunks failed, retrying in 30 s', e); setTimeout(trunks, 30_000); });
    trunks();
  }
}
