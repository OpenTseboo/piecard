import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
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
