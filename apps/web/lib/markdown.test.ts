import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blocks, inlineImageIds, parse, plain, toggleTask } from './markdown.ts';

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

test('escapes, labelled links, images only from our uploads', () => {
  assert.deepEqual(parse('2\\*3\\*4 snake\\_case'), ['2*3*4 snake_case']);
  assert.deepEqual(parse('[Doku](https://x.de/a) <https://y.de>'), [{ t: 'a', href: 'https://x.de/a', c: ['Doku'] }, ' ', { t: 'a', href: 'https://y.de' }]);
  assert.deepEqual(parse('[böse](javascript:alert(1))'), ['[böse](javascript:alert(1))']);
  const id = '0b7c2a8e-1111-4222-8333-444455556666';
  assert.deepEqual(parse(`![Plan](/api/files/${id})`), [{ t: 'img', src: `/api/files/${id}`, alt: 'Plan' }]);
  assert.deepEqual(parse('![x](https://tracker.example/p.gif)'), [{ t: 'a', href: 'https://tracker.example/p.gif', c: ['x'] }]);
  assert.deepEqual(inlineImageIds(`a ![](/api/files/${id}) b`), [id]);
});

test('blocks: paragraphs, headings, quotes, code', () => {
  assert.deepEqual(blocks('# Titel\nZeile 1\nZeile 2  \nZeile 3\n\n> zitiert\n> **fett**\n\n```\n# kein Titel\n```'), [
    { t: 'h', level: 1, c: ['Titel'] },
    { t: 'p', c: ['Zeile 1\nZeile 2\nZeile 3'] },
    { t: 'quote', c: [{ t: 'p', c: ['zitiert\n', { t: 'b', c: ['fett'] }] }] },
    { t: 'pre', text: '# kein Titel' },
  ]);
  assert.deepEqual(blocks('Wir sind\n2. Sieger'), [{ t: 'p', c: ['Wir sind\n2. Sieger'] }]);
});

test('blocks: nested lists and tasks, toggled by index', () => {
  const md = '- eins\n  - unter\n- zwei\n\n1. a\n2. b\n\n- [ ] offen\n- [x] erledigt\n  - [ ] tief';
  assert.deepEqual(blocks(md), [
    { t: 'list', ordered: false, start: 1, items: [
      { task: null, c: [{ t: 'p', c: ['eins'] }, { t: 'list', ordered: false, start: 1, items: [{ task: null, c: [{ t: 'p', c: ['unter'] }] }] }] },
      { task: null, c: [{ t: 'p', c: ['zwei'] }] },
    ] },
    { t: 'list', ordered: true, start: 1, items: [{ task: null, c: [{ t: 'p', c: ['a'] }] }, { task: null, c: [{ t: 'p', c: ['b'] }] }] },
    { t: 'list', ordered: false, start: 1, items: [
      { task: { checked: false, index: 0 }, c: [{ t: 'p', c: ['offen'] }] },
      { task: { checked: true, index: 1 }, c: [{ t: 'p', c: ['erledigt'] }, { t: 'list', ordered: false, start: 1, items: [{ task: { checked: false, index: 2 }, c: [{ t: 'p', c: ['tief'] }] }] }] },
    ] },
  ]);
  assert.equal(toggleTask(md, 2), md.replace('  - [ ] tief', '  - [x] tief'));
  assert.equal(toggleTask(md, 1), md.replace('- [x] erledigt', '- [ ] erledigt'));
  assert.equal(toggleTask('```\n- [ ] code\n```\n- [ ] echt', 0), '```\n- [ ] code\n```\n- [x] echt');
  assert.equal(toggleTask('nichts', 0), null);
});

test('plain text for previews', () => {
  assert.equal(plain('# Hallo\n- [ ] **Brot** kaufen\n> [Link](https://x.de) und `code`'), 'Hallo Brot kaufen Link und code');
});
