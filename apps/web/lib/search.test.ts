import { test } from 'node:test';
import assert from 'node:assert/strict';
import { likeEscape, MARK, prefixParts, splitMarks } from './search.ts';

const [a, b] = MARK;

test('splitMarks', () => {
  assert.deepEqual(splitMarks(`Das ${a}Projekt${b} läuft, ${a}<b>${b}`), [
    { text: 'Das ', hit: false }, { text: 'Projekt', hit: true }, { text: ' läuft, ', hit: false }, { text: '<b>', hit: true },
  ]);
  assert.deepEqual(splitMarks('plain'), [{ text: 'plain', hit: false }]);
});

test('prefixParts', () => {
  assert.deepEqual(prefixParts('Proj'), ['', 'Proj']);
  assert.deepEqual(prefixParts('neues Häus'), ['neues', 'Häus']);
  assert.equal(prefixParts('-proj'), null);
  assert.equal(prefixParts('"neues haus"'), null);
  assert.equal(prefixParts('foo:*'), null);
});

test('likeEscape', () => assert.equal(likeEscape('50%_a\\'), '50\\%\\_a\\\\'));
