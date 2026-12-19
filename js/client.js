/**
 * Phone screen: join form, then either the player buzzer / wager / Final
 * answer pad, or the quizmaster's controller (answers + judging).
 * Holds no game state of its own — it just renders the latest view the
 * host sent and sends actions back.
 */
import { joinRoom, normalizeCode } from './net.js';
import { esc, money, renderFinalReveal, standingsHtml, updateTimerBar } from './ui.js';
import { setSnow, SANTA_HAT } from './fx.js';

const app = document.getElementById('app');
const timerEl = document.getElementById('timer');
const SESSION = 'bb-session';

// Per-tab id so several tabs can test as different players; the host also
// matches by name, so a phone that loses its tab rejoins its old seat.
let myId = sessionStorage.getItem('bb-id');
if (!myId) { myId = crypto.randomUUID(); sessionStorage.setItem('bb-id', myId); }

let link = null;
let session = null; // { code, name, role }
let view = null;
let role = 'player';
let buzzPending = false;
let retryTimer = null;
let lastHtml = '';
let myFinalAnswer = '';
let scoresOpen = false;

// Only touch the DOM when this phone's screen actually changed, so other
// players' actions don't wipe what you're typing.
function paint(html) {
  if (html === lastHtml) return;
  lastHtml = html;
  // Keep focus (and a half-typed number) in the wager/score box being edited.
  const a = document.activeElement;
  const key = a?.dataset?.fwager ? `[data-fwager="${a.dataset.fwager}"]` : a?.dataset?.setscore ? `[data-setscore="${a.dataset.setscore}"]` : null;
  const typed = key ? a.value : null;
  app.innerHTML = html;
  if (key) { const el = app.querySelector(key); if (el) { el.value = typed; el.focus(); } }
  // Restore a Final answer draft (kept out of the HTML so typing never triggers a repaint).
  const ta = app.querySelector('[data-form="finalAnswer"] textarea');
  if (ta) ta.value = myFinalAnswer;
}

const send = (action) => link?.send({ t: 'act', action });
const nameOf = (id) => view.players.find((p) => p.id === id)?.name ?? '?';

/* ---------------- join + connection ---------------- */

function renderJoin(message = '') {
  const params = new URLSearchParams(location.search);
  const last = JSON.parse(localStorage.getItem('bb-last') || '{}');
  app.innerHTML = `
    <form class="join card" id="joinForm">
      <h1>Hickpardy!</h1>
      <label>Room code<input id="code" autocomplete="off" autocapitalize="characters" maxlength="4" value="${esc(params.get('room') || '')}" required></label>
      <label>Your name (or team name)<input id="name" maxlength="24" value="${esc(last.name || '')}" required></label>
      <label class="check"><input type="checkbox" id="qm" ${params.get('qm') ? 'checked' : ''}> I'm the quizmaster</label>
      <button class="big">Join</button>
      <p class="err">${esc(message)}</p>
      <p class="small"><a href="host.html">Host a game on this device</a></p>
    </form>`;
  const codeEl = document.getElementById('code');
  codeEl.addEventListener('input', () => { codeEl.value = normalizeCode(codeEl.value); });
  document.getElementById('joinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = normalizeCode(codeEl.value);
    const name = document.getElementById('name').value.trim();
    if (code.length !== 4 || !name) return;
    localStorage.setItem('bb-last', JSON.stringify({ name }));
    session = { code, name, role: document.getElementById('qm').checked ? 'qm' : 'player' };
    sessionStorage.setItem(SESSION, JSON.stringify(session));
    connect();
  });
}

async function connect() {
  clearTimeout(retryTimer);
  if (!view) app.innerHTML = `<div class="center"><p>Connecting to room ${esc(session.code)}…</p></div>`;
  link = await joinRoom(session.code, {
    onOpen: () => {
      document.body.classList.remove('lost');
      link.send({ t: 'hello', id: myId, name: session.name, role: session.role });
    },
    onData: (msg) => {
      if (msg.t === 'reject') {
        // Turned away (e.g. there's already a quizmaster): back to the join form.
        sessionStorage.removeItem(SESSION);
        view = null;
        link?.close();
        renderJoin(msg.reason);
        return;
      }
      if (msg.t !== 'view') return;
      view = msg.view;
      role = msg.role;
      if (msg.you && msg.you !== myId) { myId = msg.you; sessionStorage.setItem('bb-id', myId); }
      buzzPending = false;
      render();
    },
    onClose: (reason) => {
      link = null;
      if (reason === 'left') return;
      if (!view) {
        sessionStorage.removeItem(SESSION);
        renderJoin(reason);
        return;
      }
      // Mid-game: keep the last screen, show a banner, and keep retrying.
      document.body.classList.add('lost');
      retryTimer = setTimeout(connect, 2000);
    },
  });
}

