import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newState, reduce, publicView, qmView, normalizeGame } from '../js/engine.js';

const HOST = { role: 'host' };
const P = (id) => ({ role: 'player', id });

const game = (extra = {}) => ({
  title: 'T',
  rounds: [{ name: 'R1', categories: [
    { name: 'A', clues: [{ value: 100, clue: 'a1', answer: 'A1' }, { value: 200, clue: 'a2', answer: 'A2', dailyDouble: true }] },
  ] }],
  final: { category: 'F', clue: 'fc', answer: 'FA' },
  ...extra,
});

function setup(g = game()) {
  let s = newState(g);
  s = reduce(s, { type: 'join', name: 'Ann' }, P('a'));
  s = reduce(s, { type: 'join', name: 'Bob' }, P('b'));
  s = reduce(s, { type: 'start' }, HOST);
  return reduce(s, { type: 'setChooser', id: 'a' }, HOST);
}

test('sample game file is valid', () => {
  normalizeGame(JSON.parse(readFileSync(new URL('../games/sample.json', import.meta.url))));
});

test('bad game files report every problem', () => {
  assert.throws(() => normalizeGame({ rounds: [{ categories: [{ clues: [{ value: -1 }] }] }] }), /name[\s\S]*value[\s\S]*clue/);
});

test('first buzz wins; later buzzes are ignored', () => {
  let s = reduce(setup(), { type: 'pick', c: 0, i: 0 }, HOST);
  assert.equal(s.phase, 'clue');
  s = reduce(s, { type: 'buzz' }, P('b'));
  s = reduce(s, { type: 'buzz' }, P('a'));
  assert.equal(s.current.buzzed, 'b');
});

test('players cannot use quizmaster controls', () => {
  const s = setup();
  assert.equal(reduce(s, { type: 'pick', c: 0, i: 0 }, P('a')), s);
  assert.equal(reduce(s, { type: 'setScore', id: 'a', score: 9999 }, P('a')), s);
});

test('wrong answer deducts, locks out, and reopens buzzers; correct awards and passes control', () => {
  let s = reduce(setup(), { type: 'pick', c: 0, i: 0 }, HOST);
  s = reduce(s, { type: 'buzz' }, P('a'));
  s = reduce(s, { type: 'judge', correct: false }, HOST);
  assert.equal(s.players[0].score, -100);
  assert.equal(s.current.buzzed, null);
  assert.equal(reduce(s, { type: 'buzz' }, P('a')), s, 'locked out player cannot rebuzz');
  s = reduce(s, { type: 'buzz' }, P('b'));
  s = reduce(s, { type: 'judge', correct: true }, HOST);
  assert.equal(s.players[1].score, 100);
  assert.equal(s.chooser, 'b');
  assert.equal(s.phase, 'answer');
});

test('everyone wrong ends the clue', () => {
  let s = reduce(setup(), { type: 'pick', c: 0, i: 0 }, HOST);
  for (const id of ['a', 'b']) {
    s = reduce(s, { type: 'buzz' }, P(id));
    s = reduce(s, { type: 'judge', correct: false }, HOST);
  }
  assert.equal(s.phase, 'answer');
});

test('daily double: only the chooser wagers, bounded by max(score, top value)', () => {
  let s = reduce(setup(), { type: 'pick', c: 0, i: 1 }, HOST);
  assert.equal(s.phase, 'wager');
  assert.equal(publicView(s).current.clue, null, 'clue hidden while wagering');
  assert.equal(reduce(s, { type: 'wager', amount: 100 }, P('b')), s, 'non-chooser cannot wager');
  assert.equal(reduce(s, { type: 'wager', amount: 201 }, P('a')), s, 'over max rejected');
  s = reduce(s, { type: 'wager', amount: 200 }, P('a'));
  assert.equal(s.phase, 'clue');
  assert.equal(reduce(s, { type: 'buzz' }, P('b')), s, 'no buzzing on a daily double');
  s = reduce(s, { type: 'judge', correct: true }, HOST);
  assert.equal(s.players[0].score, 200);
});

test('random daily doubles are placed when requested and never on row 1', () => {
  const g = { rounds: [{ dailyDoubles: 2, categories: [0, 1, 2].map((c) => ({ name: `C${c}`, clues: [100, 200, 300].map((v) => ({ value: v, clue: 'q', answer: 'a' })) })) }] };
  const s = newState(g);
  const flags = s.game.rounds[0].categories.flatMap((c) => c.clues.map((q, i) => (q.dailyDouble ? i : -1))).filter((i) => i >= 0);
  assert.equal(flags.length, 2);
  assert.ok(flags.every((i) => i > 0));
});

test('public view never leaks answers; qm view does', () => {
  const s = reduce(setup(), { type: 'pick', c: 0, i: 0 }, HOST);
  assert.equal(publicView(s).current.answer, null);
  assert.equal(qmView(s).current.answer, 'A1');
  assert.ok(!JSON.stringify(publicView(s)).includes('dailyDouble":true'));
});

