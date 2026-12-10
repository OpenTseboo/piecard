import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import postgres from 'postgres';
import { login } from './login';

// Own tenant on 127.0.0.3. Needs LiveKit on LIVEKIT_URL (docker run --network host livekit/livekit-server --dev, webhook to :3000/api/livekit).
const DOMAIN = '127.0.0.3';
const base = new URL(process.env.E2E_URL ?? 'http://127.0.0.1:3000');
base.hostname = DOMAIN;
test.use({
  baseURL: base.origin,
  permissions: ['camera', 'microphone'],
  launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--auto-select-desktop-capture-source=Entire screen'] },
});
const sql = postgres(process.env.DATABASE_OWNER_URL!);

test.beforeAll(async () => {
  await sql`delete from workspace where tenant_domain = ${DOMAIN}`;
  execFileSync('node', ['--env-file-if-exists=../../.env', 'scripts/piecard.ts', 'tenant', 'create', '--domain', DOMAIN, '--admin', 'arvid@m3.example', '--name', 'M3 Nord', '--admin-name', 'Arvid H.']);
  const [ws] = await sql`select id from workspace where tenant_domain = ${DOMAIN}`;
  await sql`insert into "user" (workspace_id, email, name) values (${ws.id}, 'lena@m3.example', 'Lena Hoffmann')`;
});
test.afterAll(() => sql.end());

// Any non-transparent pixel on the annotation canvas.
const inked = (page: Page) => page.locator('.draw-layer canvas').evaluate((c: HTMLCanvasElement) =>
  c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0));

test('ring, accept, share, draw for everyone, save to chat, end for all', async ({ browser }) => {
  test.setTimeout(90_000);
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  const lena = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(sql, arvid, 'arvid@m3.example');
  await login(sql, lena, 'lena@m3.example');

  await arvid.goto('/new');
  await arvid.getByLabel(/Lena Hoffmann/).check();
  await arvid.getByRole('button', { name: 'Starten' }).click();
  await expect(arvid.getByLabel('Nachricht an Lena Hoffmann')).toBeVisible();
  await arvid.getByRole('button', { name: 'Video-Call starten' }).click();
  await expect(arvid).toHaveURL(/\/call\//);
  await expect(arvid.getByText('Ende-zu-Ende verschlüsselt')).toBeVisible();

  // DM rings: Lena accepts, both see each other
  const incoming = lena.getByRole('alertdialog', { name: 'Eingehender Anruf' });
  await expect(incoming).toContainText('Arvid H.');
  await incoming.getByRole('button', { name: 'Annehmen' }).click();
  await expect(lena).toHaveURL(/\/call\//);
  await expect(arvid.locator('.tile', { hasText: 'Lena Hoffmann' })).toBeVisible({ timeout: 15_000 });
  await expect(lena.locator('.tile', { hasText: 'Arvid H.' })).toBeVisible();
  await expect.poll(async () => (await sql`select jsonb_array_length(participants) n from call where ended_at is null and conversation_id in (select id from conversation where workspace_id = (select id from workspace where tenant_domain = ${DOMAIN}))`)[0]?.n).toBe(2);

  // Arvid shares, draws; the stroke shows up at Lena
  await arvid.getByRole('button', { name: 'Bildschirm teilen' }).click();
  await expect(lena.getByRole('region', { name: 'Geteilter Bildschirm von Arvid H.' })).toBeVisible({ timeout: 15_000 });
  await arvid.getByRole('button', { name: 'Malen' }).click();
  const layer = arvid.locator('.draw-layer');
  await expect(layer).toBeVisible();
  const b = (await layer.boundingBox())!;
  await arvid.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.3);
  await arvid.mouse.down();
  await arvid.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.4, { steps: 8 });
  await arvid.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.6, { steps: 8 });
  await arvid.mouse.up();
  await expect.poll(() => inked(lena), { timeout: 5000 }).toBe(true);
  await expect(lena.locator('.tile', { hasText: 'Arvid H.' })).not.toContainText('malt', { timeout: 5000 });

  // Raised hand shows at the others
  await arvid.getByRole('button', { name: 'Hand heben' }).click();
  await expect(lena.locator('.tile', { hasText: 'Arvid H.' }).getByRole('img', { name: 'Hand gehoben' })).toBeVisible();

  // Lena cannot clear all (only sharer/admins), but saving works for her
  await lena.getByRole('button', { name: 'Malen' }).click();
  await expect(lena.getByRole('button', { name: 'Alles löschen' })).toHaveCount(0);
  await lena.getByRole('button', { name: 'In Chat sichern' }).click();
  await expect(lena.getByRole('status').filter({ hasText: 'Im Chat gesichert.' })).toBeVisible({ timeout: 10_000 });
  expect((await sql`select count(*)::int n from message m join attachment a on a.message_id = m.id where m.body->>'text' = 'Aus Call-Annotation gespeichert · 1 Markierungen'`)[0].n).toBe(1);

  // Sharer clears for everyone
  await arvid.getByRole('button', { name: 'Alles löschen' }).click();
  await expect.poll(() => inked(lena)).toBe(false);

  // Arvid started the call: ends it for everyone
  await arvid.getByText('Mehr', { exact: true }).click();
  await arvid.getByRole('button', { name: 'Call für alle beenden' }).click();
  await expect(lena.getByText('Der Call ist beendet.')).toBeVisible({ timeout: 10_000 });
  await expect.poll(async () => (await sql`select count(*)::int n from call where ended_at is null and conversation_id in (select id from conversation where workspace_id = (select id from workspace where tenant_domain = ${DOMAIN}))`)[0].n).toBe(0);
});

