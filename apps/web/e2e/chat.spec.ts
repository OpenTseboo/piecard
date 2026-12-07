import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

const DOMAIN = '127.0.0.1';
const sql = postgres(process.env.DATABASE_OWNER_URL!);

// Mails only go to the server log in dev, so the test mints invite links directly.
async function inviteLink(email: string) {
  const token = randomBytes(32).toString('base64url');
  await sql`insert into auth_token (workspace_id, user_id, kind, token_hash, expires_at)
    select workspace_id, id, 'invite', ${createHash('sha256').update(token).digest('hex')}, now() + interval '1 day'
    from "user" where email = ${email}`;
  return `/auth/invite/${token}`;
}

async function activate(page: Page, link: string) {
  await page.goto(link);
  await page.getByLabel(/Passwort \(/).fill('sehr-geheim-123');
  await page.getByLabel('Passwort wiederholen').fill('sehr-geheim-123');
  await page.getByRole('button', { name: 'Konto aktivieren' }).click();
}

test.beforeAll(async () => {
  await sql`delete from workspace where tenant_domain = ${DOMAIN}`;
  execFileSync('node', ['--env-file-if-exists=../../.env', 'scripts/piecard.ts', 'tenant', 'create', '--domain', DOMAIN, '--admin', 'arvid@e2e.example', '--name', 'E2E Nord', '--admin-name', 'Arvid H.']);
});
test.afterAll(() => sql.end());

test('admin creates an account, both chat in real time', async ({ browser }) => {
  const admin = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await activate(admin, await inviteLink('arvid@e2e.example'));
  await expect(admin.getByText('Noch keine Unterhaltungen.').first()).toBeVisible();

  // AdminAccounts: create Lena without forced 2FA
  await admin.goto('/settings/accounts?new=1');
  await admin.getByLabel('Name', { exact: true }).fill('Lena Hoffmann');
  await admin.getByLabel('E-Mail', { exact: true }).fill('lena@e2e.example');
  await admin.getByLabel('2FA beim ersten Login verlangen').uncheck();
  await admin.getByRole('button', { name: 'Konto anlegen', exact: true }).click();
  await expect(admin.getByText('Konto für lena@e2e.example angelegt.')).toBeVisible();
  await expect(admin.getByRole('row', { name: /Lena Hoffmann/ })).toContainText('Einladung offen');

  const lena = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await activate(lena, await inviteLink('lena@e2e.example'));
  await expect(lena.getByText('Noch keine Unterhaltungen.').first()).toBeVisible();

  // Admin opens a DM with Lena
  await admin.goto('/new');
  await admin.getByLabel(/Lena Hoffmann/).check();
  await admin.getByRole('button', { name: 'Starten' }).click();
  await expect(admin.getByRole('heading', { name: 'Lena Hoffmann' })).toBeVisible();
  await admin.getByLabel('Nachricht an Lena Hoffmann').fill('Hallo Lena, Staging ist aktualisiert.');
  await admin.keyboard.press('Enter');

  // Lena gets the new conversation and the message without reloading
  await lena.getByRole('link', { name: /Arvid H\./ }).click();
  await expect(lena.getByRole('log')).toContainText('Hallo Lena, Staging ist aktualisiert.');
  await lena.getByLabel('Nachricht an Arvid H.').fill('Danke, schaue ich mir an!');
  await lena.keyboard.press('Enter');
  await expect(admin.getByRole('log')).toContainText('Danke, schaue ich mir an!');

  // Presence dot and typing indicator
  await expect(admin.locator('.nav-item .avatar .status-dot')).toHaveClass('status-dot');
  await lena.getByLabel('Nachricht an Arvid H.').fill('Moment');
  await expect(admin.getByText('Lena schreibt …')).toBeVisible();

  // Message survives reload (stored once, despite optimistic copy)
  await admin.reload();
  await expect(admin.getByText('Danke, schaue ich mir an!')).toHaveCount(1);

  // Drafts survive a reload
  await admin.getByLabel('Nachricht an Lena Hoffmann').fill('Entwurf bleibt');
  await admin.reload();
  await expect(admin.getByLabel('Nachricht an Lena Hoffmann')).toHaveValue('Entwurf bleibt');

  // Disabling ends Lena's session
  await admin.goto('/settings/accounts');
  await admin.getByLabel('Aktionen für Lena Hoffmann').click();
  await admin.getByRole('button', { name: 'Deaktivieren' }).click();
  await expect(admin.getByRole('row', { name: /Lena Hoffmann/ })).toContainText('Deaktiviert');
  await expect(lena).toHaveURL(/\/login/);
});

test('tenant isolation: unknown host is 404, well-known names the tenant', async ({ request }) => {
  expect((await request.get('/.well-known/piecard.json')).status()).toBe(200);
  expect((await (await request.get('/.well-known/piecard.json')).json()).name).toBe('E2E Nord');
  expect((await request.get('/login', { headers: { host: 'unknown.example' } })).status()).toBe(404);
});
