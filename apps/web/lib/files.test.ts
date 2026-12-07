import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanMime, disposition, isInline, kindOf, parseRange, parseVoice } from './files.ts';

test('mime and kind', () => {
  assert.equal(cleanMime('Audio/WebM;codecs=opus'), 'audio/webm');
  assert.equal(cleanMime('<script>'), 'application/octet-stream');
  assert.equal(cleanMime(null), 'application/octet-stream');
  assert.equal(kindOf('image/png', false), 'image');
  assert.equal(kindOf('image/svg+xml', false), 'file');
  assert.equal(kindOf('audio/webm', true), 'voice');
  assert.equal(kindOf('application/pdf', false), 'file');
});

test('only safe types inline', () => {
  for (const m of ['image/png', 'audio/mp4', 'application/pdf']) assert.ok(isInline(m), m);
  for (const m of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'application/octet-stream']) assert.ok(!isInline(m), m);
  assert.equal(disposition(false, "a b'(1).pdf"), "attachment; filename*=UTF-8''a%20b%27%281%29.pdf");
});

test('voice meta', () => {
  assert.deepEqual(parseVoice('24000', '0,0.5,2,x'), { durationMs: 24000, waveform: [0, 0.5, 1] });
  assert.equal(parseVoice(null, '1'), null);
  assert.equal(parseVoice('-1', ''), null);
  assert.equal(parseVoice(String(12 * 60_000), ''), null);
});

test('range', () => {
  assert.deepEqual(parseRange('bytes=0-99', 1000), { start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=900-', 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange('bytes=-100', 1000), { start: 900, end: 999 });
  assert.deepEqual(parseRange('bytes=0-5000', 1000), { start: 0, end: 999 });
  assert.equal(parseRange('bytes=1000-', 1000), 'invalid');
  assert.equal(parseRange('bytes=0-1,5-6', 1000), null);
  assert.equal(parseRange(null, 1000), null);
});
