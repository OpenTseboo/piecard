import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import postgres from 'postgres';
import { login as loginAs } from './login';

// Own tenant on 127.0.0.2 so it can run next to chat.spec.ts (127.0.0.1).
const DOMAIN = '127.0.0.2';
const base = new URL(process.env.E2E_URL ?? 'http://127.0.0.1:3000');
base.hostname = DOMAIN;
test.use({ baseURL: base.origin });
const sql = postgres(process.env.DATABASE_OWNER_URL!);
const login = (page: Parameters<typeof loginAs>[1], email: string) => loginAs(sql, page, email);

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
  // Mention picker and Markdown
  await box.pressSequentially('**Wichtig** für @Le');
  await arvid.getByRole('option', { name: 'Lena Hoffmann' }).click();
  await expect(box).toHaveText('Wichtig für @Lena Hoffmann'); // ** became bold while typing
  await expect(box.locator('strong')).toHaveText('Wichtig');
  await box.press('Enter');

  await lena.getByRole('link', { name: /Arvid H\./ }).click();
  const first = lena.locator('.msg', { hasText: 'Erste Nachricht' });
  await expect(first).toBeVisible();
  const md = lena.locator('.msg', { hasText: 'Wichtig' });
  await expect(md.locator('strong')).toHaveText('Wichtig');
  await expect(md.locator('.mention')).toHaveText('@Lena Hoffmann');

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

  // In "do not disturb" Lena reads without a receipt, also not after a reload; her own unread count still clears
  await sql`update "user" set sounds = sounds || '{"dndUntil": "9999-12-31T00:00:00.000Z"}' where email = 'lena@m2.example'`;
  await arvid.getByLabel('Nachricht an Lena Hoffmann').fill('Liest du das?');
  await arvid.keyboard.press('Enter');
  await expect(lena.getByRole('log')).toContainText('Liest du das?');
  await expect.poll(async () => (await sql`select p.last_read_message_id = (select max(id) from message where conversation_id = p.conversation_id) ok
    from participant p join "user" u on u.id = p.user_id where u.email = 'lena@m2.example' and p.conversation_id = (select conversation_id from message where body->>'text' = 'Liest du das?')`)[0].ok).toBe(true);
  await arvid.reload();
  await expect(arvid.getByRole('log')).toContainText('Liest du das?');
  await expect(arvid.getByLabel(/Gesehen von/)).toHaveCount(0);
  await sql`update "user" set sounds = sounds - 'dndUntil' where email = 'lena@m2.example'`;
});

test('@raum mentions everyone in a group', async ({ browser }) => {
  const [ws] = await sql`select id from workspace where tenant_domain = ${DOMAIN}`;
  await sql`insert into "user" (workspace_id, email, name, status) values (${ws.id}, 'tom@m2.example', 'Tom Berg', 'active') on conflict do nothing`;
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  const lena = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(arvid, 'arvid@m2.example');
  await login(lena, 'lena@m2.example');

  await arvid.goto('/new');
  await arvid.getByLabel(/Lena Hoffmann/).check();
  await arvid.getByLabel(/Tom Berg/).check();
  await arvid.getByLabel('Name (für eine Team-Gruppe)').fill('Planung');
  await arvid.getByRole('button', { name: 'Starten' }).click();
  const box = arvid.getByLabel('Nachricht an Planung');
  await box.pressSequentially('Bitte lesen @ra');
  await arvid.getByRole('option', { name: /@raum/ }).click();
  await expect(box).toHaveText('Bitte lesen @raum');
  await box.press('Enter');

  await lena.getByRole('link', { name: /Planung/ }).click();
  await expect(lena.locator('.msg', { hasText: 'Bitte lesen' }).locator('.mention')).toHaveText('@raum');
});

