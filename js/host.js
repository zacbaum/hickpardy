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
import { isPack, normalizePack, buildGame } from './pack.js';

const SAVE_KEY = 'bb-host';
const SETTINGS_KEY = 'bb-settings';
const PACK_KEY = 'bb-pack'; // last category pack loaded, so Game 2 doesn't need the file again
// Per pack: categories already played, and Final options already used, across games.
const playedKey = (pack) => `bb-played:${pack.title || 'pack'}`;
const finalsKey = (pack) => `bb-finals-used:${pack.title || 'pack'}`;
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
  document.body.classList.toggle('buzzmode', state.settings.buzzers);
  const e = state.event;
  if (!e || e.seq === lastEventSeq) return null;
  lastEventSeq = e.seq;
  sound.play(e.name, { ms: state.timer?.ms });
  if (e.name === 'win') confetti();
  if (e.name === 'finalCategory' && state.packTitle) {
    localStorage.setItem(finalsKey({ title: state.packTitle }), JSON.stringify(state.finalsUsed));
  }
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
        // One quizmaster per game. The same name may take over (their phone
        // reconnecting); anyone else is turned away.
        const others = [...conns].filter(([c, m]) => m.role === 'qm' && c !== conn);
        if (others.some(([, m]) => m.name.toLowerCase() !== name.toLowerCase())) {
          conn.send({ t: 'reject', reason: `${others[0][1].name} is already the quizmaster. Join as a player, or ask them to leave first.` });
          setTimeout(() => conn.close(), 500);
          return;
        }
        for (const [c] of others) { conns.delete(c); c.close(); }
        conns.set(conn, { role: 'qm', id: null, name });
      } else if (state.settings.buzzers) {
        conn.send({ t: 'reject', reason: 'This game uses real buzzers: only the quizmaster joins by phone. Tick "I\'m the quizmaster" if that\'s you.' });
        setTimeout(() => conn.close(), 500);
        return;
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
  if (saved && saved.state?.v !== 3) saved = null; // from an older version of the app
  const st = cleanSettings(JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'));
  const lastPack = JSON.parse(localStorage.getItem(PACK_KEY) || 'null');
  let list = [];
  try { list = await (await fetch('games/index.json', { cache: 'no-store' })).json(); } catch { /* offline */ }
  app.innerHTML = `
    <div class="setup">
      <h1>Hickpardy!</h1>
      ${saved && saved.state.phase !== 'over' ? `
        <section class="card">
          <h2>Resume</h2>
          <p>Room <b>${esc(saved.code)}</b> — ${esc(saved.state.game.title)} (${esc(saved.state.phase)}, ${saved.state.players.length} players)</p>
          <button id="resume" class="big">Resume game</button>
        </section>` : ''}
      <section class="card">
        <h2>1. Choose a game file</h2>
        ${lastPack ? `<button id="useLast" class="pick">Use last loaded: <b>${esc(lastPack.title || 'pack')}</b></button>` : ''}
        <div class="row-pick">
          <select id="gameSel">${list.map((g) => `<option value="${esc(g.file)}">${esc(g.title)}</option>`).join('')}</select>
          <button id="loadRepo" class="pick" ${list.length ? '' : 'disabled'}>Load</button>
        </div>
        <label class="small">…or a file from this computer (not uploaded anywhere)<input type="file" id="file" accept=".json,application/json"></label>
        <p id="loaded" class="small"></p>
      </section>
      <section class="card" id="builder" hidden></section>
      <section class="card">
        <h2>Options</h2>
        <div class="settings">
          <label>How do players buzz in?
            <select id="s-buzzers">
              <option value="phones" ${st.buzzers ? '' : 'selected'}>Phone buzzers: everyone joins with their phone</option>
              <option value="real" ${st.buzzers ? 'selected' : ''}>Real buzzers: the quizmaster adds players and taps who buzzed first</option>
            </select>
          </label>
          <label class="check"><input type="checkbox" id="s-christmas" ${st.christmas ? 'checked' : ''}> 🎄 Christmas theme (snow, Santa hats, lights)</label>
          <label class="check"><input type="checkbox" id="s-sound" ${st.sound ? 'checked' : ''}> 🔊 Sound effects</label>
          <label class="check"><input type="checkbox" id="s-timers" ${st.timers ? 'checked' : ''}> ⏱ Timers</label>
          <div class="nums">
            <label>Seconds to answer after buzzing<input type="number" id="s-answerSeconds" min="2" max="60" value="${st.answerSeconds}"></label>
            <label>Seconds to buzz after the clue is read<input type="number" id="s-buzzSeconds" min="2" max="60" value="${st.buzzSeconds}"></label>
            <label>Seconds for the final answer<input type="number" id="s-finalSeconds" min="10" max="120" value="${st.finalSeconds}"></label>
          </div>
        </div>
        <button id="create" class="big" disabled>Create room</button>
        <pre id="err" class="err"></pre>
      </section>
    </div>`;
  const $ = (id) => document.getElementById(id);
  const err = $('err');
  const builder = $('builder');
  let chosen = null; // { pack } or { game }

  const readSettings = () => {
    const val = (k) => $(`s-${k}`);
    const s = cleanSettings({
      buzzers: val('buzzers').value === 'real', christmas: val('christmas').checked, sound: val('sound').checked, timers: val('timers').checked,
      answerSeconds: Number(val('answerSeconds').value), buzzSeconds: Number(val('buzzSeconds').value),
      finalSeconds: Number(val('finalSeconds').value),
    });
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    return s;
  };

  /** Category picker: a preset game fills the slots; any slot can be swapped. */
  const renderBuilder = (pack, presetIdx = 0) => {
    const played = JSON.parse(localStorage.getItem(playedKey(pack)) || '[]');
    const preset = pack.games[presetIdx];
    const shape = preset ? preset.rounds.map((r) => r.length) : pack.roundNames.map(() => 6);
    const rounds = shape.map((n, r) => Array.from({ length: n }, (_, i) => preset?.rounds[r][i] ?? ''));
    builder.hidden = false;
    builder.innerHTML = `
      <h2>2. Pick the categories</h2>
      <label>Start from
        <select id="preset">${pack.games.map((g, i) => `<option value="${i}" ${i === presetIdx ? 'selected' : ''}>${esc(g.name)}${g.players?.length ? ` — ${esc(g.players.join(', '))}` : ''}</option>`).join('')}
          <option value="-1" ${!preset ? 'selected' : ''}>Custom (empty)</option></select>
      </label>
      ${preset?.players?.length ? `<p class="who-plays">Playing: <b>${esc(preset.players.join(', '))}</b>
        <span class="small">${$('s-buzzers').value === 'real' ? '(added automatically when you create the room)' : '(they join on their phones)'}</span></p>` : ''}
      ${rounds.map((slots, r) => `
        <h3>${esc(pack.roundNames[r] || `Round ${r + 1}`)}</h3>
        <div class="slots">${slots.map((name, i) => `
          <select data-slot="${r},${i}"><option value="">— choose —</option>${pack.categories.map((c) =>
            `<option value="${esc(c.name)}" ${c.name === name ? 'selected' : ''}>${esc(c.name)}${played.includes(c.name) ? ' (played)' : ''}</option>`).join('')}
          </select>`).join('')}</div>`).join('')}
      <p class="small">${pack.finals?.length ? `${pack.finals.length} Final options — the quizmaster picks one on the night.` : 'No Final bank in this file.'}</p>`;
    $('preset').addEventListener('change', (e) => renderBuilder(pack, Number(e.target.value)));
    builder.addEventListener('change', checkSlots);
    checkSlots();
  };

  const slotValues = () => {
    const rounds = [];
    for (const sel of builder.querySelectorAll('[data-slot]')) {
      const [r] = sel.dataset.slot.split(',').map(Number);
      (rounds[r] ||= []).push(sel.value);
    }
    return rounds;
  };

  function checkSlots() {
    const all = slotValues().flat();
    let ok = all.every(Boolean);
    for (const sel of builder.querySelectorAll('[data-slot]')) {
      const dup = sel.value && all.filter((v) => v === sel.value).length > 1;
      sel.classList.toggle('dup', dup);
      if (dup) ok = false;
    }
    $('create').disabled = !ok;
    err.textContent = ok ? '' : 'Fill every slot, with no category used twice.';
  }

  const load = (raw, from) => {
    err.textContent = '';
    try {
      if (isPack(raw)) {
        const pack = normalizePack(raw);
        localStorage.setItem(PACK_KEY, JSON.stringify(raw));
        chosen = { pack };
        $('loaded').textContent = `Loaded ${pack.title || 'pack'} from ${from}: ${pack.categories.length} categories, ${pack.games.length} preset games.`;
        renderBuilder(pack);
      } else {
        newState(raw); // validate now, not at Create
        chosen = { game: raw };
        builder.hidden = true;
        $('loaded').textContent = `Loaded "${raw.title || 'game'}" from ${from}.`;
        $('create').disabled = false;
      }
    } catch (e) {
      chosen = null;
      $('create').disabled = true;
      err.textContent = e.message;
    }
  };

  $('s-christmas').addEventListener('change', (e) => setSnow(e.target.checked));
  $('s-buzzers').addEventListener('change', () => { if (chosen?.pack) renderBuilder(chosen.pack, Number($('preset')?.value ?? 0)); });
  setSnow(st.christmas);
  $('resume')?.addEventListener('click', () => openRoom(saved.code, saved.state));
  $('useLast')?.addEventListener('click', () => load(lastPack, 'this laptop'));
  $('loadRepo').addEventListener('click', async () => {
    try {
      const res = await fetch(`games/${$('gameSel').value}`, { cache: 'no-store' });
      load(await res.json(), 'the website');
    } catch (e) { err.textContent = `Couldn't load game: ${e.message}`; }
  });
  $('file').addEventListener('change', async (ev) => {
    const f = ev.target.files[0];
    if (!f) return;
    try { load(JSON.parse(await f.text()), f.name); } catch (e) { err.textContent = `Not valid JSON: ${e.message}`; }
  });
  $('create').addEventListener('click', () => {
    sound.unlock();
    try {
      if (chosen?.pack) {
        const { pack } = chosen;
        const rounds = slotValues();
        const preset = pack.games[Number($('preset').value)];
        const presetName = preset?.name || '';
        let s = newState(buildGame(pack, rounds, presetName), Math.random, readSettings());
        // Real buzzers: this game's players are known in advance, so add them now.
        if (s.settings.buzzers) for (const name of preset?.players || []) s = reduce(s, { type: 'addPlayer', name }, { role: 'host' });
        s.packTitle = pack.title || 'pack';
        s.finalsUsed = JSON.parse(localStorage.getItem(finalsKey(pack)) || '[]');
        const played = new Set(JSON.parse(localStorage.getItem(playedKey(pack)) || '[]'));
        rounds.flat().forEach((n) => played.add(n));
        localStorage.setItem(playedKey(pack), JSON.stringify([...played]));
        openRoom(randomCode(), s);
      } else if (chosen?.game) {
        openRoom(randomCode(), newState(chosen.game, Math.random, readSettings()));
      }
    } catch (e) { err.textContent = e.message; }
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
    <button class="score ${p.id === v.chooser ? 'chooser' : ''} ${p.id === answering ? 'buzzed' : ''} ${v.settings.buzzers || online.has(p.id) ? '' : 'offline'}" data-score="${esc(p.id)}" title="Click to edit score">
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
    <button data-act="exitGame" class="exit" title="End this game now and go back to setup">✕ Exit game</button>
  </span>`;
  // The top bar is gone during play, so flag a missing quizmaster phone down here.
  const noQm = v.phase !== 'lobby' && !qmNames().length ? '<span class="qm-warn">⚠ No quizmaster phone connected</span>' : '';
  return `<div class="controls">${noQm}${buttons.map(([act, label]) => `<button data-act="${act}">${label}</button>`).join('')}${toggles}</div>`;
}

function render(anim = null) {
  if (!state) return;
  const v = publicView(state);
  updateTimerBar(timerEl, v.timer);
  const joinUrl = new URL(`./?room=${code}`, location.href).href;
  const header = v.phase !== 'lobby' ? '' : `<header><span>${esc(v.title)}</span><span>${esc(v.phase === 'lobby' ? '' : v.phase.startsWith('final') || v.phase === 'over' ? v.finalName : v.roundName)}</span><span class="room">Room <b>${code}</b>${qmNames().length ? ` · QM: ${esc(qmNames().join(', '))}` : ' · no quizmaster phone'}</span></header>`;
  let body = '';
  let ctl = [];
  const cur = v.current;
  const xmas = v.settings.christmas;

  switch (v.phase) {
    case 'lobby':
      body = v.settings.buzzers ? `<div class="lobby">
        <h1 class="game-title">${xmas ? SANTA_HAT : ''}${esc(v.title)}</h1>
        <div class="lobby-row">
          <div class="qr small">${qrSvg(`${joinUrl}&qm=1`)}<p>Quizmaster: scan to join</p></div>
          <form id="addForm" class="add-player"><p>Players</p>
            <input id="addName" maxlength="24" placeholder="Name or team" autocomplete="off">
            <button>Add</button></form>
        </div>
        <div class="joined">${v.players.map((p) => `<span class="chip">${esc(p.name)} <button data-remove="${esc(p.id)}" title="Remove">×</button></span>`).join('') || '<em>Add the players (here or on the quizmaster\'s phone)</em>'}</div>
      </div>` : `<div class="lobby">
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
      <p class="hint">${esc(v.roundName)} · ${v.roundComplete ? 'Round complete!' : `<b>${esc(nameOf(v.chooser))}</b> picks the next clue`}</p>`;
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
      if (v.settings.buzzers && !who) {
        // Real buzzers: tap (or press the number for) whoever buzzed first.
        ctl.push(...v.players.map((p, i) => [`buzz:${p.id}`, `🔔 ${p.name}${i < 9 ? ` (${i + 1})` : ''}`]).filter(([a]) => !cur.wrong.includes(a.slice(5))));
      }
      ctl.push(...(who ? [['correct', '✓ Correct (C)'], ['wrong', '✗ Wrong (X)']] : []),
        ...(cur.buzzed ? [['clearBuzz', 'Clear buzz']] : []), ['reveal', 'Reveal answer (R)']);
      break;
    }

    case 'answer':
      body = `<div class="clue"><p class="sub">${esc(cur.category)} · ${cur.dailyDouble ? 'Daily Double' : money(cur.value)}</p>
        ${cur.timeUp ? `<p class="timeup">⏰ Time's up!</p>` : ''}
        <p class="text small">${esc(cur.clue)}</p><p class="answer">${esc(cur.answer)}</p></div>`;
      ctl = [['continue', 'Back to board (Space)']];
      break;

    case 'finalPick':
      body = `<div class="clue"><p class="sub">${esc(v.finalName)}</p><p class="text">Coming up…</p>
        <p class="status">The quizmaster is choosing the category</p></div>`;
      ctl = [['finalPrev', '◀'], ['finalNext', '▶'], ['finalChoose', `Use option ${v.finalPick.idx + 1} of ${v.finalPick.count}`]];
      break;

    case 'finalWager':
      body = `<div class="clue"><p class="sub">${esc(v.finalName)}</p><p class="text">${esc(v.final.category)}</p>
        <p class="status">${v.settings.buzzers ? '📝 Write down your wager and hand it to the quizmaster · ' : ''}Wagers in: ${v.final.wagered.length} / ${v.final.eligible.length}
        ${v.final.eligible.length < v.players.length ? `<br><small>Only players above zero take part.</small>` : ''}</p></div>`;
      ctl = [['finalShowClue', 'Show clue']];
      break;

    case 'finalClue':
      body = `<div class="clue zoom"><p class="sub">${esc(v.finalName)} · ${esc(v.final.category)}</p><p class="text">${esc(v.final.clue)}</p>
        <p class="status">${v.settings.buzzers ? '📝 Write your answer on paper!' : `Answers in: ${v.final.answered.length} / ${v.final.eligible.length}`}</p></div>`;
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

  // Keep a half-typed player name across re-renders (e.g. the quizmaster's phone connecting).
  const typing = document.getElementById('addName');
  const draft = typing && document.activeElement === typing ? typing.value : null;
  app.innerHTML = `${header}<main>${body}</main>${v.phase === 'lobby' ? '' : scoreboard(v)}${controls(ctl, v)}`;
  if (draft !== null) { const el = document.getElementById('addName'); el.value = draft; el.focus(); }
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

/** Kill the current game: send every phone back to its join screen, forget the save, back to setup. */
function exitGame() {
  for (const conn of conns.keys()) {
    try { if (conn.open) conn.send({ t: 'reject', reason: 'The quizmaster ended that game. Join the next one with its new room code.' }); } catch { /* already gone */ }
  }
  state = null; // stops the "leave site?" prompt
  localStorage.removeItem(SAVE_KEY);
  setTimeout(() => location.reload(), 300); // give the messages a moment to go out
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
  finalChoose: { type: 'finalChoose' },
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
  } else if (t.dataset.act === 'newGame' || t.dataset.act === 'exitGame') {
    if (confirm('End this game and go back to setup? Scores for this game will be lost.')) exitGame();
  } else if (t.dataset.act?.startsWith('buzz:')) {
    dispatch({ type: 'buzz', id: t.dataset.act.slice(5) });
  } else if (t.dataset.act === 'finalPrev' || t.dataset.act === 'finalNext') {
    dispatch({ type: 'finalBrowse', idx: state.finalPick + (t.dataset.act === 'finalNext' ? 1 : -1) });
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
  if (map[k]) { e.preventDefault(); dispatch(ACT[map[k]]); return; }
  // Real buzzers: number keys buzz in player 1–9.
  const n = Number(e.key);
  if (state.settings.buzzers && state.phase === 'clue' && n >= 1 && n <= 9 && state.players[n - 1]) {
    dispatch({ type: 'buzz', id: state.players[n - 1].id });
  }
});

app.addEventListener('submit', (e) => {
  if (e.target.id !== 'addForm') return;
  e.preventDefault();
  const input = document.getElementById('addName');
  const name = input.value.trim();
  input.value = ''; // clear first, so the re-render doesn't carry it over as a draft
  if (name) dispatch({ type: 'addPlayer', name });
  document.getElementById('addName')?.focus();
});

window.addEventListener('beforeunload', (e) => {
  if (state && state.phase !== 'lobby' && state.phase !== 'over') e.preventDefault();
});

renderSetup();
