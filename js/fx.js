/** Visual effects: Christmas snow / hats / lights, and winner confetti. */

/** A Santa hat (original drawing) to perch on things. */
export const SANTA_HAT = `<svg class="santa-hat" viewBox="0 0 100 80" aria-hidden="true">
  <path d="M14 62 C 22 30, 48 6, 74 12 C 88 15, 94 30, 90 46 C 84 34, 74 28, 64 30 C 70 40, 74 52, 76 62 Z" fill="#d42020"/>
  <path d="M30 40 C 40 26, 56 18, 70 20" stroke="#ff5a5a" stroke-width="4" fill="none" stroke-linecap="round" opacity=".6"/>
  <rect x="8" y="58" width="74" height="18" rx="9" fill="#fff"/>
  <circle cx="90" cy="48" r="9" fill="#fff"/>
</svg>`;

/** A row of twinkling coloured bulbs. */
export function lightsHtml(n = 24) {
  const colors = ['#ff3b3b', '#2ee66b', '#ffd23b', '#3bb5ff', '#ff7bf0'];
  return `<div class="xmas-lights" aria-hidden="true">${Array.from({ length: n }, (_, i) =>
    `<span style="--c:${colors[i % colors.length]};--d:${(i % 5) * 0.3}s"></span>`).join('')}</div>`;
}

let snow = null;

/** Turn falling snow on or off (a full-screen canvas that ignores clicks). */
export function setSnow(on) {
  if (!on) {
    snow?.stop();
    snow = null;
    return;
  }
  if (snow) return;
  const c = document.createElement('canvas');
  c.className = 'fx-canvas snow';
  document.body.appendChild(c);
  const g = c.getContext('2d');
  let flakes = [];
  let raf = 0;
  const resize = () => {
    c.width = innerWidth;
    c.height = innerHeight;
    const n = Math.round((c.width * c.height) / 9000);
    flakes = Array.from({ length: Math.min(n, 260) }, () => ({
      x: Math.random() * c.width, y: Math.random() * c.height,
      r: 1 + Math.random() * 3, s: 0.4 + Math.random() * 1.2, w: Math.random() * Math.PI * 2,
    }));
  };
  const tick = () => {
    g.clearRect(0, 0, c.width, c.height);
    g.fillStyle = 'rgba(255,255,255,.85)';
    for (const f of flakes) {
      f.y += f.s;
      f.w += 0.01;
      f.x += Math.sin(f.w) * 0.5;
      if (f.y > c.height + 5) { f.y = -5; f.x = Math.random() * c.width; }
      g.beginPath();
      g.arc(f.x, f.y, f.r, 0, Math.PI * 2);
      g.fill();
    }
    raf = requestAnimationFrame(tick);
  };
  resize();
  addEventListener('resize', resize);
  tick();
  snow = { stop() { cancelAnimationFrame(raf); removeEventListener('resize', resize); c.remove(); } };
}

/** A few seconds of falling confetti for the winner. */
export function confetti(ms = 6000) {
  const c = document.createElement('canvas');
  c.className = 'fx-canvas';
  c.width = innerWidth;
  c.height = innerHeight;
  document.body.appendChild(c);
  const g = c.getContext('2d');
  const colors = ['#ffcc33', '#ffffff', '#ff4d4d', '#4dd2ff', '#5cff8a'];
  const bits = Array.from({ length: 180 }, () => ({
    x: Math.random() * c.width, y: -Math.random() * c.height, vx: (Math.random() - 0.5) * 2,
    vy: 2 + Math.random() * 3, a: Math.random() * 6, va: (Math.random() - 0.5) * 0.3,
    col: colors[Math.floor(Math.random() * colors.length)], w: 6 + Math.random() * 6,
  }));
  const end = performance.now() + ms;
  const tick = (t) => {
    g.clearRect(0, 0, c.width, c.height);
    for (const b of bits) {
      b.x += b.vx; b.y += b.vy; b.a += b.va;
      if (b.y > c.height && t < end - 1500) b.y = -10;
      g.save();
      g.translate(b.x, b.y);
      g.rotate(b.a);
      g.fillStyle = b.col;
      g.fillRect(-b.w / 2, -b.w / 4, b.w, b.w / 2);
      g.restore();
    }
    if (t < end) requestAnimationFrame(tick);
    else c.remove();
  };
  requestAnimationFrame(tick);
}
