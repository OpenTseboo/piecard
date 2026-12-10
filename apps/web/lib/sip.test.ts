import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { accountConf, openPassword, sealPassword, syncAll } from './sip.ts';

process.env.SIP_SECRET = 'test-secret';

const acc = (id: string) => ({
  id, workspaceId: 'w1', userId: 'u-' + id, provider: 'easybell' as const, server: 'sip.easybell.de', domain: null as string | null, username: 'user' + id,
  password: sealPassword('pw-' + id), displayName: 'Arvid', number: '+4930123456', transport: 'tls' as const,
  clir: false, allowPremium: false, createdAt: new Date(),
});

test('seal roundtrip', () => {
  const a = sealPassword('geheim');
  assert.equal(openPassword(a), 'geheim');
  assert.notEqual(a, sealPassword('geheim'));
  assert.match(a, /^v1\./);
});

test('seal rejects tampering', () => {
  const a = sealPassword('geheim');
  const i = a.length - 2;
  const bad = a.slice(0, i) + (a[i] === 'A' ? 'B' : 'A') + a.slice(i + 1);
  assert.throws(() => openPassword(bad));
});

test('accountConf has no foreign data', () => {
  const conf = accountConf(acc('a1'), 's3cret');
  assert.match(conf, /^line=yes$/m);
  assert.match(conf, /^set_var=PC_ACCOUNT=a1$/m);
  assert.match(conf, /^transport=transport-tls$/m);
  assert.match(conf, /^context=from-provider$/m);
  const sections = conf.split(/^(?=\[)/m);
  assert.deepEqual(sections.filter((s) => s.includes('s3cret')).map((s) => s.split('\n')[0]), ['[a1-auth]']);
  assert.throws(() => accountConf({ ...acc('a1'), displayName: 'x\n[evil]' }, 's3cret'));
  assert.match(accountConf(acc('a1'), 'a;b'), /^password=a\\;b$/m);
});

test('accountConf uses domain for from and client uri', () => {
  const conf = accountConf({ ...acc('a1'), server: 'pbx.easybell.de', domain: 'sip.easybell.de' }, 's3cret');
  assert.match(conf, /^from_domain=sip\.easybell\.de$/m);
  assert.match(conf, /^client_uri=sip:usera1@sip\.easybell\.de$/m);
  assert.match(conf, /^server_uri=sip:pbx\.easybell\.de\\;transport=tls$/m);
  assert.match(conf, /^contact=sip:pbx\.easybell\.de\\;transport=tls$/m);
  assert.match(conf, /^media_encryption=sdes$/m);
});

test('accountConf without domain falls back to server, udp has no sdes', () => {
  const conf = accountConf({ ...acc('a1'), transport: 'udp' }, 's3cret');
  assert.match(conf, /^from_domain=sip\.easybell\.de$/m);
  assert.match(conf, /^server_uri=sip:sip\.easybell\.de$/m);
  assert.doesNotMatch(conf, /media_encryption/);
});

test('syncAll writes every account', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sip-'));
  process.env.SIP_CONF_DIR = dir;
  await writeFile(join(dir, 'stale.conf'), 'old');
  const calls: Record<string, string>[] = [];
  await syncAll({ accounts: async () => [acc('a1'), acc('a2')], ami: async (a) => (calls.push(a), []) });
  assert.deepEqual((await readdir(dir)).sort(), ['a1.conf', 'a2.conf']);
  assert.match(await readFile(join(dir, 'a2.conf'), 'utf8'), /^password=pw-a2$/m);
  assert.equal((await stat(join(dir, 'a1.conf'))).mode & 0o777, 0o600);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { Action: 'Reload', Module: 'res_pjsip.so' });
});