/* ---------------- rendering ---------------- */

function render() {
  if (!view) return;
  updateTimerBar(timerEl, view.timer);
  document.body.classList.toggle('xmas', view.settings.christmas);
  setSnow(view.settings.christmas);
  if (role === 'qm') renderQM();
  else renderPlayer();
}

function header(extra = '') {
  const me = view.players.find((p) => p.id === myId);
  return `<header class="phead"><span>${esc(session.name)}${role === 'qm' ? ' · Quizmaster' : ''}</span>
    ${me ? `<b class="${me.score < 0 ? 'neg' : ''}">${money(me.score)}</b>` : ''}${extra}</header>`;
}

function wagerForm(max, id, label, allIn = '') {
  return `<form class="wager-form" data-form="${id}">
    <p>${label}</p>
    <input type="number" inputmode="numeric" min="0" max="${max}" step="1" placeholder="0 – ${max}" required>
    <button class="big">Lock in wager</button>
    ${allIn && max > 0 ? `<button type="button" class="allin" data-allin="${max}">${allIn}</button>` : ''}</form>`;
}

function renderPlayer() {
  const v = view;
  const cur = v.current;
  const me = v.players.find((p) => p.id === myId);
  let body = '';

  switch (v.phase) {
    case 'lobby':
      body = `<p class="msg">You're in! Waiting for the game to start…</p>`;
      break;
    case 'board':
    case 'answer':
      body = v.chooser === myId ? `<p class="msg big-msg">Your pick!<br><small>Tell the quizmaster your category and value.</small></p>`
        : `<p class="msg">${esc(nameOf(v.chooser))} is picking…</p>`;
      break;
    case 'wager':
      body = cur.player === myId
        ? wagerForm(cur.maxWager, 'dd', `<b class="dd-title">DAILY DOUBLE!</b>${esc(cur.category)}<br>Wager up to ${money(cur.maxWager)}.`, me.score >= cur.maxWager ? `Make it a true Daily Double (${money(cur.maxWager)})` : `Bet the max (${money(cur.maxWager)})`)
        : `<p class="msg">${esc(nameOf(cur.player))} hit a Daily Double!</p>`;
      break;
    case 'clue':
      if (cur.dailyDouble) {
        body = `<p class="msg">${cur.player === myId ? 'Your Daily Double — answer out loud!' : `${esc(nameOf(cur.player))} is answering…`}</p>`;
      } else if (cur.buzzed === myId) {
        body = `<div class="buzzer won ${cur.timeUp ? 'late' : ''}">${cur.timeUp ? "TIME'S UP!" : "YOU'RE IN!"}<small>${cur.timeUp ? 'Give your answer' : 'Answer now'}</small></div>`;
      } else if (cur.buzzed) {
        body = `<div class="buzzer taken">${esc(nameOf(cur.buzzed))}<small>buzzed first</small></div>`;
      } else if (cur.wrong.includes(myId)) {
        body = `<div class="buzzer taken">Locked out</div>`;
      } else {
        body = `<button class="buzzer live ${buzzPending ? 'pending' : ''}" id="buzz">${v.settings.christmas ? SANTA_HAT : ''}BUZZ</button>`;
      }
      break;
    case 'finalPick':
      body = `<p class="msg">${esc(v.finalName)} coming up…<br><small>The quizmaster is choosing the category.</small></p>`;
      break;
    case 'finalWager': {
      const f = v.final;
      if (!f.eligible.includes(myId)) body = `<p class="msg">${esc(v.finalName)}: ${esc(f.category)}<br><small>Only players above zero take part — enjoy the show!</small></p>`;
      else if (f.wagered.includes(myId)) body = `<p class="msg">Wager locked in ✓<br><small>Waiting for the clue…</small></p>`;
      else body = wagerForm(Math.max(0, me.score), 'final', `<b>${esc(v.finalName)}:</b> ${esc(f.category)}<br>Wager $0 – ${money(Math.max(0, me.score))}`, `All in (${money(Math.max(0, me.score))})`);
      break;
    }
    case 'finalClue': {
      const f = v.final;
      if (!f.eligible.includes(myId)) { body = `<p class="msg">${esc(f.clue)}</p>`; break; }
      body = `<form class="wager-form" data-form="finalAnswer">
        <p>${esc(f.clue)}</p>
        <textarea maxlength="200" rows="3" placeholder="Your answer"></textarea>
        <button class="big">Lock in answer</button>
        <p class="small saved">Your answer saves as you type — whatever's here when time runs out counts.</p></form>`;
      break;
    }
    case 'finalReveal':
      body = `<p class="msg">Revealing answers…</p>`;
      break;
    case 'over':
      body = standingsHtml(v);
      break;
  }
  paint(`${header()}<main class="phone">${body}</main>`);
}

