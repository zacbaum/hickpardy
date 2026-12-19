/** Small rendering helpers shared by the host and phone screens. */

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Dollar amounts: $1,200 / −$400. */
export const money = (n) => `${n < 0 ? '−' : ''}$${Math.abs(n).toLocaleString('en-US')}`;

export function standingsHtml(v, hat = '') {
  const sorted = [...v.players].sort((a, b) => b.score - a.score);
  return `<ol class="standings">${sorted.map((p, i) => `
    <li class="${i === 0 ? 'winner' : ''}">${i === 0 ? hat : ''}<span>${i === 0 ? '🏆 ' : ''}${esc(p.name)}</span><b>${money(p.score)}</b></li>`).join('')}</ol>`;
}

/**
 * Countdown bar in a persistent element (outside the re-rendered page so
 * re-renders don't restart it). `timer` is { id, kind, ms, remaining }.
 */
export function updateTimerBar(el, timer) {
  if (!el) return;
  if (!timer) {
    el.dataset.id = '';
    el.className = '';
    el.innerHTML = '';
    return;
  }
  if (el.dataset.id === String(timer.id)) return;
  el.dataset.id = String(timer.id);
  el.className = `on ${timer.kind}`;
  el.innerHTML = '<div class="bar"></div>';
  const bar = el.firstChild;
  bar.style.animationDuration = `${timer.ms}ms`;
  bar.style.animationDelay = `${-(timer.ms - timer.remaining)}ms`;
}

/** The final round reveal: the current player's answer, then their wager once judged. */
export function renderFinalReveal(v, nameOf) {
  const e = v.final.revealed[v.final.idx];
  if (!e) return '';
  const result = e.judged
    ? `<p class="wager ${e.correct ? 'right' : 'wrong'}">${e.correct ? '✓' : '✗'} Wagered ${money(e.wager)}</p>`
    : '<p class="wager">…</p>';
  return `<div class="clue"><p class="sub">${esc(v.finalName)} · ${v.final.idx + 1} of ${v.final.order.length}</p>
    <p class="text">${esc(nameOf(e.id))}</p>
    <p class="answer">${v.settings?.buzzers ? '📝 Show us your answer!' : esc(e.answer) || '<em>(no answer)</em>'}</p>${result}</div>`;
}