test('appear offline: no presence, typing or read receipts until back online', async ({ browser }) => {
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  const lena = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(arvid, 'arvid@m2.example');
  await login(lena, 'lena@m2.example');
  for (const [page, other] of [[arvid, /Lena Hoffmann/], [lena, /Arvid H\./]] as const) {
    await page.goto('/new');
    await page.getByLabel(other).check();
    await page.getByRole('button', { name: 'Starten' }).click();
  }
  const status = arvid.locator('.person-status').first();
  await expect(status).toHaveText('Online');

  await lena.getByLabel('Konto').click();
  await lena.getByRole('group', { name: 'Offline anzeigen' }).getByRole('button', { name: 'Dauerhaft' }).click();
  await expect(lena.getByText('Wird als offline angezeigt')).toBeVisible();
  await expect(status).not.toHaveText('Online');

  await lena.getByLabel('Nachricht an Arvid H.').pressSequentially('tippe', { delay: 100 });
  await arvid.waitForTimeout(1500);
  await expect(arvid.getByText('Lena schreibt …')).toHaveCount(0);
  await lena.getByLabel('Nachricht an Arvid H.').fill('');

  await arvid.getByLabel('Nachricht an Lena Hoffmann').fill('Bist du da?');
  await arvid.keyboard.press('Enter');
  await expect(lena.getByRole('log')).toContainText('Bist du da?');
  await expect.poll(async () => (await sql`select p.last_read_message_id = (select max(id) from message where conversation_id = p.conversation_id) ok
    from participant p join "user" u on u.id = p.user_id where u.email = 'lena@m2.example' and p.conversation_id = (select conversation_id from message where body->>'text' = 'Bist du da?')`)[0].ok).toBe(true);
  await arvid.reload();
  await expect(arvid.getByRole('log')).toContainText('Bist du da?');
  await expect(arvid.getByLabel(/Gesehen von/)).toHaveCount(0);

  await lena.getByRole('button', { name: 'Wieder online anzeigen' }).click(); // menu is still open
  await expect(arvid.locator('.person-status').first()).toHaveText('Online');
});

test('editor: formatting is stored as Markdown, checklists are shared', async ({ browser }) => {
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  const lena = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(arvid, 'arvid@m2.example');
  await login(lena, 'lena@m2.example');
  for (const [page, other] of [[arvid, /Lena Hoffmann/], [lena, /Arvid H\./]] as const) {
    await page.goto('/new');
    await page.getByLabel(other).check();
    await page.getByRole('button', { name: 'Starten' }).click();
  }
  const k = arvid.keyboard;
  await arvid.getByLabel('Nachricht an Lena Hoffmann').click();
  await k.type('## Einkauf');
  await k.press('Shift+Enter');
  await k.type('[ ] Brot');
  await k.press('Shift+Enter');
  await k.type('Milch');
  await k.press('Shift+Enter');
  await k.press('Shift+Enter'); // empty item leaves the list
  await k.press('Control+b'); await k.type('fett'); await k.press('Control+b');
  await k.type(' und ');
  await arvid.getByRole('button', { name: 'Kursiv' }).click();
  await k.type('schräg');
  await k.press('Enter');

  const stored = async () => (await sql`select body->>'text' t from message where body->>'text' like '## Einkauf%' order by id desc limit 1`)[0]?.t;
  await expect.poll(stored).toBe('## Einkauf\n\n- [ ] Brot\n- [ ] Milch\n\n**fett** und *schräg*');
  const log = lena.getByRole('log');
  await expect(log.getByRole('heading', { name: 'Einkauf' })).toBeVisible();
  await expect(log.locator('strong', { hasText: 'fett' })).toBeVisible();
  await log.getByRole('checkbox', { name: 'Brot' }).click(); // flips once the server has it
  await expect(arvid.getByRole('log').getByRole('checkbox', { name: 'Brot' })).toBeChecked();
  await expect.poll(stored).toBe('## Einkauf\n\n- [x] Brot\n- [ ] Milch\n\n**fett** und *schräg*');
  await expect(arvid.getByRole('log').getByRole('checkbox', { name: 'Milch' })).not.toBeChecked();

  // A pasted image is uploaded and shown inline, not again in the attachment list
  await arvid.getByLabel('Nachricht an Lena Hoffmann').click();
  await arvid.evaluate(async () => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([png], 'Skizze.png', { type: 'image/png' }));
    document.querySelector('.composer .ProseMirror')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await expect(arvid.locator('.composer .ProseMirror img[alt="Skizze"]')).toBeVisible();
  await k.press('Enter');
  const img = log.getByRole('img', { name: 'Skizze' });
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(1); // Lena may load it: bound to the message
  await expect(log.locator('.msg', { has: img }).locator('.att-list')).toHaveCount(0);
  // A click opens it large in the page (the desktop app has no tabs), Escape closes it
  const viewer = log.page();
  await img.click();
  const box = viewer.getByRole('dialog', { name: 'Skizze' });
  await expect(box.getByRole('img', { name: 'Skizze' })).toBeVisible();
  await viewer.keyboard.press('Escape');
  await expect(box).toBeHidden();
  expect(viewer.context().pages()).toHaveLength(1);
});