/* ---------------- quizmaster ---------------- */

function qmButtons(list) {
  return `<div class="qm-buttons">${list.map(([act, label, cls = '']) => `<button class="${cls}" data-act="${act}">${label}</button>`).join('')}</div>`;
}

function renderQM() {
  const v = view;
  const cur = v.current;
  let body = '';

  switch (v.phase) {
    case 'lobby':
      body = v.settings.buzzers ? `<p class="qcat">Real buzzers · add the players</p>
        <form class="add-player" data-form="addPlayer"><input maxlength="24" placeholder="Name or team" autocomplete="off" required><button class="big">Add</button></form>
        <ul class="qm-players">${v.players.map((p) => `<li>${esc(p.name)} <button data-remove="${esc(p.id)}">Remove</button></li>`).join('') || '<li><em>No players yet</em></li>'}</ul>
        ${qmButtons(v.players.length ? [['start', 'Start game', 'go']] : [])}`
        : `<p>Players: ${v.players.map((p) => esc(p.name)).join(', ') || 'none yet'}</p>${qmButtons(v.players.length ? [['start', 'Start game', 'go']] : [])}`;
      break;
    case 'board':
      body = `<p>${v.roundComplete ? '<b>Round complete.</b>' : `<b>${esc(nameOf(v.chooser))}</b> picks. Tap their choice:`}</p>
        <div class="mini-board" style="--cols:${v.board.length}">
          ${v.board.map((c) => `<div class="cat">${esc(c.name)}</div>`).join('')}
          ${miniRows(v)}
        </div>
        <label class="small">Picking: <select id="chooser">${v.players.map((p) => `<option value="${esc(p.id)}" ${p.id === v.chooser ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
        ${qmButtons([['nextRound', v.round + 1 < v.roundCount ? 'Next round →' : v.hasFinal ? `${v.finalName} →` : 'End game', v.roundComplete ? 'go' : '']])}`;
      break;
    case 'wager':
      body = `<p class="qcat">${esc(cur.category)} · DAILY DOUBLE</p>
        <p>${v.settings.buzzers ? `Ask <b>${esc(nameOf(cur.player))}</b> for their wager` : `${esc(nameOf(cur.player))} is wagering on their phone`} (max ${money(cur.maxWager)}).</p>
        <p class="qclue">${esc(cur.clue)}</p><p class="qanswer">${esc(cur.answer)}</p>
        ${wagerForm(cur.maxWager, 'qmdd', v.settings.buzzers ? 'Their wager:' : 'Or enter it for them:')}`;
      break;
    case 'clue': {
      const who = cur.dailyDouble ? cur.player : cur.buzzed;
      body = `${cur.timeUp ? `<p class="qtimeup">⏰ TIME'S UP — rule right or wrong</p>` : ''}<p class="qcat">${esc(cur.category)} · ${cur.dailyDouble ? `Daily Double (${money(cur.wager)})` : money(cur.value)}</p>
        <p class="qclue">${esc(cur.clue)}</p>
        <p class="qanswer">${esc(cur.answer)}</p>
        <p class="qwho">${who ? `🔔 <b>${esc(nameOf(who))}</b>` : v.settings.buzzers ? 'Who buzzed first?' : 'Buzzers open…'}${cur.wrong.length ? `<br><small>Out: ${cur.wrong.map((id) => esc(nameOf(id))).join(', ')}</small>` : ''}</p>
        ${v.settings.buzzers && !who ? qmButtons(v.players.filter((p) => !cur.wrong.includes(p.id)).map((p) => [`buzz:${p.id}`, `🔔 ${esc(p.name)}`, 'buzzer-pick'])) : ''}
        ${qmButtons([...(who ? [['correct', '✓ Correct', 'go'], ['wrong', '✗ Wrong', 'stop']] : []), ...(cur.buzzed ? [['clearBuzz', 'Clear buzz']] : []), ['reveal', 'Nobody — reveal']])}`;
      break;
    }
    case 'answer':
      body = `<p class="qcat">${esc(cur.category)}</p><p class="qanswer">${esc(cur.answer)}</p>${qmButtons([['continue', 'Back to board', 'go']])}`;
      break;
    case 'finalPick': {
      const fp = v.finalPick;
      body = `<p class="qcat">${esc(v.finalName)} · option ${fp.idx + 1} of ${fp.count}${fp.used ? ' · <span class="used">already used</span>' : ''}</p>
        <p class="qcat">${esc(fp.category)}</p><p class="qclue">${esc(fp.clue)}</p><p class="qanswer">${esc(fp.answer)}</p>
        <p class="small">Only you can see this. Players see the category once you choose.</p>
        ${qmButtons([['finalPrev', '◀ Previous'], ['finalNext', 'Next ▶'], ['finalChoose', 'Use this one', 'go']])}`;
      break;
    }
    case 'finalWager':
    case 'finalClue': {
      const f = v.final;
      const rows = v.settings.buzzers && v.phase === 'finalWager'
        // Real buzzers: wagers come in on paper and the quizmaster types them in.
        ? f.eligible.map((id) => {
          const max = Math.max(0, v.players.find((p) => p.id === id)?.score ?? 0);
          return `<li class="row"><span>${esc(nameOf(id))} <small>(max ${money(max)})</small></span><input type="number" inputmode="numeric" min="0" max="${max}" step="1" value="${f.wagers[id] ?? ''}" placeholder="wager" data-fwager="${esc(id)}"></li>`;
        }).join('')
        : f.eligible.map((id) => `<li>${esc(nameOf(id))}: wager ${f.wagers[id] === undefined ? '—' : money(f.wagers[id])}${v.phase === 'finalClue' && !v.settings.buzzers ? ` · “${esc(f.answers[id] || '…')}”` : ''}</li>`).join('');
      body = `<p class="qcat">${esc(v.finalName)} · ${esc(f.category)}</p><p class="qclue">${esc(f.clue)}</p><p class="qanswer">${esc(f.answer)}</p><ul>${rows}</ul>
        ${qmButtons(v.phase === 'finalWager' ? [['finalShowClue', 'Show clue', 'go']] : [['finalLock', 'Lock answers & reveal', 'go']])}`;
      break;
    }
    case 'finalReveal': {
      const e = v.final.revealed[v.final.idx];
      body = `${renderFinalReveal(v, nameOf)}<p class="qanswer">Correct: ${esc(v.final.answer)}</p>
        ${qmButtons(e && !e.judged ? [['finalRight', '✓ Correct', 'go'], ['finalWrong', '✗ Wrong', 'stop']] : [['continue', 'Next', 'go']])}`;
      break;
    }
    case 'over':
      body = standingsHtml(v);
      break;
  }

  const st = v.settings;
  const scores = `<details class="qm-scores" ${scoresOpen ? 'open' : ''}><summary>Scores &amp; settings</summary>${v.players.map((p) => `
    <div class="row"><span>${esc(p.name)}</span><input type="number" step="100" value="${p.score}" data-setscore="${esc(p.id)}"></div>`).join('')}
    <div class="qm-toggles">
      <button data-toggle="sound">${st.sound ? '🔊 Sound on' : '🔇 Sound off'}</button>
      <button data-toggle="timers">${st.timers ? '⏱ Timers on' : '⏱ Timers off'}</button>
      <button data-toggle="christmas">${st.christmas ? '🎄 Christmas on' : '🎄 Christmas off'}</button>
    </div></details>`;
  paint(`${header()}<main class="phone qm">${body}${scores}</main>`);
}

function miniRows(v) {
  const rows = Math.max(...v.board.map((c) => c.clues.length));
  let html = '';
  for (let i = 0; i < rows; i++) {
    for (let c = 0; c < v.board.length; c++) {
      const q = v.board[c].clues[i];
      html += !q ? '<div></div>' : q.used ? '<div class="tile used"></div>'
        : `<button class="tile" data-pick="${c},${i}">${q.value}${q.dailyDouble ? '★' : ''}</button>`;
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
  finalChoose: { type: 'finalChoose' },
};

// Buzz on pointerdown, not click: shaves the tap-release delay.
app.addEventListener('pointerdown', (e) => {
  const btn = e.target.closest('#buzz');
  if (!btn || buzzPending) return;
  buzzPending = true;
  btn.classList.add('pending');
  navigator.vibrate?.(60);
  send({ type: 'buzz' });
});

app.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.allin) {
    // All-in: fill in the maximum and submit the wager form.
    const form = t.closest('form');
    form.querySelector('input').value = t.dataset.allin;
    form.requestSubmit();
    return;
  }
  if (t.closest('form')) return;
  if (t.dataset.toggle) {
    send({ type: 'settings', settings: { [t.dataset.toggle]: !view.settings[t.dataset.toggle] } });
  } else if (t.dataset.pick) {
    const [c, i] = t.dataset.pick.split(',').map(Number);
    send({ type: 'pick', c, i });
  } else if (t.dataset.act?.startsWith('buzz:')) {
    send({ type: 'buzz', id: t.dataset.act.slice(5) });
  } else if (t.dataset.remove) {
    send({ type: 'removePlayer', id: t.dataset.remove });
  } else if (t.dataset.act === 'finalPrev' || t.dataset.act === 'finalNext') {
    send({ type: 'finalBrowse', idx: view.finalPick.idx + (t.dataset.act === 'finalNext' ? 1 : -1) });
  } else if (ACT[t.dataset.act]) {
    send(ACT[t.dataset.act]);
  }
});

// Final answers save as you type, so the clock running out never loses them.
let draftTimer = null;
app.addEventListener('input', (e) => {
  if (!e.target.closest('[data-form="finalAnswer"]')) return;
  myFinalAnswer = e.target.value;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => send({ type: 'finalAnswer', text: myFinalAnswer }), 300);
});

app.addEventListener('toggle', (e) => {
  if (e.target.matches('.qm-scores')) scoresOpen = e.target.open;
}, true);

app.addEventListener('change', (e) => {
  if (e.target.id === 'chooser') send({ type: 'setChooser', id: e.target.value });
  if (e.target.dataset.fwager) {
    const n = Number(e.target.value);
    if (Number.isInteger(n)) send({ type: 'finalWager', id: e.target.dataset.fwager, amount: n });
  }
  if (e.target.dataset.setscore) {
    const n = Number(e.target.value);
    if (Number.isInteger(n)) send({ type: 'setScore', id: e.target.dataset.setscore, score: n });
  }
});

app.addEventListener('submit', (e) => {
  const form = e.target.closest('[data-form]');
  if (!form) return;
  e.preventDefault();
  const kind = form.dataset.form;
  if (kind === 'addPlayer') {
    const input = form.querySelector('input');
    send({ type: 'addPlayer', name: input.value });
    input.value = '';
    return;
  }
  if (kind === 'finalAnswer') {
    myFinalAnswer = form.querySelector('textarea').value;
    send({ type: 'finalAnswer', text: myFinalAnswer });
    form.querySelector('.saved').textContent = `✓ Locked in: “${myFinalAnswer}” (you can still change it until time's up)`;
    return;
  }
  const amount = Number(form.querySelector('input').value);
  if (!Number.isInteger(amount)) return;
  send({ type: kind === 'final' ? 'finalWager' : 'wager', amount });
});

/* ---------------- boot ---------------- */

session = JSON.parse(sessionStorage.getItem(SESSION) || 'null');
if (session) connect();
else renderJoin();
