// Server autorevole: stanze, posti, comandi, viste per ruolo.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const E = require('./engine');
const G = require('./graph');
const mappa = require('./mappa.json');

const PORT = process.env.PORT || 3188;
const SAVE = path.join(__dirname, '..', 'data', 'rooms.json');

const app = express();
// Niente cache lunga: il browser rivalida con ETag (risposta 304, pochi byte) e vede subito
// grafiche e video aggiornati, senza riscaricarli se non sono cambiati.
app.use(express.static(path.join(__dirname, '..', 'public')));
// dati pubblici della plancia: nessuna informazione di partita
app.get('/api/board', (_req, res) => res.json({
  ...mappa,
  yellow: [], // regola della casa: nessun incrocio di partenza obbligato
  alleyMid: [...G.alleyMid],
  crossSees: Object.fromEntries([...G.crossSees].map(([k, v]) => [k, [...v]])),
}));
const http = createServer(app);
const io = new Server(http);

// rooms: code -> { game, tokens: {seatToken: seatId}, seen: {seatId: [cmdId...]} }
const rooms = new Map();
try {
  for (const [code, r] of Object.entries(JSON.parse(fs.readFileSync(SAVE, 'utf8')))) rooms.set(code, r);
  console.log(`Ripristinate ${rooms.size} stanze.`);
} catch { /* nessun salvataggio */ }

let saveTimer = null;
function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.mkdirSync(path.dirname(SAVE), { recursive: true });
    fs.writeFileSync(SAVE, JSON.stringify(Object.fromEntries(rooms)));
  }, 300);
}

const rid = n => crypto.randomBytes(n).toString('hex');
function newCode() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let c;
  do c = Array.from({ length: 5 }, () => A[crypto.randomInt(A.length)]).join(''); while (rooms.has(c));
  return c;
}

function broadcast(code) {
  const r = rooms.get(code);
  if (!r) return;
  for (const seat of r.game.seats) seat.connected = false;
  const socks = io.sockets.adapter.rooms.get(code) || new Set();
  for (const sid of socks) {
    const s = io.sockets.sockets.get(sid);
    const seat = r.game.seats.find(p => p.id === s?.data.seatId);
    if (seat) seat.connected = true;
  }
  for (const sid of socks) {
    const s = io.sockets.sockets.get(sid);
    if (s) s.emit('state', E.view(r.game, s.data.seatId));
  }
}

function attach(socket, code, seatId) {
  socket.data = { code, seatId };
  socket.join(code);
  broadcast(code);
}

io.on('connection', socket => {
  socket.on('create', ({ name } = {}, ack = () => {}) => {
    const code = newCode();
    const r = { game: E.createGame(), tokens: {}, seen: {} };
    const seatId = rid(4), token = rid(16);
    const res = E.apply(r.game, { type: 'join', name }, { seatId });
    if (!res.ok) return ack(res);
    r.tokens[token] = seatId;
    rooms.set(code, r);
    persist();
    attach(socket, code, seatId);
    ack({ ok: true, code, token });
  });

  socket.on('join', ({ code, name, token } = {}, ack = () => {}) => {
    code = String(code || '').toUpperCase().trim();
    const r = rooms.get(code);
    if (!r) return ack({ ok: false, error: 'Stanza inesistente.' });
    if (token && r.tokens[token]) { attach(socket, code, r.tokens[token]); return ack({ ok: true, code, token }); }
    const seatId = rid(4), tok = rid(16);
    const res = E.apply(r.game, { type: 'join', name }, { seatId });
    if (!res.ok) return ack(res);
    r.tokens[tok] = seatId;
    persist();
    attach(socket, code, seatId);
    ack({ ok: true, code, token: tok });
  });

  // ogni comando porta un cmdId: un reinvio (doppia scheda, riconnessione) non viene applicato due volte
  socket.on('cmd', (cmd = {}, ack = () => {}) => {
    const { code, seatId } = socket.data || {};
    const r = rooms.get(code);
    if (!r) return ack({ ok: false, error: 'Non sei in una stanza.' });
    const seen = r.seen[seatId] || (r.seen[seatId] = []);
    if (cmd.cmdId && seen.includes(cmd.cmdId)) return ack({ ok: true, duplicate: true });
    let res;
    try { res = E.apply(r.game, cmd, { seatId }); } catch (e) { console.error(e); res = { ok: false, error: 'Errore interno.' }; }
    if (res.ok) {
      if (cmd.cmdId) { seen.push(cmd.cmdId); if (seen.length > 50) seen.shift(); }
      r.game.version++;
      persist();
      broadcast(code);
    }
    ack(res);
  });

  socket.on('disconnect', () => { if (socket.data?.code) setTimeout(() => broadcast(socket.data.code), 50); });
});

http.listen(PORT, () => console.log(`Tavolo pronto su http://localhost:${PORT}`));
