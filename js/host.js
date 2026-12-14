/**
 * Host (TV) screen. Owns the game state, runs every action through the
 * engine, saves to localStorage after each change, and pushes views to
 * every connected phone. The laptop can also drive the game directly
 * (click tiles, small control bar, keyboard) as a fallback for the
 * quizmaster's phone.
 */
import { newState, reduce, publicView, qmView } from './engine.js';
import { hostRoom, randomCode } from './net.js';
import { esc, money, renderFinalReveal, standingsHtml } from './ui.js';

const SAVE_KEY = 'bb-host';
const app = document.getElementById('app');
const statusEl = document.getElementById('status');

let state = null;
let code = null;
const conns = new Map(); // conn -> { role: 'player'|'qm', id, name }

/* ---------------- state + networking ---------------- */

function dispatch(action, actor = { role: 'host' }) {
  const next = reduce(state, action, actor);
  if (next === state) return;
  state = next;
  localStorage.setItem(SAVE_KEY, JSON.stringify({ code, state }));
  broadcast();
  render();
}

function sendView(conn, pub, qm) {
  const meta = conns.get(conn);
  if (!meta || !conn.open) return;
  conn.send({ t: 'view', view: meta.role === 'qm' ? qm : pub, you: meta.id, role: meta.role });
}

function broadcast() {
  const pub = publicView(state);
  const qm = qmView(state);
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
    } else if (msg.t === 'act' && conns.has(conn)) {
      const meta = conns.get(conn);
      dispatch(msg.action, { role: meta.role, id: meta.id });
    }
  });
  conn.on('close', () => { conns.delete(conn); render(); });
}

async function openRoom(newCode, initialState) {
  code = newCode;
  state = initialState;
  localStorage.setItem(SAVE_KEY, JSON.stringify({ code, state }));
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
  const saved = JSON.parse(localStorage.getItem(SAVE_KEY) || 'null');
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
        <button id="startRepo" class="big" ${list.length ? '' : 'disabled'}>Create room</button>
        <p class="or">— or load a game file from this computer (not uploaded anywhere) —</p>
        <input type="file" id="file" accept=".json,application/json">
        <pre id="err" class="err"></pre>
      </section>
    </div>`;
  const err = document.getElementById('err');
  const begin = (raw) => {
    try { openRoom(randomCode(), newState(raw)); } catch (e) { err.textContent = e.message; }
  };
  document.getElementById('resume')?.addEventListener('click', () => openRoom(saved.code, saved.state));
  document.getElementById('startRepo').addEventListener('click', async () => {
    try {
      const res = await fetch(`games/${document.getElementById('gameSel').value}`, { cache: 'no-store' });
      begin(await res.json());
    } catch (e) { err.textContent = `Couldn't load game: ${e.message}`; }
  });
  document.getElementById('file').addEventListener('change', async (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    try { begin(JSON.parse(await f.text())); } catch (e) { err.textContent = `Not valid JSON: ${e.message}`; }
  });
}

/* ---------------- game screens ---------------- */

const nameOf = (id) => state.players.find((p) => p.id === id)?.name ?? '?';

function scoreboard() {
  const online = connectedIds();
  return `<div class="scores">${state.players.map((p) => `
    <button class="score ${p.id === state.chooser ? 'chooser' : ''} ${online.has(p.id) ? '' : 'offline'}" data-score="${esc(p.id)}" title="Click to edit score">
      <span class="pname">${esc(p.name)}</span><span class="pval ${p.score < 0 ? 'neg' : ''}">${money(p.score)}</span>
    </button>`).join('')}</div>`;
}

function controls(buttons) {
  return `<div class="controls">${buttons.map(([act, label]) => `<button data-act="${act}">${label}</button>`).join('')}</div>`;
}

