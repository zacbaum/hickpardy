/**
 * Host (TV) screen. Owns the game state, runs every action through the
 * engine, saves to localStorage after each change, and pushes views to
 * every connected phone. Also runs the clocks (timers fire `timeout`
 * actions), plays the sounds, and draws the effects. The laptop can drive
 * the game directly (click tiles, small control bar, keyboard) as a
 * fallback for the quizmaster's phone.
 */
import { newState, reduce, publicView, qmView, cleanSettings } from './engine.js';
import { hostRoom, randomCode } from './net.js';
import { esc, money, renderFinalReveal, standingsHtml, updateTimerBar } from './ui.js';
import * as sound from './sound.js';
import { setSnow, confetti, SANTA_HAT, lightsHtml } from './fx.js';

const SAVE_KEY = 'bb-host';
const SETTINGS_KEY = 'bb-settings';
const app = document.getElementById('app');
const statusEl = document.getElementById('status');
const timerEl = document.getElementById('timer');

let state = null;
let code = null;
let clock = null;
let lastEventSeq = 0;
const conns = new Map(); // conn -> { role: 'player'|'qm', id, name }

/* ---------------- state + networking ---------------- */

function dispatch(action, actor = { role: 'host' }) {
  const next = reduce(state, { ...action, now: Date.now() }, actor);
  if (next === state) return;
  state = next;
  localStorage.setItem(SAVE_KEY, JSON.stringify({ code, state }));
  broadcast();
  const anim = onEvent();
  render(anim);
}

/** Start/stop the clock so the engine hears about timeouts. */
function scheduleClock() {
  clearTimeout(clock);
  const t = state?.timer;
  if (!t) return;
  clock = setTimeout(() => dispatch({ type: 'timeout', kind: t.kind }), Math.max(0, t.endsAt - Date.now()));
}

/** React to the engine's latest event: sound, confetti. Returns the event name if new. */
function onEvent() {
  scheduleClock();
  sound.setEnabled(state.settings.sound);
  setSnow(state.settings.christmas);
  document.body.classList.toggle('xmas', state.settings.christmas);
  const e = state.event;
  if (!e || e.seq === lastEventSeq) return null;
  lastEventSeq = e.seq;
  sound.play(e.name, { ms: state.timer?.ms });
  if (e.name === 'win') confetti();
  return e.name;
}

function sendView(conn, pub, qm) {
  const meta = conns.get(conn);
  if (!meta || !conn.open) return;
  conn.send({ t: 'view', view: meta.role === 'qm' ? qm : pub, you: meta.id, role: meta.role });
}

function broadcast() {
  const now = Date.now();
  const pub = publicView(state, now);
  const qm = qmView(state, now);
  for (const conn of conns.keys()) sendView(conn, pub, qm);
}

const connectedIds = () => new Set([...conns.values()].filter((m) => m.role === 'player').map((m) => m.id));
const qmNames = () => [...conns.values()].filter((m) => m.role === 'qm').map((m) => m.name);

function onConnection(conn) {
  conn.on('data', (raw) => {
    const msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'hello') {
      const name = String(msg.name || '').trim().slice(0, 24);
      if (!name) return;
      if (msg.role === 'qm') {
        conns.set(conn, { role: 'qm', id: null, name });
      } else {
        // Rejoin by name if a phone lost its id (closed tab): reuse that
        // player's seat and score, as long as nobody else holds it.
        let id = String(msg.id || '').slice(0, 40);
        const sameName = state.players.find((p) => p.name.toLowerCase() === name.toLowerCase());
        if (sameName && !connectedIds().has(sameName.id)) id = sameName.id;
        conns.set(conn, { role: 'player', id, name });
        dispatch({ type: 'join', name }, { role: 'player', id });
      }
      sendView(conn, publicView(state), qmView(state));
      render();
    } else if (msg.t === 'act' && conns.has(conn) && msg.action && msg.action.type !== 'timeout') {
      const meta = conns.get(conn);
      dispatch(msg.action, { role: meta.role, id: meta.id });
    }
  });
  conn.on('close', () => { conns.delete(conn); render(); });
}

async function openRoom(newCode, initialState) {
  sound.unlock(); // we're inside a click, so audio is allowed from here on
  code = newCode;
  state = initialState;
  lastEventSeq = state.event.seq;
  localStorage.setItem(SAVE_KEY, JSON.stringify({ code, state }));
  onEvent();
  app.innerHTML = `<div class="center"><h1>Opening room ${code}…</h1></div>`;
  try {
    await hostRoom(code, { onConnection, onStatus: (t) => { statusEl.textContent = t; } });
    statusEl.textContent = '';
    render();
  } catch (e) {
    app.innerHTML = `<div class="center"><h1>Couldn't open the room</h1><p>${esc(e.message)}</p><p><a href="host.html">Back</a></p></div>`;
  }
}

