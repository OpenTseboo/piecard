import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from './markdown.ts';

test('inline styles, links and code', () => {
  assert.deepEqual(parse('**fett** und *kursiv*, _auch_ ~~weg~~'), [
    { t: 'b', c: ['fett'] }, ' und ', { t: 'i', c: ['kursiv'] }, ', ', { t: 'i', c: ['auch'] }, ' ', { t: 's', c: ['weg'] },
  ]);
  assert.deepEqual(parse('siehe https://example.com/a?b=1.'), ['siehe ', { t: 'a', href: 'https://example.com/a?b=1' }, '.']);
  assert.deepEqual(parse('`**nicht fett**`'), [{ t: 'code', text: '**nicht fett**' }]);
  assert.deepEqual(parse('**siehe https://x.de**'), [{ t: 'b', c: ['siehe ', { t: 'a', href: 'https://x.de' }] }]);
});

test('no false positives', () => {
  assert.deepEqual(parse('snake_case_name und 2*3*4'), ['snake_case_name und 2*3*4']);
  assert.deepEqual(parse('javascript:alert(1) und ``` offen'), ['javascript:alert(1) und ``` offen']);
});

test('code blocks', () => {
  assert.deepEqual(parse('vorher\n```ts\nconst a = **1**;\n```\nnachher'), ['vorher\n', { t: 'pre', text: 'const a = **1**;' }, '\nnachher']);
});

test('mentions only for known names, longest first', () => {
  const names = ['Jonas Weber', 'Jonas', 'Sven'];
  assert.deepEqual(parse('@Jonas die Stellen, @Jonas Weber, @Svenja, @Sven.', names), [
    { t: 'at', name: 'Jonas' }, ' die Stellen, ', { t: 'at', name: 'Jonas Weber' }, ', @Svenja, ', { t: 'at', name: 'Sven' }, '.',
  ]);
  assert.deepEqual(parse('@Jonas', []), ['@Jonas']);
});
