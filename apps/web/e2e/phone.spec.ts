import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';
import { fakeAmi } from './fake-ami';
import { login } from './login';

// Own tenant on 127.0.0.6. The app runs with PHONE_ENABLED=1 and AMI_HOST/AMI_PORT on the fake AMI (see playwright.config.ts).
const DOMAIN = '127.0.0.6';
const base = new URL(process.env.E2E_URL ?? 'http://127.0.0.1:3000');
base.hostname = DOMAIN;
test.use({ baseURL: base.origin, locale: 'de-DE' });
const sql = postgres(process.env.DATABASE_OWNER_URL!);
let ami: Awaited<ReturnType<typeof fakeAmi>>;

test.beforeAll(async () => {
  ami = await fakeAmi(Number(process.env.E2E_AMI_PORT ?? 5099));
  await sql`delete from workspace where tenant_domain = ${DOMAIN}`;
  execFileSync('node', ['--env-file-if-exists=../../.env', 'scripts/piecard.ts', 'tenant', 'create', '--domain', DOMAIN, '--admin', 'arvid@m9.example', '--name', 'M9 Nord', '--admin-name', 'Arvid H.']);
});
test.afterAll(async () => { ami.server.close(); await sql.end(); });

test('Telefon shows in the sidebar only with a SIP account', async ({ page }) => {
  await login(sql, page, 'arvid@m9.example');
  await page.goto('/');
  await expect(page.locator('aside.sidebar')).toBeVisible();
  await expect(page.getByRole('link', { name: /^Telefon/ })).toHaveCount(0);
  await sql`insert into sip_account (workspace_id, user_id, provider, server, username, password, display_name, number)
    select workspace_id, id, 'custom', 'pbx.example', '4711230', 'x', 'M9 Nord', '+492214711230' from "user" where email = 'arvid@m9.example'`;
  try {
    await page.reload();
    await expect(page.getByRole('link', { name: /^Telefon/ })).toBeVisible();
  } finally {
    await sql`delete from sip_account where workspace_id = (select id from workspace where tenant_domain = ${DOMAIN})`; // the next test starts without one
  }
});

test('settings save keeps password secret', async ({ page }) => {
  const secret = 'geheimes-sip-passwort-4711';
  await login(sql, page, 'arvid@m9.example');
  await page.goto('/settings/phone');
  await expect(page.getByText('Kein SIP-Konto eingerichtet')).toBeVisible();
  await expect(page.getByLabel('Server', { exact: true })).toHaveValue('pbx.easybell.de'); // easybell template
  await expect(page.getByLabel('Domain (optional)')).toHaveValue('sip.easybell.de');
  // A control character is refused before anything is written.
  await page.getByLabel('Benutzername (SIP-ID)').fill('47\x0111');
  await page.getByLabel('Passwort', { exact: true }).fill(secret);
  await page.getByLabel('Anzeigename').fill('M9 Nord');
  await page.getByLabel('Eigene Rufnummer').fill('0221 4711 230');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText('Bitte alle Angaben prüfen')).toBeVisible();
  expect(await sql`select 1 from sip_account where workspace_id = (select id from workspace where tenant_domain = ${DOMAIN})`).toHaveLength(0);
  await page.getByLabel('Benutzername (SIP-ID)').fill('4711230');
  await page.getByLabel('Passwort', { exact: true }).fill(secret);
  await page.getByLabel('Anzeigename').fill('M9 Nord');
  await page.getByLabel('Eigene Rufnummer').fill('0221 4711 230');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText('Gespeichert.')).toBeVisible();

  await page.reload();
  const pass = page.getByLabel('Passwort', { exact: true });
  await expect(pass).toHaveValue('');
  await expect(pass).toHaveAttribute('placeholder', 'gespeichert');
  await expect(page.getByLabel('Eigene Rufnummer')).toHaveValue('+492214711230');
  expect(await page.content()).not.toContain(secret);

  const [acc] = await sql`select password from sip_account where workspace_id = (select id from workspace where tenant_domain = ${DOMAIN})`;
  expect(acc.password).not.toContain(secret); // sealed
  expect(await sql`select 1 from audit_log where target like ${'%' + secret + '%'}`).toHaveLength(0);
  expect(ami.actions.some((a) => a.Action === 'Command' && a.Command.includes('reload'))).toBe(true);
});