test('profile picture: upload, others see it, remove', async ({ browser }) => {
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  const lena = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(arvid, 'arvid@m2.example');
  await login(lena, 'lena@m2.example');
  const [{ id }] = await sql`select id from "user" where email = 'arvid@m2.example'`;
  const bg = (page: typeof arvid) => page.locator(`.avatar[data-u="${id}"]`).first().evaluate((e) => getComputedStyle(e).backgroundImage);

  await arvid.goto('/settings/profile');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  await arvid.getByLabel('Profilbild').setInputFiles({ name: 'ich.png', mimeType: 'image/png', buffer: png });
  await expect(arvid.getByText('Profilbild gespeichert')).toBeVisible();
  await expect.poll(() => bg(arvid)).toContain('/api/avatar/');

  await lena.goto('/new');
  await lena.getByLabel(/Arvid H\./).check();
  await lena.getByRole('button', { name: 'Starten' }).click();
  await expect.poll(() => bg(lena)).toContain('/api/avatar/');
  const url = (await bg(lena)).match(/url\("?([^")]+)/)![1];
  expect((await lena.request.get(url)).status()).toBe(200);

  await arvid.getByRole('button', { name: 'Entfernen' }).click();
  await expect(arvid.getByText('Profilbild entfernt')).toBeVisible();
  await expect.poll(() => bg(arvid)).toBe('none');
  expect((await lena.request.get(url)).status()).toBe(404);
});

test('status text and remind me later', async ({ browser }) => {
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  const lena = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(arvid, 'arvid@m2.example');
  await login(lena, 'lena@m2.example');

  // Arvid sets a status that ends tonight
  await arvid.goto('/');
  await arvid.getByLabel('Konto').click();
  const group = arvid.getByRole('group', { name: 'Status' });
  await group.getByRole('button', { name: 'Status setzen …' }).click();
  await group.getByRole('button', { name: '🌴 Im Urlaub' }).click();
  await group.getByRole('radio', { name: 'Heute Abend' }).click();
  await group.getByRole('button', { name: 'Speichern' }).click();
  await expect(group.getByRole('button', { name: 'Status entfernen' })).toBeVisible();
  await expect(group).toContainText('bis');

  // Lena sees it in the DM header and on the profile card
  await lena.goto('/new');
  await lena.getByLabel(/Arvid H\./).check();
  await lena.getByRole('button', { name: 'Starten' }).click();
  await expect(lena.locator('.main-head')).toContainText('🌴 Im Urlaub');
  await lena.locator('.main-head').getByRole('button', { name: 'Arvid H.' }).click();
  await expect(lena.getByRole('dialog', { name: 'Arvid H.' })).toContainText('🌴 Im Urlaub');
  await lena.keyboard.press('Escape');

  // Lena: remind me later of her own message
  const box = lena.getByLabel('Nachricht an Arvid H.');
  await box.fill('Angebot prüfen');
  await box.press('Enter');
  const msg = lena.locator('.msg', { hasText: 'Angebot prüfen' });
  await msg.hover();
  await msg.getByLabel('Mehr').click();
  await msg.getByRole('button', { name: 'In 20 Minuten' }).click();
  await expect(msg.locator('.msg-reminder')).toBeVisible();
  const nav = lena.getByRole('link', { name: /Erinnerungen/ });
  await expect(nav).toBeVisible();
  await expect(nav.locator('.badge')).toHaveCount(0);

  // Falls due in 2 s: the open client fires it, the sidebar counts it
  await sql`update reminder set at = now() + interval '2 seconds'`;
  await lena.reload();
  await expect(lena.getByText('Erinnerung: Nachricht von Lena Hoffmann')).toBeVisible({ timeout: 10_000 });
  await expect(nav.getByLabel('1 fällig')).toBeVisible();
  await nav.click();
  await expect(lena.getByRole('main')).toContainText('Fällig');
  await lena.getByRole('main').getByRole('button', { name: 'Erledigt' }).click();
  await expect(lena.getByText('Keine Erinnerungen')).toBeVisible();
  await expect(nav).toHaveCount(0);

  // Cleared status is gone for others
  await arvid.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Status entfernen' }).click();
  await expect(arvid.getByRole('group', { name: 'Status' }).getByRole('button', { name: 'Status entfernen' })).toHaveCount(0);
  await lena.goBack();
  await lena.reload();
  await expect(lena.locator('.main-head')).not.toContainText('Im Urlaub');
});

