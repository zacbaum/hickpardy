/** Small rendering helpers shared by the host and phone screens. */

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const money = (n) => (n < 0 ? `−${Math.abs(n)}` : `${n}`);

export function standingsHtml(v) {
  const sorted = [...v.players].sort((a, b) => b.score - a.score);
  return `<ol class="standings">${sorted.map((p, i) => `
    <li class="${i === 0 ? 'winner' : ''}"><span>${i === 0 ? '🏆 ' : ''}${esc(p.name)}</span><b>${money(p.score)}</b></li>`).join('')}</ol>`;
}

/** The Final Round reveal: the current player's answer, then their wager once judged. */
export function renderFinalReveal(v, nameOf) {
  const e = v.final.revealed[v.final.idx];
  if (!e) return '';
  const result = e.judged
    ? `<p class="wager ${e.correct ? 'right' : 'wrong'}">${e.correct ? '✓' : '✗'} Wagered ${e.wager}</p>`
    : '<p class="wager">…</p>';
  return `<div class="clue"><p class="sub">Final Round · ${v.final.idx + 1} of ${v.final.order.length}</p>
    <p class="text">${esc(nameOf(e.id))}</p>
    <p class="answer">${esc(e.answer) || '<em>(no answer)</em>'}</p>${result}</div>`;
}