test('full final flow: eligibility, secret wagers, reveal order, scoring', () => {
  let s = setup();
  s = reduce(s, { type: 'setScore', id: 'a', score: 500 }, HOST);
  s = reduce(s, { type: 'setScore', id: 'b', score: 300 }, HOST);
  s = reduce(s, { type: 'join', name: 'Cat' }, P('c')); // score 0: not eligible
  s = reduce(s, { type: 'nextRound' }, HOST);
  assert.equal(s.phase, 'finalWager');
  assert.deepEqual(s.final.eligible, ['a', 'b']);
  assert.equal(reduce(s, { type: 'finalWager', amount: 10 }, P('c')), s);
  assert.equal(reduce(s, { type: 'finalWager', amount: 501 }, P('a')), s);
  s = reduce(s, { type: 'finalWager', amount: 500 }, P('a'));
  assert.equal(publicView(s).final.wagers, undefined);
  assert.equal(publicView(s).final.clue, null);
  s = reduce(s, { type: 'finalShowClue' }, HOST); // b never wagered -> 0
  assert.equal(s.final.wagers.b, 0);
  s = reduce(s, { type: 'finalAnswer', text: 'Norway' }, P('a'));
  s = reduce(s, { type: 'finalAnswer', text: 'Sweden' }, P('b'));
  s = reduce(s, { type: 'finalLock' }, HOST);
  assert.deepEqual(s.final.order, ['b', 'a'], 'lowest score revealed first');
  assert.equal(reduce(s, { type: 'continue' }, HOST), s, 'must judge before continuing');
  s = reduce(s, { type: 'finalJudge', correct: false }, HOST);
  s = reduce(s, { type: 'continue' }, HOST);
  assert.equal(publicView(s).final.revealed[1].wager, null, 'wager hidden until judged');
  s = reduce(s, { type: 'finalJudge', correct: false }, HOST);
  s = reduce(s, { type: 'continue' }, HOST);
  assert.equal(s.phase, 'over');
  assert.equal(s.players.find((p) => p.id === 'a').score, 0);
  assert.equal(s.players.find((p) => p.id === 'b').score, 300);
});

test('rounds advance, lowest scorer picks first', () => {
  const g = game();
  g.rounds.push(structuredClone(g.rounds[0]));
  let s = setup(g);
  s = reduce(s, { type: 'setScore', id: 'a', score: 100 }, HOST);
  s = reduce(s, { type: 'nextRound' }, HOST);
  assert.equal(s.round, 1);
  assert.equal(s.chooser, 'b');
});

/* ---------------- timers + events ---------------- */

const T0 = 1_000_000;
const act = (type, extra = {}) => ({ type, now: T0, ...extra });

test('nobody buzzes: buzz timer reveals the answer with no score change', () => {
  let s = reduce(setup(), act('pick', { c: 0, i: 0 }), HOST);
  assert.equal(s.timer.kind, 'buzz');
  assert.equal(s.timer.ms, 1000 + 5000, 'one-word clue read time + buzz window');
  assert.equal(reduce(s, { type: 'timeout', kind: 'buzz', now: T0 + 1000 }, HOST), s, 'too early');
  assert.equal(reduce(s, { type: 'timeout', kind: 'buzz', now: T0 + 9000 }, { role: 'qm' }), s, 'host only');
  s = reduce(s, { type: 'timeout', kind: 'buzz', now: T0 + 6000 }, HOST);
  assert.equal(s.phase, 'answer');
  assert.equal(s.event.name, 'timeUp');
  assert.ok(s.players.every((p) => p.score === 0));
  assert.equal(s.timer, null);
});

test('answer timer runs out: quizmaster still has to rule', () => {
  let s = reduce(setup(), act('pick', { c: 0, i: 0 }), HOST);
  s = reduce(s, act('buzz'), P('a'));
  assert.equal(s.timer.kind, 'answer');
  assert.equal(s.event.name, 'buzz');
  s = reduce(s, { type: 'timeout', kind: 'answer', now: T0 + 7000 }, HOST);
  assert.equal(s.phase, 'clue');
  assert.equal(s.current.timeUp, true);
  assert.equal(s.timer, null);
  s = reduce(s, act('judge', { correct: false }), HOST);
  assert.equal(s.players[0].score, -100);
  assert.equal(s.timer.kind, 'buzz', 'buzzers reopen for the others with a fresh window');
  assert.equal(s.current.timeUp, false);
});

test('final timer locks answers automatically', () => {
  let s = setup();
  s = reduce(s, { type: 'setScore', id: 'a', score: 500 }, HOST);
  s = reduce(s, { type: 'nextRound' }, HOST);
  assert.equal(s.event.name, 'finalCategory');
  s = reduce(s, act('finalShowClue'), HOST);
  assert.equal(s.timer.kind, 'final');
  s = reduce(s, act('finalAnswer', { text: 'draft' }), P('a'));
  s = reduce(s, { type: 'timeout', kind: 'final', now: T0 + s.timer.ms }, HOST);
  assert.equal(s.phase, 'finalReveal');
  assert.equal(s.final.answers.a, 'draft');
});

test('timers can be switched off', () => {
  let s = newState(game(), Math.random, { timers: false });
  s = reduce(s, { type: 'join', name: 'Ann' }, P('a'));
  s = reduce(s, { type: 'start' }, HOST);
  s = reduce(s, act('pick', { c: 0, i: 0 }), HOST);
  assert.equal(s.timer, null);
});

test('daily double events and timer', () => {
  let s = reduce(setup(), act('pick', { c: 0, i: 1 }), HOST);
  assert.equal(s.event.name, 'dailyDouble');
  assert.equal(s.timer, null, 'no clock while wagering');
  s = reduce(s, act('wager', { amount: 100 }), P('a'));
  assert.equal(s.timer.kind, 'answer');
});

test('settings are validated and views carry remaining time, not timestamps', () => {
  let s = reduce(setup(), { type: 'settings', settings: { christmas: true, answerSeconds: 999 } }, { role: 'qm' });
  assert.equal(s.settings.christmas, true);
  assert.equal(s.settings.answerSeconds, 7);
  assert.equal(reduce(s, { type: 'settings', settings: { christmas: false } }, P('a')), s);
  s = reduce(s, act('pick', { c: 0, i: 0 }), HOST);
  assert.equal(publicView(s, T0 + 2000).timer.remaining, s.timer.ms - 2000);
});
