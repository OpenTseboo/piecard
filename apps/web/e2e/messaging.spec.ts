import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';

// Own tenant on 127.0.0.2 so it can run next to chat.spec.ts (127.0.0.1).
const DOMAIN = '127.0.0.2';
const base = new URL(process.env.E2E_URL ?? 'http://127.0.0.1:3000');
base.hostname = DOMAIN;
test.use({ baseURL: base.origin });
const sql = postgres(process.env.DATABASE_OWNER_URL!);

async function login(page: Page, email: string) {
  const token = randomBytes(32).toString('base64url');
  await sql`update "user" set status = 'invited' where email = ${email}`;
  await sql`insert into auth_token (workspace_id, user_id, kind, token_hash, expires_at)
    select workspace_id, id, 'invite', ${createHash('sha256').update(token).digest('hex')}, now() + interval '1 day' from "user" where email = ${email}`;
  await page.goto(`/auth/invite/${token}`);
  await page.getByLabel(/Passwort \(/).fill('sehr-geheim-123');
  await page.getByLabel('Passwort wiederholen').fill('sehr-geheim-123');
  await page.getByRole('button', { name: 'Konto aktivieren' }).click();
  await expect(page).not.toHaveURL(/\/auth\//);
}

test.beforeAll(async () => {
  await sql`delete from workspace where tenant_domain = ${DOMAIN}`;
  execFileSync('node', ['--env-file-if-exists=../../.env', 'scripts/piecard.ts', 'tenant', 'create', '--domain', DOMAIN, '--admin', 'arvid@m2.example', '--name', 'M2 Nord', '--admin-name', 'Arvid H.']);
  const [ws] = await sql`select id from workspace where tenant_domain = ${DOMAIN}`;
  await sql`insert into "user" (workspace_id, email, name) values (${ws.id}, 'lena@m2.example', 'Lena Hoffmann')`;
});
test.afterAll(() => sql.end());

test('quote, reactions, edit, delete and threads sync live', async ({ browser }) => {
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  const lena = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(arvid, 'arvid@m2.example');
  await login(lena, 'lena@m2.example');

  await arvid.goto('/new');
  await arvid.getByLabel(/Lena Hoffmann/).check();
  await arvid.getByRole('button', { name: 'Starten' }).click();
  const box = arvid.getByLabel('Nachricht an Lena Hoffmann');
  await box.fill('Erste Nachricht');
  await box.press('Enter');
  await box.fill('Zweite Nachricht');
  await box.press('Enter');

  await lena.getByRole('link', { name: /Arvid H\./ }).click();
  const first = lena.locator('.msg', { hasText: 'Erste Nachricht' });
  await expect(first).toBeVisible();

  // Answer with quote: shown at Arvid within 1 s, click jumps to the original
  await first.hover();
  await first.getByRole('button', { name: 'Direkt antworten' }).click();
  await expect(lena.getByText('Antwort an Arvid H.')).toBeVisible();
  await lena.getByLabel('Nachricht an Arvid H.').fill('Antwort mit Zitat');
  await lena.keyboard.press('Enter');
  const answer = arvid.locator('.msg', { hasText: 'Antwort mit Zitat' });
  await expect(answer.getByRole('button', { name: /Zitat von Arvid H\./ })).toBeVisible({ timeout: 1000 });
  await answer.getByRole('button', { name: /Zitat von Arvid H\./ }).click();
  await expect(arvid.locator('.msg.flash', { hasText: 'Erste Nachricht' })).toBeVisible();

  // Reactions: synced without reload, double click toggles instead of duplicating
  const second = arvid.locator('.msg', { hasText: 'Zweite Nachricht' });
  await second.hover();
  await second.getByRole('button', { name: 'Mit 👍 reagieren' }).click();
  await expect(lena.locator('.msg', { hasText: 'Zweite Nachricht' }).locator('.chip', { hasText: '👍 1' })).toBeVisible();
  const chip = lena.locator('.msg', { hasText: 'Zweite Nachricht' }).locator('.chip', { hasText: '👍' });
  await chip.click();
  await expect(arvid.locator('.msg', { hasText: 'Zweite Nachricht' }).locator('.chip', { hasText: '👍 2' })).toBeVisible();
  await chip.click();
  await expect(arvid.locator('.msg', { hasText: 'Zweite Nachricht' }).locator('.chip', { hasText: '👍 1' })).toBeVisible();
  expect((await sql`select count(*)::int as n from reaction r join message m on m.id = r.message_id where m.body->>'text' = 'Zweite Nachricht'`)[0].n).toBe(1);

  // Edit and delete own messages
  await second.hover();
  await second.getByLabel('Mehr').click();
  await second.getByRole('button', { name: 'Bearbeiten' }).click();
  await arvid.getByLabel('Nachricht bearbeiten').fill('Zweite Nachricht, korrigiert');
  await arvid.keyboard.press('Enter');
  await expect(lena.locator('.msg', { hasText: 'Zweite Nachricht, korrigiert' })).toContainText('bearbeitet');
  const firstA = arvid.locator('.msg', { hasText: 'Erste Nachricht' }).first();
  await firstA.hover();
  await firstA.getByLabel('Mehr').click();
  await firstA.getByRole('button', { name: 'Löschen' }).click();
  await firstA.getByRole('button', { name: 'Wirklich löschen' }).click();
  await expect(lena.locator('.msg', { hasText: 'Antwort mit Zitat' }).locator('.quote')).toContainText('Nachricht gelöscht');

  // Thread: reply in the panel, root shows the count at the other side
  const corrected = arvid.locator('.msg', { hasText: 'Zweite Nachricht, korrigiert' });
  await corrected.hover();
  await corrected.getByRole('button', { name: 'Im Thread antworten' }).click();
  const panel = arvid.getByRole('complementary', { name: 'Thread' });
  await panel.getByLabel('Im Thread antworten').fill('Antwort im Thread');
  await panel.getByLabel('Im Thread antworten').press('Enter');
  await expect(lena.locator('.msg', { hasText: 'Zweite Nachricht, korrigiert' }).getByRole('button', { name: /1 Antwort/ })).toBeVisible();
  await expect(lena.getByRole('log')).not.toContainText('Antwort im Thread');

  // Seen by: Lena has read everything
  await expect(arvid.getByLabel(/Gesehen von: Lena Hoffmann/)).toBeVisible();
});