test('decline with message, LIVE badge and banner, join from the banner', async ({ browser }) => {
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  const lena = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  await login(sql, arvid, 'arvid@m3.example');
  await login(sql, lena, 'lena@m3.example');
  await arvid.goto('/new'); // opens the DM, or creates it when this test runs alone
  await arvid.getByLabel(/Lena Hoffmann/).check();
  await arvid.getByRole('button', { name: 'Starten' }).click();
  await arvid.getByRole('button', { name: 'Audio-Call starten' }).click();
  await expect(arvid).toHaveURL(/\/call\//);

  const incoming = lena.getByRole('alertdialog', { name: 'Eingehender Anruf' });
  await expect(incoming).toContainText('ruft per Audio an');
  await incoming.getByRole('button', { name: 'Kann gerade nicht' }).click();
  await expect(incoming).toBeHidden();
  await expect(arvid.getByRole('status').filter({ hasText: 'Lena Hoffmann hat abgelehnt: „Kann gerade nicht“' })).toBeVisible();

  // Call keeps running: sidebar badge and banner, joining from there
  await expect(lena.getByRole('link', { name: /Arvid H\./ }).getByLabel('Call läuft')).toBeVisible();
  await lena.getByRole('link', { name: /Arvid H\./ }).click();
  await expect(lena.getByRole('log').getByText('Kann gerade nicht')).toBeVisible(); // the decline message is in the chat
  await lena.getByRole('link', { name: 'Beitreten' }).click();
  await expect(arvid.locator('.tile', { hasText: 'Lena Hoffmann' })).toBeVisible({ timeout: 15_000 });

  // Last one out ends the call
  await lena.getByRole('button', { name: 'Verlassen' }).click();
  await arvid.getByRole('button', { name: 'Verlassen' }).click();
  await expect(arvid).toHaveURL(/\/c\//);
  await expect(arvid.locator('.call-banner')).toBeHidden({ timeout: 10_000 });
});

test('devices: microphone and camera picked in settings are the ones the call opens', async ({ browser }) => {
  const page = await (await browser.newContext({ locale: 'de-DE', permissions: ['camera', 'microphone'] })).newPage();
  await page.addInitScript(() => {
    const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (c) => {
      if (c?.audio) sessionStorage.setItem('gumAudio', JSON.stringify(c.audio));
      if (c?.video) sessionStorage.setItem('gumVideo', JSON.stringify(c.video));
      return gum(c);
    };
  });
  await login(sql, page, 'arvid@m3.example');
  await page.goto('/settings/sounds');
  const mic = page.getByRole('combobox', { name: 'Mikrofon' });
  await expect(mic.locator('option').nth(1)).toBeAttached();
  const name = (await mic.locator('option').last().textContent())!;
  await mic.selectOption({ label: name });
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('pc.audio')!).input.name)).toBe(name);
  const cam = page.getByRole('combobox', { name: 'Kamera' });
  await expect(cam.locator('option').nth(1)).toBeAttached();
  const camName = (await cam.locator('option').last().textContent())!;
  await cam.selectOption({ label: camName });

  await sql`update "user" set status = 'active' where email = 'lena@m3.example'`; // /new lists active people only
  await page.goto('/new');
  await page.getByLabel(/Lena Hoffmann/).check();
  await page.getByRole('button', { name: 'Starten' }).click();
  await page.getByRole('button', { name: 'Video-Call starten' }).click();
  await expect(page).toHaveURL(/\/call\//);
  // Chrome hands the call page new device ids: the saved name finds the device again
  await page.getByText('Mehr', { exact: true }).click();
  const inCall = page.getByRole('combobox', { name: 'Mikrofon' });
  await expect(inCall.locator('option:checked')).toHaveText(name);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('gumAudio') ?? '')).toContain(await inCall.inputValue());
  const camInCall = page.getByRole('combobox', { name: 'Kamera' });
  await expect(camInCall.locator('option:checked')).toHaveText(camName);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('gumVideo') ?? '')).toContain(await camInCall.inputValue());
  await page.getByRole('button', { name: 'Verlassen' }).click();
});

