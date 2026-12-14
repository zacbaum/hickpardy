/**
 * Buzzer Board — game engine. Pure functions, no DOM, no network.
 *
 * The host laptop owns the one true state and runs every action through
 * reduce(). Phones only ever receive a *view* of it: publicView() strips
 * answers and secret Final wagers; qmView() is the quizmaster's full view.
 *
 * Phases:
 *   lobby -> board -> (wager ->) clue -> answer -> board ... -> nextRound
 *   -> finalWager -> finalClue -> finalReveal -> over
 */

/* ------------------------------------------------------------------ */
/* Game file validation                                                */
/* ------------------------------------------------------------------ */

/**
 * Validate and normalise a game file (see games/README.md for the format).
 * Throws an Error listing every problem found.
 */
export function normalizeGame(raw) {
  const errors = [];
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  if (!raw || typeof raw !== 'object') throw new Error('Game file must be a JSON object.');
  if (!Array.isArray(raw.rounds) || raw.rounds.length === 0) errors.push('"rounds" must be a non-empty array.');

  const rounds = (raw.rounds || []).map((r, ri) => {
    const where = `Round ${ri + 1}`;
    if (!Array.isArray(r.categories) || r.categories.length === 0) errors.push(`${where}: "categories" must be a non-empty array.`);
    const categories = (r.categories || []).map((c, ci) => {
      const cw = `${where}, category ${ci + 1}`;
      if (!str(c.name)) errors.push(`${cw}: missing "name".`);
      if (!Array.isArray(c.clues) || c.clues.length === 0) errors.push(`${cw}: "clues" must be a non-empty array.`);
      const clues = (c.clues || []).map((q, qi) => {
        const qw = `${cw}, clue ${qi + 1}`;
        if (!Number.isInteger(q.value) || q.value <= 0) errors.push(`${qw}: "value" must be a positive whole number.`);
        if (!str(q.clue)) errors.push(`${qw}: missing "clue".`);
        if (!str(q.answer)) errors.push(`${qw}: missing "answer".`);
        return { value: q.value, clue: str(q.clue), answer: str(q.answer), dailyDouble: q.dailyDouble === true };
      });
      return { name: str(c.name), clues };
    });
    const dailyDoubles = r.dailyDoubles === undefined ? 0 : r.dailyDoubles;
    if (!Number.isInteger(dailyDoubles) || dailyDoubles < 0) errors.push(`${where}: "dailyDoubles" must be a whole number.`);
    return { name: str(r.name) || `Round ${ri + 1}`, categories, dailyDoubles };
  });

  let final = null;
  if (raw.final !== undefined && raw.final !== null) {
    final = { name: str(raw.final.name) || 'Final Round', category: str(raw.final.category), clue: str(raw.final.clue), answer: str(raw.final.answer) };
    if (!final.category || !final.clue || !final.answer) errors.push('"final" needs "category", "clue" and "answer".');
  }

  if (errors.length) throw new Error(errors.join('\n'));
  return { title: str(raw.title) || 'Quiz Night', rounds, final };
}

/**
 * Place random Daily Double tiles in rounds that ask for them via
 * "dailyDoubles": N and don't already flag any clue by hand. Never on the
 * first (cheapest) row, matching the usual feel of the format.
 */
function placeDailyDoubles(game, rng) {
  for (const r of game.rounds) {
    const flagged = r.categories.some((c) => c.clues.some((q) => q.dailyDouble));
    if (flagged || r.dailyDoubles === 0) continue;
    const spots = [];
    r.categories.forEach((c, ci) => c.clues.forEach((_, qi) => { if (qi > 0 || c.clues.length === 1) spots.push([ci, qi]); }));
    for (let n = 0; n < r.dailyDoubles && spots.length; n++) {
      const [ci, qi] = spots.splice(Math.floor(rng() * spots.length), 1)[0];
      r.categories[ci].clues[qi].dailyDouble = true;
    }
  }
}

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

export function newState(rawGame, rng = Math.random) {
  const game = normalizeGame(rawGame);
  placeDailyDoubles(game, rng);
  return {
    v: 1,
    game,
    phase: 'lobby',
    round: 0,
    used: [], // "round.cat.clue" keys
    players: [], // { id, name, score }
    chooser: null,
    current: null, // { c, i, value, dailyDouble, buzzed, wrong[], wager, player }
    final: null, // { eligible[], wagers{}, answers{}, order[], idx, judged{} }
  };
}

const key = (s, c, i) => `${s.round}.${c}.${i}`;
const player = (s, id) => s.players.find((p) => p.id === id);
const roundOf = (s) => s.game.rounds[s.round];

export function roundComplete(s) {
  return roundOf(s).categories.every((c, ci) => c.clues.every((_, i) => s.used.includes(key(s, ci, i))));
}

/** Largest wager allowed on a Daily Double: your score, or the round's top value if that's more. */
export function maxDailyDoubleWager(s, id) {
  const top = Math.max(...roundOf(s).categories.flatMap((c) => c.clues.map((q) => q.value)));
  return Math.max(player(s, id)?.score ?? 0, top);
}

