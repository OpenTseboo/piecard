import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockedDestination, findContact, maskNumbers, formatNumber, matchContact, normalizeNumber, parseVcards, planImport, searchNumber } from './phone.ts';

test('normalize variants', () => {
  for (const raw of ['0221 4710-552', '+49 (0)221 4710552', '0049 221 4710552', '+492214710552']) {
    assert.equal(normalizeNumber(raw), '+492214710552', raw);
  }
  assert.equal(normalizeNumber('0171 1234567'), '+491711234567');
  assert.equal(normalizeNumber('**31#'), null);
  assert.equal(normalizeNumber('*31#'), null);
  assert.equal(normalizeNumber('abc'), null);
  assert.equal(normalizeNumber('  '), null);
});

test('blocked', () => {
  assert.equal(blockedDestination('+499001234567'), true);
  assert.equal(blockedDestination('+491371234'), true);
  assert.equal(blockedDestination('+49118123'), true);
  assert.equal(blockedDestination('+49191234567'), true);
  assert.equal(blockedDestination('+492214710552'), false);
  assert.equal(blockedDestination('+491711234567'), false);
  assert.equal(blockedDestination('+8812345'), true);
  assert.equal(blockedDestination('+8701234'), true);
  for (const n of ['+491801234567', '+497001234567', '+4912345678', '+5371234567', '+2521234567', '+6881234', '+18761234567', '+18091234567'])
    assert.equal(blockedDestination(n), true, n);
  for (const n of ['+12125551234', '+14165551234', '+4930123456', '+4915112345678', '+5511987654321', '+2341234567'])
    assert.equal(blockedDestination(n), false, n);
});

test('trunk zero after +49 does not bypass the premium block', () => {
  for (const raw of ['+49 0900 1234567', '0049 0900 1234567', '+49 (0) 0900 1234567']) {
    assert.equal(normalizeNumber(raw), '+499001234567', raw);
    assert.equal(blockedDestination(normalizeNumber(raw)!), true, raw);
  }
  assert.equal(normalizeNumber('+49 0221 4710552'), '+492214710552');
  assert.equal(blockedDestination('+4909001234567'), true);
  assert.equal(blockedDestination('+49009001234567'), true);
});

const LINPHONE = [
  'BEGIN:VCARD', 'VERSION:3.0', 'N:Kaiser;Bernd;;;', 'ORG:Druckerei Kaiser',
  'TEL;TYPE=WORK:0221 4710 552', 'TEL;TYPE=CELL:+49 171 1234567', 'TEL:**31#',
  'NOTE:Liefert immer', '  pünktlich\\, meistens', 'END:VCARD',
  'BEGIN:VCARD', 'VERSION:2.1', 'FN;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:J=C3=BCrgen',
  'TEL;HOME:0221 99999', 'END:VCARD', '',
].join('\r\n');

test('parse linphone export', () => {
  const [a, b] = parseVcards(LINPHONE);
  assert.equal(a.name, 'Bernd Kaiser');
  assert.equal(a.company, 'Druckerei Kaiser');
  assert.equal(a.note, 'Liefert immer pünktlich, meistens');
  assert.deepEqual(a.numbers, [
    { number: '+492214710552', label: 'Geschäftlich' },
    { number: '+491711234567', label: 'Mobil' },
  ]);
  assert.equal(b.name, 'Jürgen');
  assert.deepEqual(b.numbers, [{ number: '+4922199999', label: 'Privat' }]);
});

test('find contact', () => {
  const list = parseVcards(LINPHONE);
  assert.equal(findContact(list, '+491711234567')?.name, 'Bernd Kaiser');
  assert.equal(findContact(list, '+4922199999')?.name, 'Jürgen');
  assert.equal(findContact(list, '+49000'), undefined);
});

test('checkSipInput rejects control characters and bad hosts', async () => {
  const { checkSipInput } = await import('./phone.ts');
  const ok = { server: 'pbx.easybell.de', domain: '', username: '4711', password: 'pw', displayName: 'Nord', number: '0221 4711 230' };
  assert.equal(checkSipInput(ok)?.number, '+492214711230');
  assert.equal(checkSipInput(ok)?.domain, null);
  for (const bad of [{ username: 'a\nb' }, { displayName: 'a\x01b' }, { password: 'pw\r\n[x]' }, { server: 'a b' }, { domain: 'x\ty' }, { number: 'abc' }]) {
    assert.equal(checkSipInput({ ...ok, ...bad }), null, JSON.stringify(bad));
  }
});

test('matchContact matches the typed prefix of a number', () => {
  const list = [{ name: 'Bernd', numbers: [{ number: '+4922147100552' }] }];
  assert.equal(matchContact(list, '0221 4710')?.number, '+4922147100552');
  assert.equal(matchContact(list, '+49 221 4710 0552')?.contact.name, 'Bernd');
  assert.equal(matchContact(list, '022'), undefined); // too short
  assert.equal(matchContact(list, '0171 123'), undefined);
  assert.equal(matchContact(list, '*31#'), undefined);
});

test('format number', () => {
  assert.equal(formatNumber('+492214710552'), '+49 221 4710552');
  assert.equal(formatNumber('+4369912345'), '+4369912345');
});

test('import merges by number and never overwrites', () => {
  const old = { id: 'a', name: 'Kerstin', company: 'Alt GmbH', role: null, email: null, note: null, numbers: [{ number: '+492214710552', label: 'Geschäftlich' }] };
  const parsed = [
    { name: 'Kerstin B.', company: 'Neu AG', email: 'k@x.de', numbers: [{ number: '+492214710552', label: 'Mobil' }, { number: '+491729876543', label: 'Mobil' }] },
    { name: 'Mama', numbers: [{ number: '+491712345678', label: 'Mobil' }] },
    { name: 'Mama 2', note: 'hi', numbers: [{ number: '+491712345678', label: 'Privat' }] }, // duplicate inside the file
    { name: 'Ohne Nummer', numbers: [] },
  ];
  const r = planImport([old], parsed);
  assert.deepEqual([r.added, r.merged, r.skipped], [1, 2, 1]);
  const k = r.rows.find((x) => x.id === 'a')!;
  assert.equal(k.name, 'Kerstin');
  assert.equal(k.company, 'Alt GmbH');
  assert.equal(k.email, 'k@x.de');
  assert.equal(k.numbers.length, 2);
  const m = r.rows.find((x) => x.id === null)!;
  assert.deepEqual([m.name, m.note, m.numbers.length], ['Mama', 'hi', 1]);
  assert.equal(planImport([old], [{ name: 'x', numbers: [{ number: '+492214710552', label: 'a' }] }]).rows.length, 0); // nothing new: no write
});

test('number search maps national input', () => {
  const c = [{ number: '+492214710552' }];
  for (const q of ['0221 47', '+49 221 4710', '0049221', '4710', '221']) assert.ok(searchNumber(c, q), q);
  for (const q of ['0171', 'abc', '5', '']) assert.ok(!searchNumber(c, q), q);
});

test('log lines mask phone numbers', () => {
  const m = maskNumbers('Failed query: insert … params: w1,+4917112345678,0221 4710552,ringing');
  assert.ok(!/171123|4710552|0221/.test(m), m);
  assert.match(m, /Failed query/);
  assert.equal(maskNumbers('fetch failed'), 'fetch failed');
});