// Incoming calls: Asterisk's hook posts to /api/sip/incoming (ring) and /api/sip/ended (hangup).
const HOOK = process.env.SIP_HOOK_SECRET ?? 'e2e-hook-secret';
const post = async (page: Page, path: string, form: Record<string, string>) =>
  (await page.request.post(path, { headers: { 'x-pc-secret': HOOK }, multipart: form })).text();
const popup = (page: Page) => page.getByRole('alertdialog', { name: 'Eingehender Anruf' });
const callRow = async (chan: string) => (await sql`select status from phone_call where channel = ${chan}`)[0]?.status;

async function arvidWithAccount(page: Page) {
  await login(sql, page, 'arvid@m9.example');
  await sql`insert into sip_account (workspace_id, user_id, provider, server, username, password, display_name, number)
    select workspace_id, id, 'custom', 'pbx.example', '4711230', 'x', 'M9 Nord', '+492214711230' from "user" where email = 'arvid@m9.example' on conflict do nothing`;
  await sql`insert into phone_contact (workspace_id, user_id, name, company, numbers)
    select workspace_id, id, 'Bernd Kaiser', 'Druckerei Kaiser', '[{"number":"+4922147100552","label":"Geschäftlich"}]'::jsonb from "user" where email = 'arvid@m9.example'
    and not exists (select 1 from phone_contact c where c.user_id = "user".id and c.name = 'Bernd Kaiser')`;
  const [{ id }] = await sql`select id from sip_account where number = '+492214711230'`;
  return id as string;
}
// Resolves once the realtime socket of a page delivered its first frame (until then nobody is online).
const socketUp = (page: Page) => page.waitForEvent('websocket').then((w) => w.waitForEvent('framereceived'));

test('incoming rings and stops when caller hangs up', async ({ page }) => {
  const account = await arvidWithAccount(page);
  await page.goto('/');
  const chan = 'PJSIP/ring-' + Date.now();
  await expect.poll(() => post(page, '/api/sip/incoming', { account, from: '+4922147100552', chan }), { timeout: 15_000 }).toBe('ring');
  await expect(popup(page)).toContainText('Bernd Kaiser');
  await expect(popup(page)).toContainText('Druckerei Kaiser');
  await expect(popup(page)).not.toHaveAttribute('data-silent', 'true');
  await post(page, '/api/sip/ended', { chan, cause: '16' });
  await expect(popup(page)).toBeHidden();
  expect(await callRow(chan)).toBe('missed');
});

test('incoming silent in dnd', async ({ page }) => {
  const account = await arvidWithAccount(page);
  await sql`update "user" set sounds = sounds || '{"dndUntil":"2099-01-01T00:00:00.000Z"}'::jsonb where email = 'arvid@m9.example'`;
  try {
    await page.goto('/');
    const chan = 'PJSIP/dnd-' + Date.now();
    await expect.poll(() => post(page, '/api/sip/incoming', { account, from: '+4922147100552', chan }), { timeout: 15_000 }).toBe('ring');
    await expect(popup(page)).toHaveAttribute('data-silent', 'true');
    await post(page, '/api/sip/ended', { chan, cause: '16' });
    await expect(popup(page)).toBeHidden();
  } finally {
    await sql`update "user" set sounds = sounds - 'dndUntil' where email = 'arvid@m9.example'`;
  }
});