test('delete own account: password, anonymized, messages stay, last admin cannot', async ({ browser }) => {
  const [ws] = await sql`select id from workspace where tenant_domain = ${DOMAIN}`;
  await sql`insert into "user" (workspace_id, email, name) values (${ws.id}, 'mia@m2.example', 'Mia Kern') on conflict do nothing`;
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  const mia = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(arvid, 'arvid@m2.example');
  await login(mia, 'mia@m2.example');

  // Mia writes Arvid, then deletes her account (wrong password first)
  await mia.goto('/new');
  await mia.getByLabel(/Arvid H\./).check();
  await mia.getByRole('button', { name: 'Starten' }).click();
  const box = mia.getByLabel('Nachricht an Arvid H.');
  await box.fill('Tschüss zusammen');
  await box.press('Enter');
  await expect(mia.locator('.msg', { hasText: 'Tschüss zusammen' })).toBeVisible();
  await mia.goto('/settings/profile');
  await mia.getByText('Konto löschen').click();
  await mia.getByLabel('Passwort zur Bestätigung').fill('falsch-falsch-1');
  await mia.getByRole('button', { name: 'Konto endgültig löschen' }).click();
  await expect(mia.locator('.notice.error')).toContainText('Das aktuelle Passwort stimmt nicht.');
  await mia.getByText('Konto löschen').click();
  await mia.getByLabel('Passwort zur Bestätigung').fill('sehr-geheim-123');
  await mia.getByRole('button', { name: 'Konto endgültig löschen' }).click();
  await expect(mia).toHaveURL(/\/login\?deleted=1/);
  await expect(mia.locator('.notice')).toContainText('Dein Konto ist gelöscht.');

  // Row anonymized, address free again; Arvid still has the DM and the message
  const [u] = await sql`select name, email, status, password_hash from "user" where email like 'deleted-%@deleted.invalid'`;
  expect(u).toMatchObject({ name: 'Gelöschtes Konto', status: 'disabled', password_hash: null });
  expect((await sql`select 1 from auth_token t join "user" u on u.id = t.user_id where u.email = ${u.email}`).length).toBe(0);
  await arvid.goto('/');
  await arvid.getByRole('link', { name: /Gelöschtes Konto/ }).click();
  await expect(arvid.locator('.msg', { hasText: 'Tschüss zusammen' })).toContainText('Gelöschtes Konto');
  await arvid.goto('/settings/accounts');
  await expect(arvid.getByText('Gelöschtes Konto')).toHaveCount(0);

  // The only admin cannot delete themselves
  await arvid.goto('/settings/profile');
  await arvid.getByText('Konto löschen').click();
  await arvid.getByLabel('Passwort zur Bestätigung').fill('sehr-geheim-123');
  await arvid.getByRole('button', { name: 'Konto endgültig löschen' }).click();
  await expect(arvid.locator('.notice.error')).toContainText('mindestens einen aktiven Admin');
});

