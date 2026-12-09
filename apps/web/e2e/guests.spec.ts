import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';
import { login } from './login';

// Own tenant on 127.0.0.4. Needs LiveKit like calls.spec.ts.
const DOMAIN = '127.0.0.4';
const base = new URL(process.env.E2E_URL ?? 'http://127.0.0.1:3000');
base.hostname = DOMAIN;
test.use({
  baseURL: base.origin,
  locale: 'de-DE',
  permissions: ['camera', 'microphone'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
});
const sql = postgres(process.env.DATABASE_OWNER_URL!);

test.beforeAll(async () => {
  await sql`delete from workspace where tenant_domain = ${DOMAIN}`;
  execFileSync('node', ['--env-file-if-exists=../../.env', 'scripts/piecard.ts', 'tenant', 'create', '--domain', DOMAIN, '--admin', 'arvid@m4.example', '--name', 'M4 Nord', '--admin-name', 'Arvid H.']);
  const [ws] = await sql`select id from workspace where tenant_domain = ${DOMAIN}`;
  await sql`insert into "user" (workspace_id, email, name, status) values (${ws.id}, 'lena@m4.example', 'Lena Hoffmann', 'active')`;
});
test.afterAll(() => sql.end());

test('unknown link reveals nothing', async ({ page }) => {
  await page.goto(`/j/relaunch-${randomBytes(16).toString('hex')}`);
  await expect(page.getByRole('heading', { name: 'Dieser Link ist nicht mehr gültig' })).toBeVisible();
});

test('guest link: waiting room, admit, call, nothing left after the call', async ({ browser }) => {
  test.setTimeout(90_000);
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(sql, arvid, 'arvid@m4.example');

  // A team room that allows guests, with a running call
  await arvid.goto('/new');
  await arvid.getByLabel(/Lena Hoffmann/).check();
  await arvid.getByLabel('Name (für eine Team-Gruppe)').fill('Relaunch Nordwerk');
  await arvid.getByRole('button', { name: 'Starten' }).click();
  await expect(arvid.getByRole('heading', { name: 'Relaunch Nordwerk', level: 1 })).toBeVisible();
  const convId = arvid.url().match(/\/c\/([^/?]+)/)![1];
  await arvid.getByLabel('Gäste zulassen').check();
  await arvid.getByRole('button', { name: 'Speichern' }).click();
  await expect(arvid.getByText('0 Gäste')).toBeVisible();
  await arvid.getByRole('button', { name: 'Video-Call starten' }).click();
  await expect(arvid).toHaveURL(/\/call\//);

  // Invite: call-only link with waiting room
  await arvid.getByRole('button', { name: 'Gast einladen' }).click();
  const dlg = arvid.getByRole('dialog', { name: 'Externe einladen' });
  await dlg.getByLabel('Gültig für').selectOption('call');
  await dlg.getByRole('button', { name: 'Link erstellen' }).click();
  const url = await dlg.getByLabel('Gast-Link').inputValue();
  expect(url).toMatch(/\/j\/relaunch-nordwerk-[0-9a-f]{32}$/);
  await dlg.getByRole('button', { name: 'Fertig' }).click();

  // The guest asks to join and waits
  const guest = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await guest.goto(new URL(url).pathname);
  await expect(guest.getByRole('heading', { name: 'Call: Relaunch Nordwerk' })).toBeVisible();
  await expect(guest.getByText('Einladung von Arvid H. · M4 Nord')).toBeVisible();
  await guest.getByLabel('Dein Name').fill('Mara Gast');
  await guest.getByLabel('Firma (optional)').fill('Nordwerk');
  await guest.getByRole('button', { name: 'Beitritt anfragen' }).click();
  await expect(guest.getByText('Du bist im Warteraum')).toBeVisible();

  // Arvid admits; the guest lands in the call with a badge and without screen sharing
  const knock = arvid.getByRole('alertdialog', { name: 'Mara Gast' });
  await expect(knock).toContainText('Mara Gast (Nordwerk) wartet');
  await knock.getByRole('button', { name: 'Zulassen' }).click();
  await expect(guest).toHaveURL(/\/call\//, { timeout: 10_000 });
  await expect(arvid.locator('.tile', { hasText: 'Mara Gast' })).toContainText('Gast · Nordwerk', { timeout: 15_000 });
  await expect(guest.locator('.tile', { hasText: 'Arvid H.' })).toBeVisible();
  await expect(guest.getByRole('button', { name: 'Bildschirm teilen' })).toHaveCount(0);
  expect((await sql`select count(*)::int n from audit_log where action = 'guest_admitted' and target like 'Mara Gast%'`)[0].n).toBe(1);

  // End for all: the guest is out and gets no room data any more
  await arvid.getByText('Mehr', { exact: true }).click();
  await arvid.getByRole('button', { name: 'Call für alle beenden' }).click();
  await expect(guest.getByText('Der Call ist beendet.')).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await sql`select status from "user" where name = 'Mara Gast'`)[0].status).toBe('disabled');
  const res = await guest.request.get(`/c/${convId}`, { maxRedirects: 0 });
  expect(res.status()).toBeGreaterThanOrEqual(300);
  expect(await res.text()).not.toContain('Relaunch Nordwerk');
  expect((await guest.request.get('/api/files/00000000-0000-0000-0000-000000000000', { maxRedirects: 0 })).status()).not.toBe(200);

  // Cleanup 30 days later: the guest becomes "Ehemaliger Gast", an upload never sent goes after 24 h
  await sql`update "user" set last_active_at = now() - interval '31 days' where name = 'Mara Gast'`;
  await sql`insert into attachment (workspace_id, conversation_id, uploader_id, kind, storage_key, name, mime, size, created_at)
    select workspace_id, ${convId}, id, 'file', workspace_id || '/stale', 'stale.txt', 'text/plain', 1, now() - interval '25 hours'
    from "user" where email = 'arvid@m4.example'`;
  // Files on disk: an old orphan and a deleted workspace's folder go; a fresh orphan and a file with a row stay
  const { DIR } = await import('../lib/files');
  const [{ ws }] = await sql`select id ws from workspace where tenant_domain = ${DOMAIN}`;
  const gone = '00000000-0000-4000-8000-00000000dead';
  const [oldOrphan, freshOrphan, kept, goneFile] = [`${ws}/${randomUUID()}`, `${ws}/${randomUUID()}`, `${ws}/${randomUUID()}`, `${gone}/${randomUUID()}`];
  const old = new Date(Date.now() - 25 * 3600_000);
  for (const k of [oldOrphan, freshOrphan, kept, goneFile]) {
    mkdirSync(path.join(DIR, path.dirname(k)), { recursive: true });
    writeFileSync(path.join(DIR, k), 'x');
    if (k !== freshOrphan) utimesSync(path.join(DIR, k), old, old);
  }
  await sql`insert into attachment (workspace_id, conversation_id, uploader_id, kind, storage_key, name, mime, size)
    select workspace_id, ${convId}, id, 'file', ${kept}, 'kept.txt', 'text/plain', 1 from "user" where email = 'arvid@m4.example'`;
  const { cleanup } = await import('../lib/cleanup');
  await cleanup();
  expect([oldOrphan, freshOrphan, kept].map((k) => existsSync(path.join(DIR, k)))).toEqual([false, true, true]);
  expect(existsSync(path.join(DIR, gone))).toBe(false);
  const [g] = await sql`select u.email, u.company, (select count(*)::int from participant p where p.user_id = u.id) n
    from "user" u where u.name = 'Ehemaliger Gast' and u.workspace_id = (select id from workspace where tenant_domain = ${DOMAIN})`;
  expect(g).toMatchObject({ company: null, n: 0 });
  expect(g.email).toMatch(/^former-.*@guest\.invalid$/);
  expect((await sql`select count(*)::int n from attachment where name = 'stale.txt'`)[0].n).toBe(0);
});
