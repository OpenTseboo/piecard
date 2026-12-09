import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';
import { login } from './login';

// Own tenant on 127.0.0.5. The ring test needs LiveKit like calls.spec.ts.
const DOMAIN = '127.0.0.5';
const base = new URL(process.env.E2E_URL ?? 'http://127.0.0.1:3000');
base.hostname = DOMAIN;
test.use({ baseURL: base.origin, locale: 'de-DE' });
const sql = postgres(process.env.DATABASE_OWNER_URL!);

test.beforeAll(async () => {
  await sql`delete from workspace where tenant_domain = ${DOMAIN}`;
  execFileSync('node', ['--env-file-if-exists=../../.env', 'scripts/piecard.ts', 'tenant', 'create', '--domain', DOMAIN, '--admin', 'arvid@m5.example', '--name', 'M5 Nord', '--admin-name', 'Arvid H.']);
  const [ws] = await sql`select id from workspace where tenant_domain = ${DOMAIN}`;
  await sql`insert into "user" (workspace_id, email, name, status) values (${ws.id}, 'lena@m5.example', 'Lena Hoffmann', 'active'), (${ws.id}, 'tom@m5.example', 'Tom Berg', 'active')`;
});
test.afterAll(() => sql.end());

// 0.1 s of silence as 8-bit mono WAV
const wav = () => {
  const n = 800, b = Buffer.alloc(44 + n, 128);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40);
  return b;
};
const sounds = async () => (await sql`select sounds from "user" where email = 'arvid@m5.example'`)[0].sounds;

test('ringtones: default, upload, exception, delete in use', async ({ page }) => {
  await login(sql, page, 'arvid@m5.example');
  await page.goto('/settings/sounds');
  await page.getByRole('radio', { name: /Glas/ }).check({ force: true });
  await expect.poll(async () => (await sounds()).tone).toBe('glas');

  await page.locator('input[type=file]').setInputFiles({ name: 'Nordwerk-Jingle.wav', mimeType: 'audio/wav', buffer: wav() });
  await expect(page.getByRole('radio', { name: /Nordwerk-Jingle/ })).toBeAttached();
  const [tone] = await sql`select id from ringtone where name = 'Nordwerk-Jingle'`;
  expect((await page.request.get(`/api/ringtones/${tone.id}`)).status()).toBe(200);

  await page.getByLabel('Ausnahme hinzufügen für …').selectOption({ label: 'Lena Hoffmann' });
  await page.getByLabel('Klingelton: Lena Hoffmann').selectOption({ label: 'Nordwerk-Jingle' });
  await page.getByRole('switch', { name: 'Durchklingeln bei „Nicht stören“: Lena Hoffmann' }).check();
  await expect.poll(async () => Object.values((await sounds()).rules)).toEqual([{ kind: 'person', tone: tone.id, ringThrough: true }]);

  let asked = '';
  page.once('dialog', (d) => { asked = d.message(); d.accept(); });
  await page.getByRole('button', { name: 'Löschen' }).click();
  await expect.poll(() => asked).toContain('Lena Hoffmann');
  await expect(page.getByRole('radio', { name: /Nordwerk-Jingle/ })).toHaveCount(0);
  expect(Object.values((await sounds()).rules)).toEqual([{ kind: 'person', ringThrough: true }]);
  expect((await page.request.get(`/api/ringtones/${tone.id}`)).status()).toBe(404);
});

test('do not disturb: only exceptions ring through, with their tone', async ({ browser }) => {
  test.setTimeout(90_000);
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(sql, arvid, 'arvid@m5.example');
  await arvid.getByLabel('Konto').click();
  await arvid.getByRole('group', { name: 'Nicht stören' }).getByRole('button', { name: 'Bis ausgeschaltet' }).click();
  await expect(arvid.getByText('Nicht stören ist an')).toBeVisible();
  await sql`update "user" set sounds = jsonb_set(sounds, '{rules}', jsonb_build_object(l.id::text, '{"kind":"person","tone":"puls","ringThrough":true}'::jsonb))
    from (select id from "user" where email = 'lena@m5.example') l where email = 'arvid@m5.example'`;
  await arvid.reload();

  const call = async (email: string) => {
    const p = await (await browser.newContext({ locale: 'de-DE', permissions: ['microphone'] })).newPage();
    await login(sql, p, email);
    await p.goto('/new');
    await p.getByLabel(/Arvid H\./).check();
    await p.getByRole('button', { name: 'Starten' }).click();
    await expect(p.getByLabel('Nachricht an Arvid H.')).toBeVisible();
    await p.getByRole('button', { name: 'Audio-Call starten' }).click();
    await expect(p).toHaveURL(/\/call\//);
    return p;
  };
  const incoming = arvid.getByRole('alertdialog', { name: 'Eingehender Anruf' });
  await call('tom@m5.example');
  await arvid.waitForTimeout(3000);
  await expect(incoming).toHaveCount(0);

  await call('lena@m5.example');
  await expect(incoming).toContainText('Lena Hoffmann');
  await expect(incoming).toContainText('Klingelton: Puls (Person)');
});