test('MCP: token from settings, tools act with my rights, revoke ends access', async ({ browser, request }) => {
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  const lena = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(arvid, 'arvid@m2.example');
  await login(lena, 'lena@m2.example');

  await arvid.goto('/settings/devices');
  await arvid.getByLabel('Name des Zugangs').fill('Claude');
  await arvid.getByRole('button', { name: 'Zugang erstellen' }).click();
  const token = (await arvid.locator('.notice code').first().textContent())!;
  expect(token.length).toBeGreaterThan(30);

  let n = 0;
  const rpc = (method: string, params: object = {}, auth = token) =>
    request.post('/api/mcp', { headers: { Authorization: `Bearer ${auth}`, Accept: 'application/json, text/event-stream' }, data: { jsonrpc: '2.0', id: ++n, method, params } });
  const tool = async (name: string, args: object = {}) => {
    const r = await (await rpc('tools/call', { name, arguments: args })).json();
    return r.result as { isError?: boolean; content: { type: string; text?: string; data?: string; mimeType?: string }[] };
  };
  const data = async (name: string, args: object = {}) => JSON.parse((await tool(name, args)).content[0].text!);

  expect((await request.post('/api/mcp', { data: { jsonrpc: '2.0', id: 0, method: 'ping' } })).status()).toBe(401);
  const init = await (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } })).json();
  expect(init.result.serverInfo.name).toBe('piecard');
  expect((await rpc('notifications/initialized')).status()).toBe(200); // has an id here, so answered; real notifications get 202
  const tools = (await (await rpc('tools/list')).json()).result.tools.map((t: { name: string }) => t.name);
  expect(tools).toEqual(expect.arrayContaining(['list_conversations', 'read_messages', 'send_message', 'get_file', 'search']));

  expect((await data('whoami')).name).toBe('Arvid H.');
  const lenaId = (await data('search', { query: 'Lena' })).people[0].id;
  const dm = (await data('open_dm', { user_id: lenaId })).conversation_id;
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const sent = await data('send_message', { conversation_id: dm, text: 'Hallo von **Claude**', files: [{ name: 'punkt.png', mime_type: 'image/png', data: png }] });
  expect(sent.files[0].kind).toBe('image');

  // Lena sees it like any message from Arvid, with the image
  await lena.goto(`/c/${dm}`);
  const msg = lena.locator('.msg', { hasText: 'Hallo von Claude' });
  await expect(msg.locator('strong')).toHaveText('Claude');
  await expect(msg.locator('img').first()).toBeVisible();
  const box = lena.getByLabel('Nachricht an Arvid H.');
  await box.fill('Antwort von Lena');
  await box.press('Enter');

  await expect.poll(async () => (await data('read_messages', { conversation_id: dm })).map((m: { text: string }) => m.text)).toContain('Antwort von Lena');
  const file = await tool('get_file', { file_id: sent.files[0].id });
  expect(file.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png', data: png });
  await data('react', { message_id: sent.id, emoji: '👍' });
  await expect(msg.locator('.chip', { hasText: '👍' }).first()).toBeVisible();

  // Rights are Arvid's: no foreign conversation, no foreign message
  expect((await tool('read_messages', { conversation_id: '00000000-0000-0000-0000-000000000000' })).isError).toBe(true);
  const lenaMsg = (await data('read_messages', { conversation_id: dm })).find((m: { text: string }) => m.text === 'Antwort von Lena');
  expect((await tool('edit_message', { message_id: lenaMsg.id, text: 'gehackt' })).isError).toBe(true);

  const room = (await data('create_conversation', { name: 'KI-Raum', member_ids: [lenaId] })).conversation_id;
  expect((await data('list_conversations')).find((c: { id: string }) => c.id === room).title).toBe('KI-Raum');
  expect((await tool('create_conversation', { member_ids: [] })).isError).toBe(true);

  await arvid.reload();
  await arvid.locator('.set-row', { hasText: 'Claude' }).getByRole('button', { name: 'Widerrufen' }).click();
  await expect(arvid.locator('.set-row', { hasText: 'Gültig bis' })).toHaveCount(0);
  expect((await rpc('ping')).status()).toBe(401);
});

test('phone: composer stays on screen in a long chat; row menus in the accounts table are not clipped', async ({ browser }) => {
  const arvid = await (await browser.newContext({ locale: 'de-DE', viewport: { width: 390, height: 700 } })).newPage();
  await sql`update "user" set status = 'active' where email = 'lena@m2.example'`; // runs alone too
  await login(arvid, 'arvid@m2.example');
  await arvid.goto('/new');
  await arvid.getByLabel(/Lena Hoffmann/).check();
  await arvid.getByRole('button', { name: 'Starten' }).click();
  const box = arvid.getByLabel('Nachricht an Lena Hoffmann');
  for (let i = 0; i < 25; i++) { await box.fill(`Zeile ${i}`); await box.press('Enter'); }
  await expect(arvid.locator('.msg.pending')).toHaveCount(0, { timeout: 15000 }); // queued sends would be lost on reload
  await arvid.reload();
  await expect(box).toBeInViewport({ ratio: 1 });
  await expect(arvid.getByText('Zeile 24', { exact: true })).toBeInViewport();

  await arvid.setViewportSize({ width: 1280, height: 400 });
  await arvid.goto('/settings/accounts');
  await arvid.getByLabel('Aktionen für Lena Hoffmann').click();
  await expect(arvid.getByRole('button', { name: 'Deaktivieren' })).toBeInViewport({ ratio: 1 });
});
