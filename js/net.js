/**
 * Buzzer Board — PeerJS transport. The host laptop registers a peer id
 * derived from the room code; phones connect to it. Uses the free public
 * PeerJS broker for signalling, so every device needs internet access.
 *
 * Wire protocol (JSON objects):
 *   phone -> host: { t: 'hello', id, name, role: 'player' | 'qm' }
 *   phone -> host: { t: 'act', action }
 *   host -> phone: { t: 'view', view, you }   // you = your player id (players)
 */

const PREFIX = 'buzzer-board-';
const ALPHABET = 'ABCDEFGHJKLMNPRSTUVWXYZ'; // no I, O, Q

let peerLoad = null;
function loadPeer() {
  if (window.Peer) return Promise.resolve(window.Peer);
  peerLoad ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = './js/vendor/peerjs.min.js';
    s.onload = () => resolve(window.Peer);
    s.onerror = () => { peerLoad = null; reject(new Error('Could not load the networking library.')); };
    document.head.appendChild(s);
  });
  return peerLoad;
}

export function randomCode() {
  const buf = crypto.getRandomValues(new Uint8Array(4));
  return [...buf].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}

export const normalizeCode = (t) => String(t || '').toUpperCase().replace(/[^A-HJ-NPR-Z]/g, '').slice(0, 4);

/**
 * Open a room as host. Retries while the id is still held by a previous
 * session (e.g. after a laptop refresh the broker needs a few seconds to
 * release it). Calls onConnection(conn) for each phone.
 */
export async function hostRoom(code, { onConnection, onStatus }) {
  const Peer = await loadPeer();
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      const peer = await new Promise((resolve, reject) => {
        const p = new Peer(PREFIX + code);
        p.on('open', () => resolve(p));
        p.on('error', (e) => { p.destroy(); reject(e); });
      });
      peer.on('connection', onConnection);
      peer.on('error', (e) => onStatus?.(`Network error: ${e.type || e.message}`));
      peer.on('disconnected', () => { onStatus?.('Reconnecting to broker…'); peer.reconnect(); });
      return peer;
    } catch (e) {
      if (e.type !== 'unavailable-id') throw e;
      onStatus?.(`Room ${code} still held by a previous session, retrying…`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error(`Room ${code} is in use. Start a new room instead.`);
}

/**
 * Connect a phone to a room. Returns { send, close }. Calls onOpen, onData
 * (parsed message), onClose(reason). Does not retry — the caller does.
 */
export async function joinRoom(code, { onOpen, onData, onClose }) {
  const Peer = await loadPeer();
  const peer = new Peer();
  let closed = false;
  const finish = (reason) => {
    if (closed) return;
    closed = true;
    peer.destroy();
    onClose(reason);
  };
  peer.on('error', (e) => finish(e.type === 'peer-unavailable' ? `No room ${code} found.` : `Connection problem (${e.type || e.message}).`));
  peer.on('open', () => {
    const conn = peer.connect(PREFIX + code, { reliable: true });
    const timer = setTimeout(() => finish('Timed out connecting.'), 15000);
    conn.on('open', () => { clearTimeout(timer); onOpen(); });
    conn.on('data', (d) => onData(typeof d === 'string' ? JSON.parse(d) : d));
    conn.on('close', () => finish('Disconnected from host.'));
    conn.on('error', () => finish('Disconnected from host.'));
    api.send = (msg) => conn.open && conn.send(msg);
  });
  const api = { send: () => {}, close: () => finish('left') };
  return api;
}