test('Linux desktop app: the app joins the call natively, the page draws people and controls', async ({ browser }) => {
  const arvid = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  const lena = await (await browser.newContext({ locale: 'de-DE' })).newPage();
  // The desktop app's WebKitGTK: no WebRTC E2EE, but the Tauri bridge with the native call (src-tauri/src/call.rs).
  await lena.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.RTCRtpScriptTransform;
    delete (RTCRtpSender.prototype as unknown as Record<string, unknown>).createEncodedStreams;
    const calls: [string, unknown][] = (w.__calls = []);
    let mic = true, cam: string | null = null, screen: string | null = null, reacted = false, n = 0;
    // A JPEG frame as the app hands it out: 8 bytes frame number, then the image.
    const frame = async () => {
      const c = document.createElement('canvas'); c.width = 320; c.height = 180;
      const jpeg = await new Promise<Blob>((ok) => c.toBlob((b) => ok(b!), 'image/jpeg'));
      const out = new Uint8Array(8 + jpeg.size);
      new DataView(out.buffer).setBigUint64(0, BigInt(++n), true);
      out.set(new Uint8Array(await jpeg.arrayBuffer()), 8);
      return out.buffer;
    };
    w.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, args: { on?: boolean; path?: string }) => {
        // The call window: here the same page, so the test can follow it.
        if (cmd === 'call_window' && args.path) { sessionStorage.setItem('callWindow', args.path); location.assign(args.path); return null; }
        if (cmd !== 'call_data' && cmd !== 'call_frame' && cmd !== 'call_state') calls.push([cmd, args]);
        if (cmd === 'call_mic') mic = !!args.on;
        if (cmd === 'call_cam') cam = args.on ? 'TR_cam' : null;
        if (cmd === 'call_share') screen = args.on ? 'TR_screen' : null;
        if (cmd === 'call_frame') return frame();
        if (cmd === 'call_devices') return { input: [], output: [], camera: [{ id: '/dev/video0', name: 'Laptop' }, { id: '/dev/video2', name: 'USB' }] };
        if (cmd === 'call_data') {
          if (reacted || mic) return []; // after the mute click, so the test sees it float
          reacted = true;
          return [[1, { from: 'x', topic: 'reaction', payload: Array.from(new TextEncoder().encode('🎉')) }]];
        }
        if (cmd !== 'call_state') return null;
        return [calls.length + (screen ? 1000 : 0), { status: 'live', people: [
          { identity: 'me', name: 'Lena Hoffmann', attributes: {}, speaking: false, mic, cam, screen },
          { identity: 'x', name: 'Arvid H.', attributes: { hand: '1' }, speaking: true, mic: true, cam: null, screen: null },
        ] }];
      },
    };
  });
  await login(sql, arvid, 'arvid@m3.example');
  await login(sql, lena, 'lena@m3.example');
  await arvid.goto('/new');
  await arvid.getByLabel(/Lena Hoffmann/).check();
  await arvid.getByRole('button', { name: 'Starten' }).click();
  await arvid.getByRole('button', { name: 'Audio-Call starten' }).click();
  await lena.getByRole('alertdialog', { name: 'Eingehender Anruf' }).getByRole('button', { name: 'Annehmen' }).click();
  await expect(lena).toHaveURL(/\/call\//);
  expect(await lena.evaluate(() => sessionStorage.getItem('callWindow'))).toMatch(/^\/call\/.+\?video=1$/);

  await expect(lena.locator('.tile.speaking', { hasText: 'Arvid H.' })).toBeVisible();
  await expect(lena.getByRole('img', { name: 'Hand gehoben' })).toBeVisible();
  const join = await lena.evaluate(() => (window as unknown as { __calls: [string, { key?: string; token?: string }][] }).__calls.find((c) => c[0] === 'call_join')?.[1]);
  expect(join?.key).toBeTruthy();
  expect(join?.token).toBeTruthy();
  await lena.getByRole('button', { name: 'Mikrofon' }).click();
  await expect(lena.locator('.tile', { hasText: 'Lena Hoffmann' }).getByLabel('stumm')).toBeVisible();
  // Reactions come and go over the data channel.
  await expect(lena.locator('.tile', { hasText: 'Arvid H.' }).locator('.float-emoji')).toHaveText('🎉');
  await lena.locator('summary', { hasText: 'Reaktion' }).click();
  await lena.getByRole('button', { name: '👍' }).click();
  // My camera: the app films, my tile shows its frames.
  await lena.getByRole('button', { name: 'Kamera', exact: true }).click();
  await expect.poll(() => lena.locator('.tile', { hasText: 'Lena Hoffmann' }).locator('canvas').evaluate((c: HTMLCanvasElement) => c.width)).toBe(320);
  // Another camera while it films: the app switches, the choice stays for next time.
  await lena.getByText('Mehr', { exact: true }).click();
  await lena.getByRole('combobox', { name: 'Kamera' }).selectOption({ label: 'USB' });
  await lena.getByText('Mehr', { exact: true }).click();
  await lena.getByRole('button', { name: 'Kamera', exact: true }).click();
  await expect(lena.locator('.tile', { hasText: 'Lena Hoffmann' }).locator('canvas')).toHaveCount(0);
  // Screen share: the app captures, the page shows the frames on the stage and allows drawing.
  await lena.getByRole('button', { name: 'Bildschirm teilen' }).click();
  const stage = lena.getByRole('region', { name: 'Geteilter Bildschirm von Lena Hoffmann' });
  await expect(stage).toBeVisible();
  await expect.poll(() => stage.locator('.stage-video > canvas').evaluate((c: HTMLCanvasElement) => c.width)).toBe(320);
  await expect(lena.getByRole('button', { name: 'Malen' })).toBeEnabled();
  await lena.getByRole('button', { name: 'Freigabe beenden' }).click();
  await expect(stage).toBeHidden();
  // The chat beside the call (was a 500 page in the Linux app)
  await lena.getByRole('button', { name: 'Chat im Call' }).click();
  const callChat = lena.getByRole('complementary', { name: 'Chat im Call' });
  await callChat.getByRole('textbox').fill('Hallo aus dem Call');
  await callChat.getByRole('textbox').press('Enter');
  await expect(callChat.locator('.msg', { hasText: 'Hallo aus dem Call' })).toBeVisible();
  await expect(lena).toHaveURL(/\/call\//);
  const sent = await lena.evaluate(() => (window as unknown as { __calls: [string, { topic?: string; on?: boolean }][] }).__calls);
  expect(sent.some(([c, a]) => c === 'call_send' && a.topic === 'reaction')).toBe(true);
  expect(sent.filter(([c]) => c === 'call_cam').map(([, a]) => a.on)).toEqual([true, false]);
  expect(sent.filter(([c]) => c === 'call_device')).toEqual([['call_device', { camera: '/dev/video2' }]]);
  expect(sent.filter(([c]) => c === 'call_share').map(([, a]) => a.on)).toEqual([true, false]);
  await lena.getByRole('button', { name: 'Verlassen' }).click();
  await expect(lena).not.toHaveURL(/\/call\//);
  expect(await lena.evaluate(() => (window as unknown as { __calls: [string][] }).__calls.some((c) => c[0] === 'call_leave'))).toBe(true);
  // (the real app closes the call window here; the mock keeps the page, which goes back to the chat)
  await arvid.getByRole('button', { name: 'Verlassen' }).click();
});

test('desktop ring popup: shows the caller, a button reports through the fragment (Linux popup process)', async ({ page }) => {
  await page.goto('/ring?id=u1&name=Ada%20Lovelace&title=Team&video=1');
  await expect(page.getByRole('alertdialog')).toContainText('Ada Lovelace');
  await expect(page.getByRole('alertdialog')).toContainText('Team');
  await page.getByRole('button', { name: /Annehmen|Accept/ }).click();
  await expect(page).toHaveURL(/#video$/);
});