/* ---------------- setup screen ---------------- */

async function renderSetup() {
  let saved = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
  if (saved && saved.state?.v !== 2) saved = null; // from an older version of the app
  const st = cleanSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'));
  let list = [];
  try { list = await (await fetch('games/index.json', { cache: 'no-store' })).json(); } catch { /* offline */ }
  app.innerHTML = `
    <div class="setup">
      <h1>Buzzer Board</h1>
      ${saved && saved.state.phase !== 'over' ? `
        <section class="card">
          <h2>Resume</h2>
          <p>Room <b>${esc(saved.code)}</b> — ${esc(saved.state.game.title)} (${esc(saved.state.phase)}, ${saved.state.players.length} players)</p>
          <button id="resume" class="big">Resume game</button>
        </section>` : ''}
      <section class="card">
        <h2>New game</h2>
        <label>Game from the repo
          <select id="gameSel">${list.map((g) => `<option value="${esc(g.file)}">${esc(g.title)}</option>`).join('')}</select>
        </label>
        <div class="settings">
          <label class="check"><input type="checkbox" id="s-christmas" ${st.christmas ? 'checked' : ''}> 🎄 Christmas theme (snow, Santa hats, lights)</label>
          <label class="check"><input type="checkbox" id="s-sound" ${st.sound ? 'checked' : ''}> 🔊 Sound effects</label>
          <label class="check"><input type="checkbox" id="s-timers" ${st.timers ? 'checked' : ''}> ⏱ Timers</label>
          <div class="nums">
            <label>Seconds to answer after buzzing<input type="number" id="s-answerSeconds" min="2" max="60" value="${st.answerSeconds}"></label>
            <label>Seconds to buzz after the clue is read<input type="number" id="s-buzzSeconds" min="2" max="60" value="${st.buzzSeconds}"></label>
            <label>Seconds for the final answer<input type="number" id="s-finalSeconds" min="10" max="120" value="${st.finalSeconds}"></label>
          </div>
        </div>
        <button id="startRepo" class="big" ${list.length ? '' : 'disabled'}>Create room</button>
        <p class="or">— or load a game file from this computer (not uploaded anywhere) —</p>
        <input type="file" id="file" accept=".json,application/json">
        <pre id="err" class="err"></pre>
      </section>
    </div>`;
  const err = document.getElementById('err');
  const readSettings = () => {
    const val = (k) => document.getElementById(`s-${k}`);
    const s = cleanSettings({
      christmas: val('christmas').checked, sound: val('sound').checked, timers: val('timers').checked,
      answerSeconds: Number(val('answerSeconds').value), buzzSeconds: Number(val('buzzSeconds').value),
      finalSeconds: Number(val('finalSeconds').value),
    });
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    return s;
  };
  const begin = (raw) => {
    try { openRoom(randomCode(), newState(raw, Math.random, readSettings())); } catch (e) { err.textContent = e.message; }
  };
  document.getElementById('s-christmas').addEventListener('change', (e) => setSnow(e.target.checked));
  setSnow(st.christmas);
  document.getElementById('resume')?.addEventListener('click', () => openRoom(saved.code, saved.state));
  document.getElementById('startRepo').addEventListener('click', async () => {
    sound.unlock();
    try {
      const res = await fetch(`games/${document.getElementById('gameSel').value}`, { cache: 'no-store' });
      begin(await res.json());
    } catch (e) { err.textContent = `Couldn't load game: ${e.message}`; }
  });
  document.getElementById('file').addEventListener('change', async (ev) => {
    sound.unlock();
    const f = ev.target.files[0];
    if (!f) return;
    try { begin(JSON.parse(await f.text())); } catch (e) { err.textContent = `Not valid JSON: ${e.message}`; }
  });
}

/* ---------------- game screens ---------------- */

const nameOf = (id) => state.players.find((p) => p.id === id)?.name ?? '?';

function scoreboard(v) {
  const online = connectedIds();
  const cur = v.current;
  const answering = v.phase === 'clue' && cur ? (cur.dailyDouble ? cur.player : cur.buzzed) : null;
  const top = Math.max(...v.players.map((p) => p.score));
  return `<div class="scores">${v.players.map((p) => `
    <button class="score ${p.id === v.chooser ? 'chooser' : ''} ${p.id === answering ? 'buzzed' : ''} ${online.has(p.id) ? '' : 'offline'}" data-score="${esc(p.id)}" title="Click to edit score">
      ${v.settings.christmas && p.score === top && top > 0 ? SANTA_HAT : ''}
      <span class="pname">${esc(p.name)}</span><span class="pval ${p.score < 0 ? 'neg' : ''}">${money(p.score)}</span>
    </button>`).join('')}</div>`;
}

