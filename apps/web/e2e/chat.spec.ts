import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

const DOMAIN = '127.0.0.1';
const sql = postgres(process.env.DATABASE_OWNER_URL!);

// Mails only go to the server log in dev, so the test mints invite links directly.
async function inviteLink(email: string, kind: 'invite' | 'magic' = 'invite') {
  const token = randomBytes(32).toString('base64url');
  await sql`insert into auth_token (workspace_id, user_id, kind, token_hash, expires_at)
    select workspace_id, id, ${kind}, ${createHash('sha256').update(token).digest('hex')}, now() + interval '1 day'
    from "user" where email = ${email}`;
  return `/auth/${kind}/${token}`;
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
  await expect(admin.getByRole('heading', { name: 'Lena Hoffmann', level: 1 })).toBeVisible();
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

  // People: the DM starts with an intro, the header shows Lena's status, her name opens the profile card
  await expect(admin.getByText('Das ist der Anfang eurer Unterhaltung.')).toBeVisible();
  await expect(admin.locator('.main-head')).toContainText('Online');
  await admin.getByRole('log').getByRole('button', { name: 'Lena Hoffmann' }).first().click();
  const card = admin.getByRole('dialog', { name: 'Lena Hoffmann' });
  await expect(card).toContainText('Mitglied');
  await expect(card).toContainText('Online');
  await expect(card.getByRole('button', { name: 'Anrufen' })).toBeVisible();
  await admin.keyboard.press('Escape');
  await expect(card).toBeHidden();

  // Message survives reload (stored once, despite optimistic copy)
  await admin.reload();
  await expect(admin.getByRole('log').getByText('Danke, schaue ich mir an!')).toHaveCount(1);

  // Drafts survive a reload
  await admin.getByLabel('Nachricht an Lena Hoffmann').fill('Entwurf bleibt');
  await admin.reload();
  await expect(admin.getByLabel('Nachricht an Lena Hoffmann')).toHaveText('Entwurf bleibt');

  // Phone: Details open as an overlay from the header and close again
  await admin.setViewportSize({ width: 390, height: 800 });
  const details = admin.getByRole('complementary', { name: 'Raum-Details' });
  await expect(details).toBeHidden();
  await admin.getByRole('link', { name: 'Details', exact: true }).click();
  await expect(details).toContainText('Lena Hoffmann');
  await admin.getByRole('link', { name: 'Details schließen' }).click();
  await expect(details).toBeHidden();
  await admin.setViewportSize({ width: 1280, height: 720 });

  // Admin edits Lena's account and sends a password reset (a set-password link, 24 h)
  await admin.goto('/settings/accounts');
  await admin.getByLabel('Aktionen für Lena Hoffmann').click();
  await admin.getByRole('link', { name: 'Bearbeiten', exact: true }).click();
  await admin.getByLabel('E-Mail', { exact: true }).fill('arvid@e2e.example');
  await admin.getByRole('button', { name: 'Speichern' }).click();
  await expect(admin.getByText('Es gibt schon ein Konto mit dieser E-Mail.')).toBeVisible();
  await admin.getByLabel('E-Mail', { exact: true }).fill('lena.h@e2e.example');
  await admin.getByRole('button', { name: 'Speichern' }).click();
  await expect(admin.getByRole('row', { name: /Lena Hoffmann/ })).toContainText('lena.h@e2e.example');
  await admin.getByLabel('Aktionen für Lena Hoffmann').click();
  await admin.getByRole('button', { name: 'Passwort zurücksetzen' }).click();
  await expect.poll(async () => (await sql`select count(*)::int as n from auth_token t join "user" u on u.id = t.user_id
    where u.email = 'lena.h@e2e.example' and t.kind = 'invite'`)[0].n).toBe(1);
  await expect(lena.getByRole('log')).toBeVisible(); // a reset alone keeps her signed in

  // Disabling ends Lena's session
  await admin.goto('/settings/accounts');
  await admin.getByLabel('Aktionen für Lena Hoffmann').click();
  await admin.getByRole('button', { name: 'Deaktivieren' }).click();
  await expect(admin.getByRole('row', { name: /Lena Hoffmann/ })).toContainText('Deaktiviert');
  await expect(lena).toHaveURL(/\/login/);

  // The edit form changes everything at once: status back to active, role, company, a new password
  await admin.getByLabel('Lena Hoffmann bearbeiten').click();
  await admin.locator('select[name=status]').selectOption('active');
  await admin.locator('select[name=role]').selectOption('admin');
  await admin.getByLabel('Firma').fill('Hoffmann GmbH');
  await admin.getByLabel(/Neues Passwort/).fill('lena-neu-12345');
  await admin.getByRole('button', { name: 'Speichern' }).click();
  await expect(admin.getByText('Erledigt.')).toBeVisible();
  const lenaRow = admin.getByRole('row', { name: /Lena Hoffmann/ });
  await expect(lenaRow).toContainText('Aktiv');
  await expect(lenaRow).toContainText('Admin');
  expect((await sql`select company, role, status from "user" where email = 'lena.h@e2e.example'`)[0])
    .toEqual({ company: 'Hoffmann GmbH', role: 'admin', status: 'active' });

  // Profile: wrong current password is refused, a new one signs out other devices
  const second = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await second.goto(await inviteLink('arvid@e2e.example', 'magic')); // a new password via invite would sign out the first device
  await second.getByRole('button', { name: 'Jetzt anmelden' }).click();
  await expect(second).not.toHaveURL(/\/auth\//);
  await admin.goto('/settings/devices');
  await expect(admin.locator('.device-row')).toHaveCount(2);
  await expect(admin.getByText('Dieses Gerät')).toBeVisible();
  await admin.getByRole('link', { name: 'Über PieCard' }).click();
  await expect(admin.getByRole('link', { name: 'MIT' })).toHaveAttribute('href', /OpenTseboo\/piecard/);
  await admin.goto('/settings/profile');
  await admin.getByLabel('Aktuelles Passwort').fill('falsch-falsch-1');
  await admin.getByLabel(/Passwort \(/).fill('noch-geheimer-456');
  await admin.getByLabel('Passwort wiederholen').fill('noch-geheimer-456');
  await admin.getByRole('button', { name: 'Passwort ändern' }).click();
  await expect(admin.getByText('Das aktuelle Passwort stimmt nicht.')).toBeVisible();
  await admin.getByLabel('Aktuelles Passwort').fill('sehr-geheim-123');
  await admin.getByLabel(/Passwort \(/).fill('noch-geheimer-456');
  await admin.getByLabel('Passwort wiederholen').fill('noch-geheimer-456');
  await admin.getByRole('button', { name: 'Passwort ändern' }).click();
  await expect(admin.getByText('Passwort geändert. Andere Geräte sind abgemeldet.')).toBeVisible();
  await second.reload();
  await expect(second).toHaveURL(/\/login/);

  // Settings save on change and confirm with a toast
  await admin.goto('/settings/messages');
  await admin.getByRole('switch').first().uncheck();
  await expect(admin.getByText('Gespeichert.')).toBeVisible();
  expect((await sql`select read_receipts from "user" where email = 'arvid@e2e.example'`)[0].read_receipts).toBe(false);
});

test('tenant isolation: unknown host is 404, well-known names the tenant', async ({ request }) => {
  expect((await request.get('/.well-known/piecard.json')).status()).toBe(200);
  expect((await (await request.get('/.well-known/piecard.json')).json()).name).toBe('E2E Nord');
  expect((await request.get('/login', { headers: { host: 'unknown.example' } })).status()).toBe(404);
});
