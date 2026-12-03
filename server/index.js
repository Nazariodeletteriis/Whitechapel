// Server autorevole: stanze, posti, comandi, viste per ruolo.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const { createServer } = require('http');
const { Server } = require('socket.io');
const E = require('./engine');
const B = require('./bot');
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
  alleyMid: [...G.alleyMid],
  crossSees: Object.fromEntries([...G.crossSees].map(([k, v]) => [k, [...v]])),
}));
const http = createServer(app);
const io = new Server(http);

// rooms: code -> { game, tokens: {seatToken: seatId}, seen: {seatId: [cmdId...]} }
const rooms = new Map();
try {
  for (const [code, r] of Object.entries(JSON.parse(fs.readFileSync(SAVE, 'utf8')))) { rooms.set(code, r); setImmediate(() => runBots(code)); }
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
    if (s) s.emit('state', r.dev ? { ...E.view(r.game, s.data.seatId), dev: devSeats(r) } : E.view(r.game, s.data.seatId));
  }
}

// Modalità sviluppatore: una sola persona siede a tutti i posti e passa dall'uno all'altro.
// "turn" = quel posto ha qualcosa da fare adesso.
function devSeats(r) {
  return r.game.seats.map(p => ({
    id: p.id, name: p.name, role: p.role, colors: p.colors,
    turn: Object.keys(E.view(r.game, p.id).legal || {}).length > 0,
  }));
}

// ---------- giocatori automatici ----------
// Un bot agisce dopo una pausa, mai durante una cutscene di un umano (il client segnala 'busy').
const BOT_NAMES = { jack: ['Jack'], police: ['Ispettore Abberline', 'Sergente Thick', 'Ispettore Reid', 'Ispettore Chandler', 'Sergente Godley'] };
const BOT_MS = 900, BOT_QUICK_MS = 350, BUSY_MAX_MS = 30000;
const botTimers = new Map();
function roomBusy(code) {
  const socks = io.sockets.adapter.rooms.get(code) || new Set();
  return [...socks].some(sid => { const b = io.sockets.sockets.get(sid)?.data.busySince; return b && Date.now() - b < BUSY_MAX_MS; });
}
function botViews(r) { return r.game.seats.filter(p => p.bot).map(p => ({ seatId: p.id, view: E.view(r.game, p.id) })); }
function observe(r) { // la memoria della polizia bot vede solo ciò che vede un poliziotto bot
  const cop = r.game.seats.find(p => p.bot && p.role === 'police');
  if (cop) B.observe(E.view(r.game, cop.id), r.mem || (r.mem = {}));
}
function runBots(code) {
  const r = rooms.get(code);
  if (!r || botTimers.has(code) || !r.game.seats.some(p => p.bot)) return;
  observe(r);
  const step = B.next(botViews(r), r.mem || (r.mem = {}));
  if (!step) return;
  const quick = step.cmd.type === 'patrol' || step.cmd.type === 'search';
  botTimers.set(code, setTimeout(function tick() {
    botTimers.delete(code);
    if (!rooms.has(code)) return;
    if (roomBusy(code)) { botTimers.set(code, setTimeout(tick, 400)); return; }
    const now = B.next(botViews(r), r.mem); // lo stato può essere cambiato durante l'attesa
    if (!now) return;
    let res = E.apply(r.game, now.cmd, { seatId: now.seatId });
    if (!res.ok) {
      console.error('bot rifiutato', now.cmd, res.error);
      const fb = B.fallback(E.view(r.game, now.seatId));
      res = fb ? E.apply(r.game, fb, { seatId: now.seatId }) : res;
      if (!res.ok) { console.error('bot fermo in', r.game.phase); return; }
    }
    changed(code);
  }, quick ? BOT_QUICK_MS : BOT_MS));
}
function changed(code) {
  rooms.get(code).game.version++;
  persist();
  broadcast(code);
  runBots(code);
}

function attach(socket, code, seatId) {
  socket.data = { code, seatId };
  socket.join(code);
  broadcast(code);
}