function lowestScorer(s) {
  if (!s.players.length) return null;
  return s.players.reduce((lo, p) => (p.score < lo.score ? p : lo)).id;
}

function startFinal(s) {
  const positive = s.players.filter((p) => p.score > 0).map((p) => p.id);
  // If nobody is above zero, let everyone play for fun (max wager 0).
  const eligible = positive.length ? positive : s.players.map((p) => p.id);
  s.phase = 'finalWager';
  s.current = null;
  s.final = { eligible, wagers: {}, answers: {}, order: [], idx: 0, judged: {} };
}

function cleanText(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/* ------------------------------------------------------------------ */
/* Reducer                                                             */
/* ------------------------------------------------------------------ */

const CONTROL = new Set([
  'start', 'pick', 'judge', 'reveal', 'clearBuzz', 'continue', 'nextRound',
  'finalShowClue', 'finalLock', 'finalJudge', 'setScore', 'setChooser', 'removePlayer',
]);

/**
 * Apply one action. `actor` is { role: 'host' | 'qm' | 'player', id? }.
 * Returns a NEW state, or the same object if the action was rejected
 * (so callers can cheaply skip re-broadcasting).
 */
export function reduce(state, action, actor) {
  if (!action || typeof action.type !== 'string' || !actor) return state;
  const isControl = actor.role === 'host' || actor.role === 'qm';
  if (CONTROL.has(action.type) && !isControl) return state;

  const s = structuredClone(state);
  const cur = s.current;
  const me = actor.role === 'player' ? player(s, actor.id) : null;

  switch (action.type) {
    case 'join': {
      if (actor.role !== 'player') return state;
      const name = cleanText(action.name, 24);
      if (!name || !actor.id) return state;
      const existing = player(s, actor.id);
      if (existing) existing.name = name;
      else s.players.push({ id: actor.id, name, score: 0 });
      return s;
    }

    case 'removePlayer': {
      const before = s.players.length;
      s.players = s.players.filter((p) => p.id !== action.id);
      if (s.players.length === before) return state;
      if (s.chooser === action.id) s.chooser = s.players[0]?.id ?? null;
      return s;
    }

    case 'start': {
      if (s.phase !== 'lobby' || !s.players.length) return state;
      s.phase = 'board';
      s.chooser = s.players[Math.floor(Math.random() * s.players.length)].id;
      return s;
    }

    case 'pick': {
      if (s.phase !== 'board') return state;
      const q = roundOf(s).categories[action.c]?.clues[action.i];
      if (!q || s.used.includes(key(s, action.c, action.i))) return state;
      s.used.push(key(s, action.c, action.i));
      const dd = q.dailyDouble && s.chooser != null && player(s, s.chooser);
      s.current = { c: action.c, i: action.i, value: q.value, dailyDouble: !!dd, buzzed: null, wrong: [], wager: null, player: dd ? s.chooser : null };
      s.phase = dd ? 'wager' : 'clue';
      return s;
    }

    case 'wager': {
      // The Daily Double player sets their wager (the quizmaster may enter it for them).
      if (s.phase !== 'wager') return state;
      if (!isControl && actor.id !== cur.player) return state;
      const amt = action.amount;
      if (!Number.isInteger(amt) || amt < 0 || amt > maxDailyDoubleWager(s, cur.player)) return state;
      cur.wager = amt;
      s.phase = 'clue';
      return s;
    }

    case 'buzz': {
      if (s.phase !== 'clue' || !me || cur.dailyDouble || cur.buzzed) return state;
      if (cur.wrong.includes(me.id)) return state;
      cur.buzzed = me.id;
      return s;
    }

    case 'clearBuzz': {
      if (s.phase !== 'clue' || !cur.buzzed) return state;
      cur.buzzed = null;
      return s;
    }

    case 'judge': {
      if (s.phase !== 'clue') return state;
      const who = cur.dailyDouble ? cur.player : cur.buzzed;
      const p = who && player(s, who);
      if (!p) return state;
      const delta = cur.dailyDouble ? cur.wager : cur.value;
      if (action.correct) {
        p.score += delta;
        s.chooser = p.id;
        s.phase = 'answer';
      } else {
        p.score -= delta;
        if (cur.dailyDouble) {
          s.phase = 'answer';
        } else {
          cur.wrong.push(p.id);
          cur.buzzed = null;
          if (s.players.every((x) => cur.wrong.includes(x.id))) s.phase = 'answer';
        }
      }
      return s;
    }

    case 'reveal': {
      // Nobody got it (or time's up): show the answer, no score change.
      if (s.phase !== 'clue') return state;
      cur.buzzed = null;
      s.phase = 'answer';
      return s;
    }

    case 'continue': {
      if (s.phase === 'answer') {
        s.phase = 'board';
        s.current = null;
        return s;
      }
      if (s.phase === 'finalReveal') {
        const f = s.final;
        if (f.judged[f.order[f.idx]] === undefined) return state; // judge first
        f.idx += 1;
        if (f.idx >= f.order.length) s.phase = 'over';
        return s;
      }
      return state;
    }

    case 'nextRound': {
      if (s.phase !== 'board' && s.phase !== 'answer') return state;
      s.current = null;
      if (s.round + 1 < s.game.rounds.length) {
        s.round += 1;
        s.phase = 'board';
        s.chooser = lowestScorer(s);
      } else if (s.game.final && s.players.length) {
        startFinal(s);
      } else {
        s.phase = 'over';
      }
      return s;
    }

    case 'finalWager': {
      if (s.phase !== 'finalWager' || !me || !s.final.eligible.includes(me.id)) return state;
      const amt = action.amount;
      if (!Number.isInteger(amt) || amt < 0 || amt > Math.max(0, me.score)) return state;
      s.final.wagers[me.id] = amt;
      return s;
    }

    case 'finalShowClue': {
      if (s.phase !== 'finalWager') return state;
      for (const id of s.final.eligible) if (s.final.wagers[id] === undefined) s.final.wagers[id] = 0;
      s.phase = 'finalClue';
      return s;
    }

    case 'finalAnswer': {
      if (s.phase !== 'finalClue' || !me || !s.final.eligible.includes(me.id)) return state;
      s.final.answers[me.id] = cleanText(action.text, 200);
      return s;
    }

    case 'finalLock': {
      if (s.phase !== 'finalClue') return state;
      // Reveal from lowest score to highest, like the show builds suspense.
      s.final.order = s.final.eligible
        .filter((id) => player(s, id))
        .sort((a, b) => player(s, a).score - player(s, b).score);
      s.final.idx = 0;
      s.phase = s.final.order.length ? 'finalReveal' : 'over';
      return s;
    }

    case 'finalJudge': {
      if (s.phase !== 'finalReveal') return state;
      const f = s.final;
      const id = f.order[f.idx];
      if (f.judged[id] !== undefined) return state;
      const p = player(s, id);
      if (p) p.score += action.correct ? f.wagers[id] : -f.wagers[id];
      f.judged[id] = !!action.correct;
      return s;
    }

    case 'setScore': {
      const p = player(s, action.id);
      if (!p || !Number.isInteger(action.score)) return state;
      p.score = action.score;
      return s;
    }

    case 'setChooser': {
      if (!player(s, action.id)) return state;
      s.chooser = action.id;
      return s;
    }

    default:
      return state;
  }
}

/* ------------------------------------------------------------------ */
/* Views                                                               */
/* ------------------------------------------------------------------ */

function baseView(s, full) {
  const r = roundOf(s);
  const v = {
    title: s.game.title,
    phase: s.phase,
    round: s.round,
    roundName: r.name,
    roundCount: s.game.rounds.length,
    hasFinal: !!s.game.final,
    finalName: s.game.final?.name ?? 'Final Round',
    roundComplete: roundComplete(s),
    players: s.players.map((p) => ({ ...p })),
    chooser: s.chooser,
    board: r.categories.map((c, ci) => ({
      name: c.name,
      clues: c.clues.map((q, i) => ({
        value: q.value,
        used: s.used.includes(key(s, ci, i)),
        ...(full ? { dailyDouble: q.dailyDouble } : {}),
      })),
    })),
    current: null,
    final: null,
  };

  if (s.current) {
    const cur = s.current;
    const q = r.categories[cur.c].clues[cur.i];
    v.current = {
      c: cur.c, i: cur.i, value: cur.value, category: r.categories[cur.c].name,
      dailyDouble: cur.dailyDouble, player: cur.player, wager: cur.wager,
      buzzed: cur.buzzed, wrong: [...cur.wrong],
      clue: s.phase === 'wager' && !full ? null : q.clue,
      answer: s.phase === 'answer' || full ? q.answer : null,
    };
    if (cur.dailyDouble) v.current.maxWager = maxDailyDoubleWager(s, cur.player);
  }

  if (s.final && s.game.final) {
    const f = s.final;
    const F = s.game.final;
    const showClue = s.phase !== 'finalWager';
    v.final = {
      category: F.category,
      clue: showClue || full ? F.clue : null,
      answer: s.phase === 'over' || full ? F.answer : null,
      eligible: [...f.eligible],
      wagered: f.eligible.filter((id) => f.wagers[id] !== undefined),
      answered: f.eligible.filter((id) => f.answers[id]),
      order: [...f.order],
      idx: f.idx,
      // Revealed entries: answers up to the current reveal, wagers once judged.
      revealed: f.order.slice(0, f.idx + 1).map((id) => ({
        id,
        answer: f.answers[id] || '',
        judged: f.judged[id] !== undefined,
        correct: f.judged[id] ?? null,
        wager: f.judged[id] !== undefined ? f.wagers[id] : null,
      })),
    };
    if (s.phase !== 'finalReveal' && s.phase !== 'over') v.final.revealed = [];
    if (full) {
      v.final.wagers = { ...f.wagers };
      v.final.answers = { ...f.answers };
    }
  }
  return v;
}

/** What the TV and the players' phones see — no answers, no secret wagers. */
export const publicView = (s) => baseView(s, false);
/** What the quizmaster's phone sees — everything. */
export const qmView = (s) => baseView(s, true);