test('second device sees taken', async ({ page, browser }) => {
  const account = await arvidWithAccount(page);
  const second = await (await browser.newContext({ storageState: await page.context().storageState(), locale: 'de-DE', baseURL: base.origin })).newPage();
  await Promise.all([page.goto('/'), second.goto('/'), socketUp(page), socketUp(second)]);
  const chan = 'PJSIP/taken-' + Date.now();
  expect(await post(page, '/api/sip/incoming', { account, from: '+4922147100552', chan })).toBe('ring');
  await expect(popup(page)).toBeVisible();
  await expect(popup(second)).toBeVisible();
  // Both click at once: the second one to arrive gets "taken".
  const [a, b] = await Promise.all([popup(page).getByRole('button', { name: 'Annehmen' }).elementHandle(), popup(second).getByRole('button', { name: 'Annehmen' }).elementHandle()]);
  await Promise.all([a!.evaluate((e: HTMLElement) => e.click()), b!.evaluate((e: HTMLElement) => e.click())]);
  const toast = 'Auf einem anderen Gerät angenommen';
  await expect.poll(async () => (await page.getByText(toast).count()) + (await second.getByText(toast).count())).toBe(1);
  await expect.poll(async () => /\/phone\/call\//.test(page.url()) !== /\/phone\/call\//.test(second.url())).toBe(true);
});

test('incoming silent while a PieCard call runs and call waiting is off', async ({ page }) => {
  const account = await arvidWithAccount(page);
  await sql`update "user" set sounds = sounds || '{"phoneWaiting":false}'::jsonb where email = 'arvid@m9.example'`;
  try {
    await page.goto('/');
    await page.evaluate(() => localStorage.setItem('pc.inCall', String(Date.now()))); // what CallRoom does in another tab
    const chan = 'PJSIP/wait-' + Date.now();
    await expect.poll(() => post(page, '/api/sip/incoming', { account, from: '+4922147100552', chan }), { timeout: 15_000 }).toBe('ring');
    await expect(popup(page)).toHaveAttribute('data-silent', 'true');
    await post(page, '/api/sip/ended', { chan, cause: '16' });
  } finally {
    await sql`update "user" set sounds = sounds - 'phoneWaiting' where email = 'arvid@m9.example'`;
  }
});

test('failed answer shows an error', async ({ page }) => {
  const account = await arvidWithAccount(page);
  await page.goto('/');
  const chan = 'PJSIP/fail-' + Date.now();
  await expect.poll(() => post(page, '/api/sip/incoming', { account, from: '+4922147100552', chan }), { timeout: 15_000 }).toBe('ring');
  ami.fail.add('Redirect');
  try {
    await popup(page).getByRole('button', { name: 'Annehmen' }).click();
    await expect(page.getByText('Anruf konnte nicht angenommen werden')).toBeVisible();
    await expect(popup(page)).toBeHidden();
    expect(await callRow(chan)).toBe('failed');
  } finally { ami.fail.delete('Redirect'); }
});

test('hang up while still connecting leaves and drops the token', async ({ page }) => {
  const account = await arvidWithAccount(page);
  await page.routeWebSocket(/:7880|\/lk/, () => {}); // LiveKit never answers: the call stays "connecting"
  await page.goto('/');
  const chan = 'PJSIP/hang-' + Date.now();
  await expect.poll(() => post(page, '/api/sip/incoming', { account, from: '+4922147100552', chan }), { timeout: 15_000 }).toBe('ring');
  await popup(page).getByRole('button', { name: 'Annehmen' }).click();
  await expect(page).toHaveURL(/\/phone\/call\//);
  const key = 'pc.phone.' + page.url().split('/').pop();
  expect(await page.evaluate((k) => sessionStorage.getItem(k) !== null, key)).toBe(true);
  await page.getByRole('button', { name: 'Stumm' }).click();
  await page.getByRole('button', { name: 'Auflegen' }).click();
  await expect(page.getByText('Der Call ist beendet.')).toBeVisible();
  await page.waitForTimeout(1500); // the pending join must not flip the view back
  await expect(page.getByText('Der Call ist beendet.')).toBeVisible();
  expect(await page.evaluate((k) => sessionStorage.getItem(k), key)).toBeNull();
  await expect.poll(() => callRow(chan)).toBe('ended'); // no LiveKit webhook ever arrived
});

// A PieCard call in the DM with Lena: /call/<id> renders outside the app shell; in one tab it is the only device online.
async function inPieCardCall(page: Page) {
  await page.context().grantPermissions(['microphone']);
  await sql`insert into "user" (workspace_id, email, name, role, status)
    select workspace_id, 'lena@m9.example', 'Lena Hoffmann', 'member', 'active' from "user" where email = 'arvid@m9.example' on conflict do nothing`;
  await page.goto('/new');
  await page.getByLabel(/Lena Hoffmann/).check();
  await page.getByRole('button', { name: 'Starten' }).click();
  await expect(page.getByLabel('Nachricht an Lena Hoffmann')).toBeVisible();
  await page.getByRole('button', { name: 'Audio-Call starten' }).click();
  await expect(page).toHaveURL(/\/call\//);
}
// Retried: right after a navigation the previous page's socket can still count as online and get the ring.
async function ringInCall(page: Page, account: string) {
  let chan = '';
  await expect(async () => {
    chan = 'PJSIP/incall-' + Date.now();
    expect(await post(page, '/api/sip/incoming', { account, from: '+4922147100552', chan })).toBe('ring');
    await expect(popup(page)).toContainText('Bernd Kaiser', { timeout: 3000 }).catch(async (e) => { await post(page, '/api/sip/ended', { chan, cause: '16' }); throw e; });
  }).toPass({ timeout: 30_000 });
  return chan;
}

test('incoming pops up during a PieCard call', async ({ page }) => {
  const account = await arvidWithAccount(page);
  await inPieCardCall(page);
  const chan = await ringInCall(page, account);
  await expect(popup(page)).not.toHaveAttribute('data-silent', 'true'); // „Anklopfen“ is on by default
  await post(page, '/api/sip/ended', { chan, cause: '16' });
  await expect(popup(page)).toBeHidden();
});

test('incoming during a PieCard call is silent when call waiting is off', async ({ page }) => {
  const account = await arvidWithAccount(page);
  await sql`update "user" set sounds = sounds || '{"phoneWaiting":false}'::jsonb where email = 'arvid@m9.example'`;
  try {
    await inPieCardCall(page);
    const chan = await ringInCall(page, account);
    await expect(popup(page)).toHaveAttribute('data-silent', 'true');
    await post(page, '/api/sip/ended', { chan, cause: '16' });
  } finally {
    await sql`update "user" set sounds = sounds - 'phoneWaiting' where email = 'arvid@m9.example'`;
  }
});

test('leaving a running phone call asks first and hangs up when confirmed', async ({ page }) => {
  const account = await arvidWithAccount(page);
  await page.routeWebSocket(/:7880|\/lk/, () => {}); // LiveKit never answers: no webhook, only the client can end it
  await page.goto('/');
  const chan = 'PJSIP/leave-' + Date.now();
  await expect.poll(() => post(page, '/api/sip/incoming', { account, from: '+4922147100552', chan }), { timeout: 15_000 }).toBe('ring');
  await popup(page).getByRole('button', { name: 'Annehmen' }).click();
  await expect(page).toHaveURL(/\/phone\/call\//);
  const url = page.url();
  const asked: string[] = [];
  page.once('dialog', (d) => { asked.push(d.message()); d.dismiss(); });
  await page.getByRole('link', { name: /^Telefon/ }).click();
  await expect.poll(() => asked.length).toBe(1);
  await page.waitForTimeout(500);
  expect(page.url()).toBe(url); // stayed
  expect(await callRow(chan)).toBe('answered');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('link', { name: /^Telefon/ }).click();
  await expect(page).toHaveURL(/\/phone$/);
  await expect.poll(() => callRow(chan)).toBe('ended');
});

const badge = (page: Page) => page.getByRole('link', { name: /^Telefon/ }).locator('.badge');

test('history and missed badge', async ({ page }) => {
  const account = await arvidWithAccount(page);
  await sql`update "user" set phone_seen_at = now() where email = 'arvid@m9.example'`;
  await page.goto('/');
  await expect(badge(page)).toHaveCount(0);
  for (const n of [1, 2]) {
    const chan = `PJSIP/miss${n}-` + Date.now();
    await expect.poll(() => post(page, '/api/sip/incoming', { account, from: '+4922147100552', chan }), { timeout: 15_000 }).toBe('ring');
    await post(page, '/api/sip/ended', { chan, cause: '16' });
    await expect(popup(page)).toBeHidden();
  }
  await expect(badge(page)).toHaveText('2'); // live, through the phoneCall event
  await page.getByRole('link', { name: /^Telefon/ }).click();
  await expect(page).toHaveURL(/\/phone$/);
  const list = page.getByRole('list', { name: 'Anrufverlauf' });
  await expect(list.getByText('Bernd Kaiser').first()).toBeVisible();
  await expect(list.getByText('Verpasst · Geschäftlich').first()).toBeVisible(); // label stored with the contact number
  await expect(list.getByText('Heute')).toBeVisible();
  await expect(page.getByText('Deine Festnetznummer, direkt in PieCard')).toBeVisible();
  await expect(badge(page)).toHaveCount(0);
  await page.reload();
  await expect(badge(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Verpasst · \d+$/ })).toBeVisible();
  await page.getByRole('button', { name: /^Verpasst/ }).click();
  await expect(list.getByText(/Verpasst/).first()).toBeVisible();
});

test('dial shows blocked', async ({ page }) => {
  await arvidWithAccount(page);
  await page.goto('/phone');
  await page.getByLabel('Rufnummer').fill('0900 123');
  await page.getByRole('button', { name: 'Anrufen', exact: true }).click();
  await expect(page.getByText('Sonderrufnummer gesperrt')).toBeVisible();
  await expect(page).toHaveURL(/\/phone$/);
});

test('badge re-syncs after a reconnect', async ({ page }) => {
  await arvidWithAccount(page);
  await sql`update "user" set phone_seen_at = now() where email = 'arvid@m9.example'`;
  let drop: (() => void) | undefined;
  // Pass through, but able to cut the line once it is up (the first frame from the server is presence): cutting it
  // while it still connects makes the next "open" the first one, and the sidebar does not refresh on that.
  await page.routeWebSocket(/token=/, (ws) => {
    const server = ws.connectToServer();
    server.onMessage((m) => { ws.send(m); drop = () => ws.close(); });
  });
  await page.goto('/');
  await expect(badge(page)).toHaveCount(0);
  await expect.poll(() => !!drop).toBe(true);
  await sql`insert into phone_call (workspace_id, user_id, direction, remote, status, ended_at)
    select workspace_id, id, 'in', '+4922147100552', 'missed', now() from "user" where email = 'arvid@m9.example'`;
  drop!(); // the client reconnects ("open") and the sidebar refreshes
  await expect(badge(page)).toHaveText('1', { timeout: 30_000 }); // socket reopens, the layout refreshes, the count follows
});

test('import linphone vcf', async ({ page }) => {
  const account = await arvidWithAccount(page);
  await sql`delete from phone_contact where name in ('Kerstin Brandt', 'Mama')`;
  await page.goto('/phone/contacts');
  await page.locator('input[type=file]').setInputFiles('e2e/fixtures/linphone.vcf');
  await expect(page.getByText('2 neu, 1 zusammengeführt')).toBeVisible();
  await page.getByRole('link', { name: /Kerstin Brandt/ }).click();
  await expect(page.getByText('+49 221 4710552')).toBeVisible();
  await expect(page.getByText('+49 172 9876543')).toBeVisible(); // number added by the merge
  await expect(page.getByText('Brandt Grafik').first()).toBeVisible();
  await page.getByLabel('Klingelton für Kerstin Brandt').selectOption({ label: 'Glas' });
  await expect.poll(async () => (await sql`select tone from phone_contact where name = 'Kerstin Brandt'`)[0]?.tone).toBe('glas');
  await page.goto('/');
  const chan = 'PJSIP/vcf-' + Date.now();
  await expect.poll(() => post(page, '/api/sip/incoming', { account, from: '+492214710552', chan }), { timeout: 15_000 }).toBe('ring');
  await expect(popup(page)).toContainText('Kerstin Brandt');
  await post(page, '/api/sip/ended', { chan, cause: '16' });
});

test('contacts open without a selection on mobile', async ({ page }) => {
  await arvidWithAccount(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/phone/contacts');
  await expect(page.getByRole('region', { name: 'Kontaktliste' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 })).toHaveCount(0);
});

test('detail edits do not overwrite each other', async ({ page }) => {
  await arvidWithAccount(page);
  await page.goto('/phone/contacts');
  await page.getByRole('link', { name: /Bernd Kaiser/ }).click();
  await page.getByLabel('Notiz').fill('Rückruf Freitag');
  await page.getByRole('switch', { name: /Immer durchklingeln/ }).click(); // blur saves the note, then the switch
  await expect.poll(async () => (await sql`select note, ring_through from phone_contact where name = 'Bernd Kaiser'`)[0]).toEqual({ note: 'Rückruf Freitag', ring_through: true });
  await sql`update phone_contact set ring_through = false, note = null where name = 'Bernd Kaiser'`;
});

test('save an unknown number as contact', async ({ page }) => {
  await arvidWithAccount(page);
  await sql`delete from phone_contact where name = 'Rita Neu'`;
  await sql`delete from phone_call where remote = '+4930123456'`;
  await sql`insert into phone_call (workspace_id, user_id, direction, remote, status, ended_at)
    select workspace_id, id, 'in', '+4930123456', 'missed', now() from "user" where email = 'arvid@m9.example'`;
  await page.goto('/phone');
  const list = page.getByRole('list', { name: 'Anrufverlauf' });
  await list.getByRole('listitem').filter({ hasText: '+4930123456' }).getByRole('button', { name: 'Als Kontakt speichern' }).click();
  await expect(page.getByLabel('Nummer', { exact: true })).toHaveValue('+4930123456');
  await page.getByLabel('Name', { exact: true }).fill('Rita Neu');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(list.getByText('Rita Neu').first()).toBeVisible();
  await expect(list.getByText('+4930123456')).toHaveCount(0);
});

test('decline and remind', async ({ page }) => {
  const account = await arvidWithAccount(page);
  await page.goto('/');
  const chan = 'PJSIP/remind-' + Date.now();
  await expect.poll(() => post(page, '/api/sip/incoming', { account, from: '+4922147100552', chan }), { timeout: 15_000 }).toBe('ring');
  await popup(page).getByRole('button', { name: 'Ablehnen und erinnern' }).click();
  await popup(page).getByRole('button', { name: 'In 15 Min' }).click();
  await expect(popup(page)).toBeHidden();
  await expect.poll(() => callRow(chan)).toBe('declined');
  await page.goto('/later');
  await expect(page.getByText('Zurückrufen: Bernd Kaiser')).toBeVisible();
  const [r] = await sql`select at from reminder where phone_call_id = (select id from phone_call where channel = ${chan})`;
  expect(r.at.getTime() - Date.now()).toBeGreaterThan(14 * 60_000);
  await page.getByRole('button', { name: 'Anrufen' }).click();
  await expect(page).toHaveURL(/\/phone\/call\//);
  expect(await sql`select 1 from phone_call where direction = 'out' and remote = '+4922147100552' and started_at > now() - interval '1 minute'`).toHaveLength(1);
});

test('remind after the call: only offered in a call, no fake time, fires when the call ends', async ({ page }) => {
  const account = await arvidWithAccount(page);
  const ring = async (tag: string) => {
    const chan = `PJSIP/after-${tag}-${Date.now()}`;
    await expect.poll(() => post(page, '/api/sip/incoming', { account, from: '+4922147100552', chan }), { timeout: 15_000 }).toBe('ring');
    return chan;
  };
  await sql`delete from reminder where user_id = (select id from "user" where email = 'arvid@m9.example')`; // from earlier tests
  await page.goto('/');
  await ring('idle'); // no call running: the option is not offered
  await popup(page).getByRole('button', { name: 'Ablehnen und erinnern' }).click();
  await expect(popup(page).getByRole('button', { name: 'In 15 Min' })).toBeVisible();
  await expect(popup(page).getByRole('button', { name: 'Nach dem Call' })).toHaveCount(0);
  await popup(page).getByRole('button', { name: 'Ablehnen', exact: true }).click();
  await expect(popup(page)).toBeHidden();

  await page.evaluate(() => localStorage.setItem('pc.inCall', String(Date.now()))); // what CallRoom does
  await ring('busy');
  await popup(page).getByRole('button', { name: 'Ablehnen und erinnern' }).click();
  await popup(page).getByRole('button', { name: 'Nach dem Call' }).click();
  await expect.poll(async () => (await sql`select 1 from reminder where at > '9000-01-01'`).length).toBe(1);
  await page.evaluate(() => localStorage.removeItem('pc.inCall'));
  await page.goto('/later');
  await expect(page.getByText('Zurückrufen: Bernd Kaiser')).toBeVisible();
  const waiting = page.locator('.later-item', { hasText: 'Nach dem Call' }); // not a time like "Fr., 01:00"
  await expect(waiting).toHaveCount(1);
  await expect(waiting).not.toContainText(/\d\d:\d\d/);

  // My call ends (hang up): the reminder fires.
  await ring('end');
  await popup(page).getByRole('button', { name: 'Annehmen' }).click();
  await expect(page).toHaveURL(/\/phone\/call\//);
  await page.getByRole('button', { name: 'Auflegen' }).click();
  await expect(page.getByRole('status').or(page.locator('.toast')).getByText('Zurückrufen: Bernd Kaiser')).toBeVisible();
});