io.on('connection', socket => {
  // create: { name, mode: 'solo' | 'multi', role: 'jack' | 'police', n: 3..6 }  (/?dev: { name, dev })
  socket.on('create', ({ name, dev, mode, role, n } = {}, ack = () => {}) => {
    const code = newCode();
    const solo = !dev && mode === 'solo';
    const r = { game: E.createGame(solo ? 'solo' : 'multi'), tokens: {}, seen: {}, dev: !!dev };
    const g = r.game;
    const seatId = rid(4), token = rid(16);
    const must = res => { if (!res.ok) throw new Error(res.error); };
    try {
      must(E.apply(g, { type: 'join', name }, { seatId }));
      if (!dev) {
        if (!['jack', 'police'].includes(role)) throw new Error('Scegli Jack o la polizia.');
        must(E.apply(g, { type: 'setPlayers', n }, { seatId }));
        must(E.apply(g, { type: 'role', role }, { seatId }));
      }
      if (solo) { // i posti restanti vanno ai bot, poi si parte
        const names = { jack: [...BOT_NAMES.jack], police: [...BOT_NAMES.police] };
        while (g.seats.length < g.maxPlayers) {
          const want = g.seats.some(p => p.role === 'jack') ? 'police' : 'jack';
          const id = rid(4);
          must(E.apply(g, { type: 'join', name: names[want].shift() }, { seatId: id, bot: true }));
          must(E.apply(g, { type: 'role', role: want }, { seatId: id }));
        }
        must(E.apply(g, { type: 'start' }, { seatId }));
      }
    } catch (e) { return ack({ ok: false, error: e.message }); }
    r.tokens[token] = seatId;
    rooms.set(code, r);
    persist();
    attach(socket, code, seatId);
    runBots(code);
    ack({ ok: true, code, token });
  });

  socket.on('join', ({ code, name, token } = {}, ack = () => {}) => {
    code = String(code || '').toUpperCase().trim();
    const r = rooms.get(code);
    if (!r) return ack({ ok: false, error: 'Stanza inesistente.' });
    if (token && r.tokens[token]) {
      if (r.game.seats.some(p => p.id === r.tokens[token])) { attach(socket, code, r.tokens[token]); return ack({ ok: true, code, token }); }
      delete r.tokens[token]; // il posto è stato liberato (era uscito prima di "Gioca ancora")
      if (!name) return ack({ ok: false, error: 'Il tuo posto non c\'è più: rientra con il tuo nome.' });
    }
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
      changed(code);
    }
    ack(res);
  });

  socket.on('dev', ({ action, seatId } = {}, ack = () => {}) => {
    const { code } = socket.data || {};
    const r = rooms.get(code);
    if (!r?.dev) return ack({ ok: false, error: 'Non è una stanza sviluppatore.' });
    const g = r.game;
    if (action === 'switch') {
      if (!g.seats.some(p => p.id === seatId)) return ack({ ok: false, error: 'Posto inesistente.' });
      socket.data.seatId = seatId;
    } else if (action === 'fill') { // riempie i posti liberi con agenti finti e assegna ruoli e pedine
      if (g.phase !== 'LOBBY') return ack({ ok: false, error: 'La partita è già iniziata.' });
      while (g.seats.length < g.maxPlayers) E.apply(g, { type: 'join', name: `Agente ${g.seats.length}` }, { seatId: rid(4) });
      for (const p of g.seats) {
        if (!p.role) E.apply(g, { type: 'role', role: g.seats.some(q => q.role === 'jack') ? 'police' : 'jack' }, { seatId: p.id });
        if (p.role === 'police' && p.colors.length !== 1) {
          const free = E.COLORS.find(c => !g.seats.some(q => q.colors.includes(c)));
          E.apply(g, { type: 'pickColor', color: free }, { seatId: p.id });
        }
      }
      g.version++;
      persist();
    } else return ack({ ok: false, error: 'Azione sconosciuta.' });
    broadcast(code);
    ack({ ok: true });
  });

  // il client avvisa quando sta guardando una cutscene: i bot aspettano
  socket.on('busy', on => {
    if (!socket.data) return;
    socket.data.busySince = on ? Date.now() : 0;
    if (!on && socket.data.code) runBots(socket.data.code);
  });

  socket.on('disconnect', () => { if (socket.data?.code) setTimeout(() => broadcast(socket.data.code), 50); });
});

http.listen(PORT, () => console.log(`Tavolo pronto su http://localhost:${PORT}`));
