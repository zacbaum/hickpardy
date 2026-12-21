/**
 * Category packs: a bank of categories plus preset games, from which the
 * host builds each game on the setup screen. Pure functions (tested).
 *
 * {
 *   "title": "Hickpardy! Christmas 2026",
 *   "roundNames": ["First Round", "Double Round"],
 *   "values": [[200, 400, 600, 800, 1000], [400, 800, 1200, 1600, 2000]],
 *   "dailyDoubles": [1, 2],
 *   "categories": [{ "name": "ABBA", "clues": [{ "clue": "...", "answer": "..." }, ...] }],
 *   "games": [{ "name": "Game 1", "players": ["Ann", "Bob"], "rounds": [["ABBA", ...], [...]] }],
 *   "finals": [{ "category": "...", "clue": "...", "answer": "..." }]
 * }
 *
 * Clues are listed easiest first; their dollar values come from the round
 * they are played in, so any category can go in any round.
 * Category names must be unique; an optional "label" is what the board shows
 * (e.g. several "Potpourri" categories). A game's optional "players" are shown
 * on the setup screen and pre-added in real-buzzer mode.
 */

export const isPack = (raw) => !!raw && Array.isArray(raw.categories);

const DEFAULTS = {
  roundNames: ['First Round', 'Double Round'],
  values: [[200, 400, 600, 800, 1000], [400, 800, 1200, 1600, 2000]],
  dailyDoubles: [1, 2],
};

/** Fill in defaults and check the pack. Throws with every problem found. */
export function normalizePack(raw) {
  const p = { ...DEFAULTS, ...raw };
  const errors = [];
  const rows = Math.max(...p.values.map((v) => v.length));
  const names = new Set();
  p.categories.forEach((c, i) => {
    if (!c.name) errors.push(`Category ${i + 1} has no name.`);
    if (names.has(c.name)) errors.push(`Two categories are called "${c.name}".`);
    names.add(c.name);
    if (!Array.isArray(c.clues) || c.clues.length < rows) errors.push(`"${c.name}" needs ${rows} clues.`);
  });
  for (const g of p.games || []) {
    for (const r of g.rounds) for (const n of r) if (!names.has(n)) errors.push(`${g.name} uses unknown category "${n}".`);
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return { ...p, games: p.games || [] };
}

/** Turn a pack + chosen category names per round into a game file for the engine. */
export function buildGame(pack, rounds, gameName = '') {
  const byName = new Map(pack.categories.map((c) => [c.name, c]));
  return {
    title: gameName ? `${pack.title || 'Hickpardy!'} · ${gameName}` : pack.title,
    rounds: rounds.map((names, r) => ({
      name: pack.roundNames[r] || `Round ${r + 1}`,
      dailyDoubles: pack.dailyDoubles[r] ?? 1,
      categories: names.map((n) => {
        const c = byName.get(n);
        const values = pack.values[r] || pack.values[pack.values.length - 1];
        return { name: c.label || c.name, clues: values.map((value, i) => ({ value, clue: c.clues[i].clue, answer: c.clues[i].answer })) };
      }),
    })),
    ...(pack.finals?.length ? { finals: pack.finals } : {}),
    ...(pack.final ? { final: pack.final } : {}),
  };
}