function render() {
  if (!state) return;
  const v = publicView(state);
  const joinUrl = new URL(`./?room=${code}`, location.href).href;
  const header = `<header><span>${esc(v.title)}</span><span>${esc(v.phase === 'lobby' ? '' : v.phase.startsWith('final') || v.phase === 'over' ? v.finalName : v.roundName)}</span><span class="room">Room <b>${code}</b>${qmNames().length ? ` · QM: ${esc(qmNames().join(', '))}` : ' · no quizmaster phone'}</span></header>`;
  let body = '';
  let ctl = '';
  const cur = v.current;

  switch (v.phase) {
    case 'lobby':
      body = `<div class="lobby">
        <div class="join-row">
          <div class="qr">${qrSvg(joinUrl)}<p>Scan to join</p></div>
          <div>
            <p>or go to</p>
            <p class="url">${esc(joinUrl.replace(/^https?:\/\//, '').replace(/\?.*$/, ''))}</p>
            <p>with room code</p>
            <p class="code">${code}</p>
          </div>
        </div>
        <div class="joined">${v.players.map((p) => `<span class="chip">${esc(p.name)} <button data-remove="${esc(p.id)}" title="Remove">×</button></span>`).join('') || '<em>Waiting for players…</em>'}</div>
      </div>`;
      ctl = controls(v.players.length ? [['start', 'Start game']] : []);
      break;

    case 'board':
      body = `<div class="board" style="--cols:${v.board.length}">
        ${v.board.map((c) => `<div class="cat">${esc(c.name)}</div>`).join('')}
        ${boardRows(v)}
      </div>
      <p class="hint">${v.roundComplete ? 'Round complete!' : `<b>${esc(nameOf(v.chooser))}</b> picks the next clue`}</p>`;
      ctl = controls([['nextRound', v.round + 1 < v.roundCount ? 'Next round →' : v.hasFinal ? `${v.finalName} →` : 'End game']]);
      break;

    case 'wager':
      body = `<div class="clue"><div class="dd">DAILY DOUBLE!</div>
        <p class="sub">${esc(cur.category)} · ${esc(nameOf(cur.player))} is choosing a wager (up to ${money(cur.maxWager)})</p></div>`;
      break;

    case 'clue': {
      const status = cur.dailyDouble
        ? `${esc(nameOf(cur.player))} wagered <b>${money(cur.wager)}</b>`
        : cur.buzzed ? `<span class="buzzed">🔔 ${esc(nameOf(cur.buzzed))}</span>`
          : `<span class="open">Buzzers open</span>${cur.wrong.length ? ` · out: ${cur.wrong.map((id) => esc(nameOf(id))).join(', ')}` : ''}`;
      body = `<div class="clue"><p class="sub">${esc(cur.category)} · ${cur.dailyDouble ? 'Daily Double' : money(cur.value)}</p>
        <p class="text">${esc(cur.clue)}</p><p class="status">${status}</p></div>`;
      const who = cur.dailyDouble || cur.buzzed;
      ctl = controls([...(who ? [['correct', '✓ Correct (C)'], ['wrong', '✗ Wrong (X)']] : []),
        ...(cur.buzzed ? [['clearBuzz', 'Clear buzz']] : []), ['reveal', 'Reveal answer (R)']]);
      break;
    }

    case 'answer':
      body = `<div class="clue"><p class="sub">${esc(cur.category)} · ${cur.dailyDouble ? 'Daily Double' : money(cur.value)}</p>
        <p class="text small">${esc(cur.clue)}</p><p class="answer">${esc(cur.answer)}</p></div>`;
      ctl = controls([['continue', 'Back to board (Space)']]);
      break;

    case 'finalWager':
      body = `<div class="clue"><p class="sub">${esc(v.finalName)}</p><p class="text">${esc(v.final.category)}</p>
        <p class="status">Wagers in: ${v.final.wagered.length} / ${v.final.eligible.length}
        ${v.final.eligible.length < v.players.length ? `<br><small>Only players above zero take part.</small>` : ''}</p></div>`;
      ctl = controls([['finalShowClue', 'Show clue']]);
      break;

    case 'finalClue':
      body = `<div class="clue"><p class="sub">${esc(v.finalName)} · ${esc(v.final.category)}</p><p class="text">${esc(v.final.clue)}</p>
        <p class="status">Answers in: ${v.final.answered.length} / ${v.final.eligible.length}</p></div>`;
      ctl = controls([['finalLock', 'Lock answers & reveal']]);
      break;

    case 'finalReveal': {
      body = renderFinalReveal(v, nameOf);
      const entry = v.final.revealed[v.final.idx];
      ctl = controls(entry && !entry.judged ? [['finalRight', '✓ Correct (C)'], ['finalWrong', '✗ Wrong (X)']] : [['continue', 'Next (Space)']]);
      break;
    }

    case 'over':
      body = `<div class="clue"><p class="sub">Final answer: ${esc(v.final?.answer ?? '—')}</p>${standingsHtml(v)}</div>`;
      ctl = controls([['newGame', 'New game']]);
      break;
  }

  app.innerHTML = `${header}<main>${body}</main>${v.phase === 'lobby' ? '' : scoreboard()}${ctl}`;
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
      html += !q ? '<div></div>' : q.used ? '<div class="tile used"></div>'
        : `<button class="tile" data-pick="${c},${i}">${money(q.value)}</button>`;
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

app.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.pick) {
    const [c, i] = t.dataset.pick.split(',').map(Number);
    dispatch({ type: 'pick', c, i });
  } else if (t.dataset.remove) {
    dispatch({ type: 'removePlayer', id: t.dataset.remove });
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