function controls(buttons, v) {
  const s = v.settings;
  const toggles = `<span class="toggles">
    <button data-toggle="sound" title="Sound">${s.sound ? '🔊' : '🔇'}</button>
    <button data-toggle="timers" title="Timers" class="${s.timers ? '' : 'off'}">⏱</button>
    <button data-toggle="christmas" title="Christmas theme" class="${s.christmas ? '' : 'off'}">🎄</button>
  </span>`;
  return `<div class="controls">${buttons.map(([act, label]) => `<button data-act="${act}">${label}</button>`).join('')}${toggles}</div>`;
}

function render(anim = null) {
  if (!state) return;
  const v = publicView(state);
  updateTimerBar(timerEl, v.timer);
  const joinUrl = new URL(`./?room=${code}`, location.href).href;
  const header = `<header><span>${esc(v.title)}</span><span>${esc(v.phase === 'lobby' ? '' : v.phase.startsWith('final') || v.phase === 'over' ? v.finalName : v.roundName)}</span><span class="room">Room <b>${code}</b>${qmNames().length ? ` · QM: ${esc(qmNames().join(', '))}` : ' · no quizmaster phone'}</span></header>`;
  let body = '';
  let ctl = [];
  const cur = v.current;
  const xmas = v.settings.christmas;

  switch (v.phase) {
    case 'lobby':
      body = `<div class="lobby">
        <h1 class="game-title">${xmas ? SANTA_HAT : ''}${esc(v.title)}</h1>
        <div class="qr">${qrSvg(joinUrl)}<p>Scan to join</p></div>
        <div class="joined">${v.players.map((p) => `<span class="chip">${esc(p.name)} <button data-remove="${esc(p.id)}" title="Remove">×</button></span>`).join('') || '<em>Waiting for players…</em>'}</div>
      </div>`;
      ctl = v.players.length ? [['start', 'Start game']] : [];
      break;

    case 'board':
      body = `${xmas ? lightsHtml(30) : ''}<div class="board-wrap">${xmas ? SANTA_HAT : ''}<div class="board ${anim === 'boardFill' ? 'filling' : ''}" style="--cols:${v.board.length}">
        ${v.board.map((c) => `<div class="cat">${esc(c.name)}</div>`).join('')}
        ${boardRows(v)}
      </div></div>
      <p class="hint">${v.roundComplete ? 'Round complete!' : `<b>${esc(nameOf(v.chooser))}</b> picks the next clue`}</p>`;
      ctl = [['nextRound', v.round + 1 < v.roundCount ? 'Next round →' : v.hasFinal ? `${v.finalName} →` : 'End game']];
      break;

    case 'wager':
      body = `<div class="clue"><div class="dd">DAILY DOUBLE!</div>
        <p class="sub">${esc(cur.category)} · ${esc(nameOf(cur.player))} is choosing a wager (up to ${money(cur.maxWager)})</p></div>`;
      break;

    case 'clue': {
      const who = cur.dailyDouble ? cur.player : cur.buzzed;
      let status;
      if (cur.timeUp) status = `<span class="timeup">⏰ TIME'S UP!</span> ${esc(nameOf(who))} — waiting for the quizmaster`;
      else if (cur.dailyDouble) status = `${esc(nameOf(cur.player))} wagered <b>${money(cur.wager)}</b>`;
      else if (cur.buzzed) status = `<span class="buzzed">🔔 ${esc(nameOf(cur.buzzed))}</span>`;
      else status = `<span class="open">Buzzers open</span>${cur.wrong.length ? ` · out: ${cur.wrong.map((id) => esc(nameOf(id))).join(', ')}` : ''}`;
      body = `<div class="clue ${anim === 'clue' ? 'zoom' : ''}"><p class="sub">${esc(cur.category)} · ${cur.dailyDouble ? 'Daily Double' : money(cur.value)}</p>
        <p class="text">${esc(cur.clue)}</p><p class="status">${status}</p></div>`;
      ctl = [...(who ? [['correct', '✓ Correct (C)'], ['wrong', '✗ Wrong (X)']] : []),
        ...(cur.buzzed ? [['clearBuzz', 'Clear buzz']] : []), ['reveal', 'Reveal answer (R)']];
      break;
    }

    case 'answer':
      body = `<div class="clue"><p class="sub">${esc(cur.category)} · ${cur.dailyDouble ? 'Daily Double' : money(cur.value)}</p>
        ${cur.timeUp ? `<p class="timeup">⏰ Time's up!</p>` : ''}
        <p class="text small">${esc(cur.clue)}</p><p class="answer">${esc(cur.answer)}</p></div>`;
      ctl = [['continue', 'Back to board (Space)']];
      break;

    case 'finalWager':
      body = `<div class="clue"><p class="sub">${esc(v.finalName)}</p><p class="text">${esc(v.final.category)}</p>
        <p class="status">Wagers in: ${v.final.wagered.length} / ${v.final.eligible.length}
        ${v.final.eligible.length < v.players.length ? `<br><small>Only players above zero take part.</small>` : ''}</p></div>`;
      ctl = [['finalShowClue', 'Show clue']];
      break;

    case 'finalClue':
      body = `<div class="clue zoom"><p class="sub">${esc(v.finalName)} · ${esc(v.final.category)}</p><p class="text">${esc(v.final.clue)}</p>
        <p class="status">Answers in: ${v.final.answered.length} / ${v.final.eligible.length}</p></div>`;
      ctl = [['finalLock', 'Lock answers & reveal']];
      break;

    case 'finalReveal': {
      body = renderFinalReveal(v, nameOf);
      const entry = v.final.revealed[v.final.idx];
      ctl = entry && !entry.judged ? [['finalRight', '✓ Correct (C)'], ['finalWrong', '✗ Wrong (X)']] : [['continue', 'Next (Space)']];
      break;
    }

    case 'over':
      body = `<div class="clue"><p class="sub">Final answer: ${esc(v.final?.answer ?? '—')}</p>${standingsHtml(v, xmas ? SANTA_HAT : '')}</div>`;
      ctl = [['newGame', 'New game']];
      break;
  }

  app.innerHTML = `${header}<main>${body}</main>${v.phase === 'lobby' ? '' : scoreboard(v)}${controls(ctl, v)}`;
}

/** QR code (SVG) for the join link, room code included. Vendored qrcode-generator (global). */
function qrSvg(url) {
  if (typeof window.qrcode !== 'function') return '';
  const qr = window.qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true, alt: 'QR code to join the game' });
}

function boardRows(v) {
  const rows = Math.max(...v.board.map((c) => c.clues.length));
  let html = '';
  for (let i = 0; i < rows; i++) {
    for (let c = 0; c < v.board.length; c++) {
      const q = v.board[c].clues[i];
      // Random per-tile delay drives the board-fill animation.
      const d = `style="--d:${(Math.random() * 1.2).toFixed(2)}s"`;
      html += !q ? '<div></div>' : q.used ? `<div class="tile used" ${d}></div>`
        : `<button class="tile" data-pick="${c},${i}" ${d}>${money(q.value)}</button>`;
    }
  }
  return html;
}

/* ---------------- input ---------------- */

const ACT = {
  start: { type: 'start' },
  nextRound: { type: 'nextRound' },
  correct: { type: 'judge', correct: true },
  wrong: { type: 'judge', correct: false },
  clearBuzz: { type: 'clearBuzz' },
  reveal: { type: 'reveal' },
  continue: { type: 'continue' },
  finalShowClue: { type: 'finalShowClue' },
  finalLock: { type: 'finalLock' },
  finalRight: { type: 'finalJudge', correct: true },
  finalWrong: { type: 'finalJudge', correct: false },
};

document.addEventListener('click', () => sound.unlock());

app.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t || !state) return;
  if (t.dataset.pick) {
    const [c, i] = t.dataset.pick.split(',').map(Number);
    dispatch({ type: 'pick', c, i });
  } else if (t.dataset.remove) {
    dispatch({ type: 'removePlayer', id: t.dataset.remove });
  } else if (t.dataset.toggle) {
    const k = t.dataset.toggle;
    dispatch({ type: 'settings', settings: { [k]: !state.settings[k] } });
  } else if (t.dataset.score) {
    const p = state.players.find((x) => x.id === t.dataset.score);
    const val = prompt(`Set score for ${p.name}:`, p.score);
    if (val !== null && Number.isInteger(Number(val))) dispatch({ type: 'setScore', id: p.id, score: Number(val) });
  } else if (t.dataset.act === 'newGame') {
    if (confirm('End this game and set up a new one?')) { localStorage.removeItem(SAVE_KEY); location.reload(); }
  } else if (ACT[t.dataset.act]) {
    dispatch(ACT[t.dataset.act]);
  }
});

document.addEventListener('keydown', (e) => {
  if (!state || e.target.matches('input, select, textarea')) return;
  const k = e.key.toLowerCase();
  const map = state.phase === 'finalReveal'
    ? { c: 'finalRight', x: 'finalWrong', ' ': 'continue' }
    : { c: 'correct', x: 'wrong', r: 'reveal', ' ': 'continue' };
  if (map[k]) { e.preventDefault(); dispatch(ACT[map[k]]); }
});

window.addEventListener('beforeunload', (e) => {
  if (state && state.phase !== 'lobby' && state.phase !== 'over') e.preventDefault();
});

renderSetup();
