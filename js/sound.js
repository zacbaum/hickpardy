/**
 * Sound effects, synthesised with Web Audio (no audio files). All original
 * tones. Browsers only allow audio after a click, so the host's first click
 * (Create room / Resume) unlocks it.
 */

let ctx = null;
let master = null;
let think = null; // { stop() } for the Final Round countdown loop
export let enabled = true;

export function setEnabled(on) {
  enabled = on;
  if (!on) stopThink();
}

export function unlock() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain();
    master.gain.value = 0.5;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
}

function tone(freq, start, dur, { type = 'sine', vol = 0.3, to = null, attack = 0.01 } = {}) {
  const t = ctx.currentTime + start;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.05);
}

function noise(start, dur, { vol = 0.2, from = 400, to = 4000 } = {}) {
  const t = ctx.currentTime + start;
  const buf = ctx.createBuffer(1, ctx.sampleRate * dur, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const f = ctx.createBiquadFilter();
  f.type = 'bandpass';
  f.Q.value = 2;
  f.frequency.setValueAtTime(from, t);
  f.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + dur * 0.4);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t);
}

const SOUNDS = {
  // Board fills in: a quick scatter of soft blips.
  boardFill() {
    for (let i = 0; i < 18; i++) tone(500 + Math.random() * 900, i * 0.06, 0.08, { type: 'triangle', vol: 0.12 });
  },
  // Tile opens into the clue: an airy whoosh.
  clue() { noise(0, 0.45, { vol: 0.25, from: 300, to: 3000 }); },
  // Daily Double: swooping sweep, then a sparkly major arpeggio.
  dailyDouble() {
    tone(200, 0, 0.7, { type: 'sawtooth', vol: 0.12, to: 1600 });
    noise(0, 0.7, { vol: 0.15, from: 200, to: 6000 });
    [784, 988, 1175, 1568, 1976].forEach((f, i) => tone(f, 0.7 + i * 0.07, 0.5, { type: 'triangle', vol: 0.18 }));
  },
  // Someone buzzed in: bright two-note ding.
  buzz() {
    tone(1047, 0, 0.18, { type: 'square', vol: 0.12 });
    tone(1568, 0.09, 0.35, { type: 'square', vol: 0.12 });
  },
  correct() { [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.08, 0.4, { type: 'triangle', vol: 0.22 })); },
  wrong() { tone(140, 0, 0.5, { type: 'sawtooth', vol: 0.2, to: 90 }); },
  // Time's up: three low descending beeps.
  timeUp() { [392, 349, 311].forEach((f, i) => tone(f, i * 0.22, 0.2, { type: 'square', vol: 0.15 })); },
  finalCategory() {
    [262, 330, 392, 523].forEach((f) => tone(f, 0, 1.6, { type: 'sine', vol: 0.12, attack: 0.3 }));
  },
  finalLock() { tone(196, 0, 1.2, { type: 'sine', vol: 0.3 }); tone(98, 0, 1.4, { type: 'sine', vol: 0.3 }); },
  // Winner: rising fanfare.
  win() {
    const notes = [523, 659, 784, 1047, 784, 1047, 1319];
    notes.forEach((f, i) => tone(f, i * 0.13, i === notes.length - 1 ? 1.2 : 0.2, { type: 'square', vol: 0.12 }));
    notes.forEach((f, i) => tone(f / 2, i * 0.13, 0.25, { type: 'triangle', vol: 0.12 }));
  },
};

export function play(name, extra = {}) {
  if (!enabled || !ctx) return;
  if (name === 'finalClue') return startThink(extra.ms || 30000);
  if (name !== 'finalClue') stopThink();
  SOUNDS[name]?.();
}

/** Final Round countdown: a ticking clock over a slow chord pad. Original. */
function startThink(ms) {
  stopThink();
  if (!ctx) return;
  let stopped = false;
  const chords = [[220, 277, 330], [196, 247, 294], [175, 220, 262], [196, 247, 311]];
  const start = performance.now();
  let beat = 0;
  const step = () => {
    if (stopped) return;
    const elapsed = performance.now() - start;
    if (elapsed >= ms) { tone(110, 0, 1.5, { type: 'sine', vol: 0.35 }); tone(55, 0, 1.8, { type: 'sine', vol: 0.3 }); return; }
    tone(beat % 2 ? 1800 : 1400, 0, 0.03, { type: 'square', vol: 0.06 });
    if (beat % 8 === 0) chords[(beat / 8) % chords.length].forEach((f) => tone(f, 0, 3.8, { vol: 0.05, attack: 0.5 }));
    // Speed up in the last 5 seconds.
    beat += 1;
    timer = setTimeout(step, ms - elapsed < 5000 ? 250 : 500);
  };
  let timer = setTimeout(step, 0);
  think = { stop() { stopped = true; clearTimeout(timer); } };
}

export function stopThink() {
  think?.stop();
  think = null;
}
