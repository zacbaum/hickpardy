import test from 'node:test';
import assert from 'node:assert/strict';
import { isPack, normalizePack, buildGame } from '../js/pack.js';
import { newState } from '../js/engine.js';

const cat = (name) => ({ name, clues: [1, 2, 3, 4, 5].map((i) => ({ clue: `${name} q${i}`, answer: `${name} a${i}` })) });
const pack = {
  title: 'Xmas',
  categories: ['A', 'B', 'C', 'D'].map(cat),
  games: [{ name: 'Game 1', rounds: [['A', 'B'], ['C', 'D']] }],
  finals: [{ category: 'F', clue: 'fq', answer: 'fa' }],
};

test('packs are told apart from plain game files', () => {
  assert.ok(isPack(pack));
  assert.ok(!isPack({ rounds: [] }));
});

test('values come from the round a category is played in', () => {
  const p = normalizePack(pack);
  const g = buildGame(p, [['D', 'A'], ['B', 'C']], 'Game 1');
  assert.equal(g.title, 'Xmas · Game 1');
  assert.deepEqual(g.rounds[0].categories[0].clues.map((q) => q.value), [200, 400, 600, 800, 1000]);
  assert.deepEqual(g.rounds[1].categories[0].clues.map((q) => q.value), [400, 800, 1200, 1600, 2000]);
  assert.equal(g.rounds[1].categories[0].clues[4].answer, 'B a5');
  assert.equal(g.rounds[1].name, 'Double Round');
  assert.equal(g.rounds[1].dailyDoubles, 2);
  const s = newState(g);
  assert.equal(s.game.finals.length, 1);
});

test('pack problems are reported', () => {
  assert.throws(() => normalizePack({ ...pack, categories: [cat('A'), { name: 'A', clues: [] }] }), /Two categories[\s\S]*needs 5/);
  assert.throws(() => normalizePack({ ...pack, games: [{ name: 'G', rounds: [['Z']] }] }), /unknown category "Z"/);
});

test('labels show on the board; the real Hickpardy pack is valid and complete', async () => {
  const { readFileSync } = await import('node:fs');
  const real = JSON.parse(readFileSync(new URL('../games/hickpardy-2026.json', import.meta.url), 'utf8'));
  const p = normalizePack(real);
  assert.equal(p.games.length, 4);
  for (const g of p.games) {
    const built = buildGame(p, g.rounds, g.name);
    newState(built); // throws if anything is malformed
    assert.deepEqual(built.rounds.map((r) => r.categories.length), [6, 6]);
  }
  const g3 = buildGame(p, p.games[2].rounds);
  assert.ok(g3.rounds[0].categories.some((c) => c.name === 'Potpourri'), 'board shows the plain label');
  assert.deepEqual(p.games[0].players, ['Tiffany', 'Tony', 'Kathy', 'Ali']);
  assert.ok(p.finals.length >= 18);
  assert.ok(p.finals.every((f) => f.clue && f.answer), 'no blank finals');
});
