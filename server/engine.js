// Motore delle regole: stato puro + comandi. Nessun I/O.
const G = require('./graph');

const COLORS = ['blu', 'giallo', 'marrone', 'rosso', 'verde'];
const NIGHT = { // dotazione per notte
  1: { carriage: 3, lantern: 2, women: 8, marked: 5 },
  2: { carriage: 2, lantern: 2, women: 7, marked: 4 },
  3: { carriage: 2, lantern: 1, women: 6, marked: 3 },
  4: { carriage: 1, lantern: 1, women: 4, marked: 1 },
};
// Bilanciamento: meno poliziotti in strada = meno carrozze e lanterne per Jack.
// [notte1, notte2, notte3, notte4] per numero di poliziotti in gioco (5 = dotazione piena).
const SPECIALS = {
  5: { carriage: [3, 2, 2, 1], lantern: [2, 2, 1, 1] },
  4: { carriage: [2, 2, 1, 1], lantern: [2, 1, 1, 1] },
  3: { carriage: [2, 1, 1, 0], lantern: [1, 1, 1, 0] },
  2: { carriage: [1, 1, 0, 0], lantern: [1, 0, 0, 0] },
};
const MAX_MOVES = 15;
const MIN_PLAYERS = 3, MAX_PLAYERS = 6;
const PATROL_TOKENS = 7; // gettoni pattuglia sulla tavola: i colori in gioco + falsi

function shuffle(arr, rng) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

function createGame(mode = 'multi') {
  return { phase: 'LOBBY', mode, seats: [], log: [], version: 0, maxPlayers: MAX_PLAYERS };
}

const err = msg => ({ ok: false, error: msg });
const OK = { ok: true };
const log = (s, text) => s.log.push({ t: Date.now(), text });
// Eventi pubblici per le cutscene: mai posizioni private.
const cue = (s, kind, extra = {}) => {
  s.events = s.events || [];
  s.events.push({ id: (s.eventSeq = (s.eventSeq || 0) + 1), kind, ...extra });
  if (s.events.length > 10) s.events.shift();
};

// ---------- helpers ----------
const seatOf = (s, seatId) => s.seats.find(p => p.id === seatId);
const jackSeat = s => s.seats.find(p => p.role === 'jack');
const ownerOf = (s, color) => s.seats.find(p => p.colors && p.colors.includes(color));
// nei testi i poliziotti si chiamano col nome di chi li gioca, non col colore
const copName = (s, color) => ownerOf(s, color)?.name || color;
const policeAt = (s, c) => COLORS.find(k => s.police && s.police[k] === c);
const movesUsed = s => (s.notebook ? s.notebook.length - 1 : 0);
const currentColor = s => s.order && s.order[s.turn];
const crimeNums = s => s.crimeScenes.map(c => c.num);

function jackFootTargets(s, from) {
  const out = [];
  for (const [d, vias] of G.footAdj.get(from)) {
    if (vias.some(v => v === null || !policeAt(s, v))) out.push(d);
  }
  return out;
}
function jackCarriageTargets(s, from) { // [mid, end], ignora i poliziotti
  const out = [];
  for (const mid of G.footAdj.get(from).keys()) {
    for (const end of G.footAdj.get(mid).keys()) if (end !== from && end !== mid) out.push([mid, end]);
  }
  return out;
}
const jackLanternTargets = (s, from) => [...G.lanternAdj.get(from)]; // attraversa un isolato: ignora i poliziotti

function jackOptions(s) {
  const left = MAX_MOVES - movesUsed(s);
  const pos = s.jackPos;
  return {
    foot: left >= 1 ? jackFootTargets(s, pos) : [],
    carriage: left >= 2 && s.specials.carriage > 0 ? jackCarriageTargets(s, pos) : [],
    lantern: left >= 1 && s.specials.lantern > 0 ? jackLanternTargets(s, pos) : [],
  };
}
const hasJackMove = o => o.foot.length + o.carriage.length + o.lantern.length > 0;

function patrolOccupied(s) { return new Set(s.patrols.map(p => p.pos).filter(Boolean)); }

function womanTargets(s, from) {
  const pats = patrolOccupied(s);
  const blockedNum = new Set(crimeNums(s));
  const occupied = new Set(s.whitePawns);
  const out = [];
  for (const [d, vias] of G.footAdj.get(from)) {
    if (occupied.has(d) || blockedNum.has(d)) continue;
    if (G.numCross.get(d).some(c => pats.has(c))) continue; // termina accanto a una pattuglia
    if (vias.some(v => v === null || !pats.has(v))) out.push(d);
  }
  return out;
}

// gettoni pattuglia: uno per colore in gioco, il resto falsi (falso1, falso2, ...)
function patrolTokens(s) {
  return [...s.active, ...Array.from({ length: PATROL_TOKENS - s.active.length }, (_, i) => `falso${i + 1}`)];
}

// Prima notte: i 7 incroci col bordo giallo. Dalla seconda: le ultime posizioni dei poliziotti
// (obbligatorie) più gli incroci gialli per i gettoni restanti.
function patrolSlots(s) {
  return s.night > 1 ? [...new Set([...s.active.map(c => s.police[c]), ...G.YELLOW])] : G.YELLOW;
}

// ---------- fasi ----------
function startNight(s, rng) {
  const n = NIGHT[s.night];
  s.phase = 'WOMEN_PLACE';
  const kit = SPECIALS[s.active.length];
  s.specials = { carriage: kit.carriage[s.night - 1], lantern: kit.lantern[s.night - 1] };
  s.notebook = null;
  s.jackPos = null;
  s.track = [];
  s.clues = [];
  s.women = [];
  s.whitePawns = [];
  s.patrols = [];
  s.hour = 1;
  s.chief = s.chiefTiles[s.night - 1];
  const i = s.active.indexOf(s.chief);
  s.order = [...s.active.slice(i), ...s.active.slice(0, i)];
  s.turn = 0;
  log(s, `Notte ${s.night}. Capo dell'indagine: ${copName(s, s.chief)}.`);
  cue(s, 'capo', { color: s.chief, night: s.night });
}

function beginHunt(s) {
  s.patrols = []; s.whitePawns = []; s.women = [];
  s.searched = {}; s.acted = {};
  if (s.night === 3) { startPoliceMove(s); return; }
  s.phase = 'HUNT_JACK';
  checkJackStuck(s);
}

function checkJackStuck(s) {
  if (s.phase === 'HUNT_JACK' && !hasJackMove(jackOptions(s))) endGame(s, 'police', 'Jack non ha più vie di fuga.', 'bloccato');
}

function startPoliceMove(s) { s.phase = 'HUNT_POLICE_MOVE'; s.turn = 0; s.searched = {}; s.acted = {}; }

function nextPoliceAction(s) {
  s.turn++;
  if (s.turn >= s.order.length) { s.phase = 'HUNT_JACK'; s.turn = 0; checkJackStuck(s); }
}

function beginGame(s, rng) {
  s.active = COLORS.filter(c => ownerOf(s, c));
  Object.assign(s, {
    night: 1, crimeScenes: [], history: [], police: null,
    // un Capo per notte tra i colori in gioco; con meno di 4 poliziotti qualcuno torna Capo
    chiefTiles: [...shuffle(s.active, rng), ...shuffle(s.active, rng), ...shuffle(s.active, rng), ...shuffle(s.active, rng)].slice(0, 4),
    phase: 'HIDEOUT',
  });
  log(s, 'La partita comincia. Jack sceglie il suo covo.');
}

// how: 'arresto' | 'tempo' | 'bloccato' | 'fuga'
function endGame(s, winner, reason, how) {
  s.phase = 'GAME_OVER';
  s.winner = winner;
  s.reason = reason;
  s.how = how;
  log(s, reason);
}

function nightWon(s) {
  log(s, `Jack è rientrato al covo. La notte ${s.night} va a Jack.`);
  s.history.push({ night: s.night, notebook: s.notebook });
  cue(s, 'rientro', { night: s.night, final: s.night === 4 });
  if (s.night === 4) { endGame(s, 'jack', 'Jack è sopravvissuto alle quattro notti.', 'fuga'); return; }
  s.night++;
  s.phase = 'NIGHT_END';
}

// ---------- comandi ----------
// ctx = { seatId, rng }
function apply(s, cmd, ctx) {
  const rng = ctx.rng || Math.random;
  const me = seatOf(s, ctx.seatId);
  if (cmd.type === 'join') return join(s, cmd, ctx);
  if (!me) return err('Non sei seduto al tavolo.');
  const isJack = me.role === 'jack';
  const isPolice = me.role === 'police';
  const ownsTurn = () => isPolice && me.colors.includes(currentColor(s));
  const phase = s.phase;
  const need = (ph, cond, who) => {
    if (phase !== ph) return 'Non è questa la fase.';
    if (!cond) return who || 'Non è il tuo turno.';
    return null;
  };
  let e;

  switch (cmd.type) {
    case 'role': {
      if (phase !== 'LOBBY') return err('La partita è già iniziata.');
      if (!['jack', 'police', null].includes(cmd.role)) return err('Ruolo sconosciuto.');
      if (cmd.role === 'jack' && jackSeat(s) && jackSeat(s) !== me) return err('Jack è già stato scelto.');
      me.role = cmd.role;
      if (cmd.role !== 'police') me.colors = [];
      else if (me.colors.length !== 1) { // la pedina si assegna da sola: il primo colore libero
        const free = COLORS.find(c => !ownerOf(s, c));
        me.colors = free ? [free] : [];
      }
      return OK;
    }
    case 'setPlayers': { // l'host sceglie quanti si gioca, da 3 a 6
      if (phase !== 'LOBBY') return err('La partita è già iniziata.');
      if (me !== s.seats[0]) return err('Solo chi ha creato la stanza sceglie il numero di giocatori.');
      const n = Number(cmd.n);
      if (!Number.isInteger(n) || n < MIN_PLAYERS || n > MAX_PLAYERS) return err(`Da ${MIN_PLAYERS} a ${MAX_PLAYERS} giocatori.`);
      if (n < s.seats.length) return err(`Al tavolo siete già in ${s.seats.length}.`);
      s.maxPlayers = n;
      return OK;
    }
    case 'pickColor': { // il poliziotto sceglie le sue pedine; un colore = un solo giocatore
      if (phase !== 'LOBBY') return err('La partita è già iniziata.');
      if (me.role !== 'police') return err('Prima scegli di essere un poliziotto.');
      if (!COLORS.includes(cmd.color)) return err('Colore sconosciuto.');
      if (me.colors.includes(cmd.color)) return OK;
      const taken = ownerOf(s, cmd.color);
      if (taken) return err(`Il poliziotto ${cmd.color} è già di ${taken.name}.`);
      me.colors = [cmd.color]; // una pedina a testa: i colori non scelti diventano pattuglie false
      return OK;
    }
    case 'start': {
      if (phase !== 'LOBBY') return err('La partita è già iniziata.');
      if (me !== s.seats[0]) return err('Solo chi ha creato la stanza può avviare.');
      const cops = s.seats.filter(p => p.role === 'police');
      if (!jackSeat(s)) return err('Serve un giocatore che interpreti Jack.');
      if (!cops.length) return err('Serve almeno un poliziotto.');
      if (s.seats.some(p => !p.role)) return err('Tutti devono scegliere un ruolo.');
      if (s.seats.length !== s.maxPlayers) return err(`Servono ${s.maxPlayers} giocatori al tavolo: ora siete ${s.seats.length}.`);
      if (cops.some(p => p.colors.length !== 1)) return err('Ogni poliziotto deve scegliere la sua pedina.');
      beginGame(s, rng);
      return OK;
    }
    case 'rematch': { // stessa stanza, partita nuova: chi è uscito perde il posto
      if (phase !== 'GAME_OVER') return err('La partita non è finita.');
      if (me !== s.seats[0]) return err('Solo chi ha creato la stanza fa ripartire la partita.');
      const seats = s.seats.filter(p => p === me || p.bot || p.connected);
      const keep = { mode: s.mode, maxPlayers: s.maxPlayers, version: s.version, eventSeq: s.eventSeq };
      for (const k of Object.keys(s)) delete s[k];
      Object.assign(s, keep, { phase: 'LOBBY', seats, log: [], events: [] });
      if (seats.length === s.maxPlayers) beginGame(s, rng);
      else log(s, 'Nuova partita: si aspettano i giocatori mancanti.');
      return OK;
    }
    case 'hideout': {
      if ((e = need('HIDEOUT', isJack))) return err(e);
      if (!G.HIDEOUTS.includes(cmd.num)) return err('Il covo non può stare su un numero rosso o in un vicolo.');
      s.hideout = cmd.num;
      log(s, 'Jack ha scelto il covo.');
      cue(s, 'covo');
      startNight(s, rng);
      return OK;
    }
    case 'placeWomen': { // tasto POSIZIONA
      if ((e = need('WOMEN_PLACE', isJack))) return err(e);
      const n = NIGHT[s.night];
      const free = G.RED.filter(r => !crimeNums(s).includes(r));
      const spots = shuffle(free, rng).slice(0, n.women);
      const marks = shuffle(spots.map((_, i) => i < n.marked), rng);
      s.women = spots.map((num, i) => ({ num, marked: marks[i] }));
      s.patrols = [];
      s.phase = 'PATROL_PLACE';
      log(s, `Jack ha posizionato ${spots.length} donne coperte. La polizia dispone le pattuglie.`);
      return OK;
    }
    case 'patrol': { // trascina un gettone pattuglia: token = colore | 'falso1' | 'falso2'
      if ((e = need('PATROL_PLACE', isPolice, 'Solo la polizia dispone le pattuglie.'))) return err(e);
      if (!patrolTokens(s).includes(cmd.token)) return err('Gettone sconosciuto.');
      if (COLORS.includes(cmd.token) && !me.colors.includes(cmd.token)) return err(`Il gettone ${cmd.token} lo piazza solo il suo poliziotto.`);
      if (cmd.pos !== null && !patrolSlots(s).includes(cmd.pos)) return err(s.night > 1 ? 'Le pattuglie vanno sugli incroci gialli o sulle ultime posizioni dei poliziotti.' : 'La prima notte le pattuglie vanno sugli incroci gialli.');
      const there = cmd.pos !== null && s.patrols.find(p => p.pos === cmd.pos && p.token !== cmd.token);
      if (there) return err('Su questo incrocio c\'è già un altro gettone pattuglia.');
      s.patrols = s.patrols.filter(p => p.token !== cmd.token);
      if (cmd.pos !== null) s.patrols.push({ token: cmd.token, pos: cmd.pos, revealed: false });
      return OK;
    }
    case 'confirmPatrols': {
      if ((e = need('PATROL_PLACE', isPolice, 'Solo la polizia dispone le pattuglie.'))) return err(e);
      if (s.patrols.length !== PATROL_TOKENS) return err(`Servono tutti e ${PATROL_TOKENS} i gettoni pattuglia sulla tavola.`);
      if (s.night > 1) {
        const pol = s.active.map(c => s.police[c]);
        if (!pol.every(p => s.patrols.some(t => t.pos === p))) return err("Ogni ultima posizione dei poliziotti deve avere un gettone.");
      }
      s.phase = 'WOMEN_REVEAL';
      log(s, 'Pattuglie schierate. Jack può rivelare le donne.');
      return OK;
    }
    case 'revealWomen': { // tasto RIVELA
      if ((e = need('WOMEN_REVEAL', isJack))) return err(e);
      s.whitePawns = s.women.filter(w => w.marked).map(w => w.num);
      s.revealedWomen = s.women.map(w => ({ num: w.num, marked: w.marked }));
      s.women = [];
      s.hour = 1;
      s.phase = 'CRIME';
      log(s, `Rivelate ${s.whitePawns.length} potenziali vittime. Ora del delitto: I.`);
      return OK;
    }
    case 'wait': {
      if ((e = need('CRIME', isJack))) return err(e);
      if (s.hour >= 5) return err("All'ora V Jack deve colpire.");
      s.hour++;
      s.movedWomen = [];
      s.phase = 'WOMEN_MOVE';
      log(s, `Jack attende. Ora ${'I II III IV V'.split(' ')[s.hour - 1]}: la polizia sposta le pedine bianche.`);
      maybeEndWomenMove(s);
      return OK;
    }
    case 'moveWoman': {
      if ((e = need('WOMEN_MOVE', isPolice, 'Le pedine bianche le muove la polizia.'))) return err(e);
      if (!s.whitePawns.includes(cmd.from) || s.movedWomen.includes(cmd.from)) return err('Questa pedina si è già mossa.');
      if (!womanTargets(s, cmd.from).includes(cmd.to)) return err('Destinazione vietata: occupata, accanto a una pattuglia, oltre una pattuglia o su una scena del crimine.');
      s.whitePawns = s.whitePawns.map(w => (w === cmd.from ? cmd.to : w));
      s.movedWomen.push(cmd.to);
      maybeEndWomenMove(s);
      return OK;
    }
    case 'peekPatrol': {
      if ((e = need('PATROL_PEEK', isJack))) return err(e);
      if (cmd.pos !== null) {
        const p = s.patrols.find(t => t.pos === cmd.pos && !t.revealed);
        if (!p) return err('Nessuna pattuglia coperta lì.');
        p.revealed = true;
        log(s, `Jack scopre la pattuglia in ${cmd.pos}: ${p.token.startsWith('falso') ? 'falsa' : 'vera (' + copName(s, p.token) + ')'}.`);
      }
      s.phase = 'CRIME';
      return OK;
    }
    case 'kill': {
      if ((e = need('CRIME', isJack))) return err(e);
      const t = cmd.targets || [];
      const need2 = s.night === 3 ? 2 : 1;
      if (t.length !== need2 || new Set(t).size !== need2 || !t.every(x => s.whitePawns.includes(x)))
        return err(need2 === 2 ? 'La terza notte servono due vittime diverse.' : 'Scegli una pedina bianca.');
      t.forEach(num => s.crimeScenes.push({ num, night: s.night }));
      s.notebook = [...t];
      s.jackPos = t[t.length - 1];
      s.track = t.length === 2 ? ['delitto'] : [];
      s.police = s.police || {};
      for (const p of s.patrols) if (COLORS.includes(p.token)) s.police[p.token] = p.pos;
      log(s, `Delitto! Scena del crimine in ${t.join(' e ')}. Comincia la caccia.`);
      cue(s, 'omicidio', { nums: t });
      beginHunt(s);
      return OK;
    }
    case 'jackMove': {
      if ((e = need('HUNT_JACK', isJack))) return err(e);
      const o = jackOptions(s);
      const p = cmd.path || [];
      let cost;
      if (cmd.mode === 'foot') {
        if (p.length !== 1 || !o.foot.includes(p[0])) return err('Destinazione non raggiungibile a piedi (strada bloccata o non adiacente).');
        cost = 1;
      } else if (cmd.mode === 'carriage') {
        if (p.length !== 2 || !o.carriage.some(([a, b]) => a === p[0] && b === p[1])) return err('Percorso in carrozza non valido.');
        s.specials.carriage--; cost = 2;
      } else if (cmd.mode === 'lantern') {
        if (p.length !== 1 || !o.lantern.includes(p[0])) return err('Con la lanterna puoi solo attraversare un isolato fino a un numero sul suo perimetro.');
        s.specials.lantern--; cost = 1;
      } else return err('Movimento sconosciuto.');
      s.notebook.push(...p);
      s.jackPos = p[p.length - 1];
      for (let i = 0; i < cost; i++) s.track.push(cmd.mode === 'foot' ? 'mossa' : cmd.mode);
      log(s, cmd.mode === 'foot' ? 'Jack si muove.' : cmd.mode === 'carriage' ? 'Jack prende la carrozza.' : 'Jack accende la lanterna e attraversa un isolato.');
      if (cmd.mode !== 'foot') cue(s, cmd.mode === 'carriage' ? 'carrozza' : 'lanterna');
      if (cmd.mode === 'foot' && s.jackPos === s.hideout) { nightWon(s); return OK; }
      if (movesUsed(s) >= MAX_MOVES) { endGame(s, 'police', 'Jack non è rientrato al covo in tempo.', 'tempo'); return OK; }
      startPoliceMove(s);
      return OK;
    }
    case 'policeMove': { // to = incrocio di arrivo (uguale alla posizione per restare fermo)
      if ((e = need('HUNT_POLICE_MOVE', ownsTurn()))) return err(e);
      const c = currentColor(s);
      const reach = G.crossWithin(s.police[c], 2);
      if (!reach.has(cmd.to)) return err('Destinazione fuori portata: massimo due incroci.');
      const other = policeAt(s, cmd.to);
      if (other && other !== c) return err('Incrocio già occupato da un altro poliziotto.');
      s.police[c] = cmd.to;
      s.turn++;
      if (s.turn >= s.order.length) { s.phase = 'HUNT_POLICE_ACT'; s.turn = 0; }
      return OK;
    }
    case 'investigate': { // il poliziotto preme INVESTIGARE: solo la cutscene, una volta per turno
      if ((e = need('HUNT_POLICE_ACT', ownsTurn()))) return err(e);
      const c = currentColor(s);
      if (s.acted[c] || s.announced === `${s.turn}:${c}:${movesUsed(s)}`) return OK;
      s.announced = `${s.turn}:${c}:${movesUsed(s)}`;
      cue(s, 'investiga', { color: c });
      return OK;
    }
    case 'search': {
      if ((e = need('HUNT_POLICE_ACT', ownsTurn()))) return err(e);
      const c = currentColor(s);
      if (s.acted[c] === 'arrest') return err('Questo poliziotto ha già tentato un arresto.');
      if (!G.crossSees.get(s.police[c]).has(cmd.num)) return err('Puoi indagare solo sui numeri della tua strada.');
      const done = s.searched[c] || (s.searched[c] = []);
      if (done.includes(cmd.num) || s.clues.includes(cmd.num)) return err('Numero già controllato.');
      s.acted[c] = 'search';
      done.push(cmd.num);
      const hit = s.notebook.includes(cmd.num);
      if (hit) {
        s.clues.push(cmd.num);
        log(s, `${copName(s, c)} cerca in ${cmd.num}: INDIZIO!`);
        cue(s, 'indizio', { num: cmd.num, color: c });
        nextPoliceAction(s);
      } else {
        log(s, `${copName(s, c)} cerca in ${cmd.num}: niente.`);
        const left = [...G.crossSees.get(s.police[c])].filter(n => !done.includes(n) && !s.clues.includes(n));
        if (!left.length) nextPoliceAction(s);
      }
      return OK;
    }
    case 'arrest': {
      if ((e = need('HUNT_POLICE_ACT', ownsTurn()))) return err(e);
      const c = currentColor(s);
      if (s.acted[c]) return err('Questo poliziotto ha già scelto di cercare indizi.');
      if (!G.crossSees.get(s.police[c]).has(cmd.num)) return err('Puoi arrestare solo sui numeri della tua strada.');
      const caught = s.jackPos === cmd.num;
      cue(s, 'arresto', { num: cmd.num, color: c, success: caught });
      if (caught) { endGame(s, 'police', `${copName(s, c)} ha arrestato Jack in ${cmd.num}!`, 'arresto'); return OK; }
      log(s, `${copName(s, c)} tenta l'arresto in ${cmd.num}: a vuoto.`);
      nextPoliceAction(s);
      return OK;
    }
    case 'endAction': {
      if ((e = need('HUNT_POLICE_ACT', ownsTurn()))) return err(e);
      nextPoliceAction(s);
      return OK;
    }
    case 'nextNight': {
      if (phase !== 'NIGHT_END') return err('Non è questa la fase.');
      startNight(s, rng);
      return OK;
    }
    default:
      return err('Comando sconosciuto.');
  }
}

function maybeEndWomenMove(s) {
  // la fase finisce quando ogni pedina si è mossa o non ha mosse legali
  const pending = s.whitePawns.filter(w => !s.movedWomen.includes(w) && womanTargets(s, w).length);
  if (!pending.length) {
    s.phase = s.patrols.some(p => !p.revealed) ? 'PATROL_PEEK' : 'CRIME';
  }
}

function join(s, cmd, ctx) {
  if (seatOf(s, ctx.seatId)) return OK;
  if (s.phase !== 'LOBBY') return err('La partita è già iniziata.');
  if (s.seats.length >= (s.maxPlayers || MAX_PLAYERS)) return err(`Il tavolo è pieno (${s.maxPlayers || MAX_PLAYERS} giocatori).`);
  const name = String(cmd.name || '').trim().slice(0, 20);
  if (!name) return err('Scegli un nome.');
  s.seats.push({ id: ctx.seatId, name, role: null, colors: [], ...(ctx.bot ? { bot: true } : {}) });
  return OK;
}

// ---------- vista per ruolo: l'unico punto da cui escono i dati ----------
function view(s, seatId) {
  const me = seatOf(s, seatId);
  const over = s.phase === 'GAME_OVER';
  const isJack = me && me.role === 'jack';
  const isPolice = me && me.role === 'police';
  const seeAll = over;
  const v = {
    phase: s.phase,
    version: s.version,
    me: me ? { id: me.id, name: me.name, role: me.role, colors: me.colors } : null,
    mode: s.mode || 'multi',
    seats: s.seats.map(p => ({ id: p.id, name: p.name, role: p.role, colors: p.colors, connected: !!p.connected, bot: !!p.bot })),
    host: s.seats[0] && s.seats[0].id,
    maxPlayers: s.maxPlayers || MAX_PLAYERS, minPlayers: MIN_PLAYERS,
    log: s.log.slice(-60).map(l => l.text),
    events: s.events || [],
  };
  if (s.phase === 'LOBBY') return v;
  Object.assign(v, {
    night: s.night, hour: s.hour, chief: s.chief, order: s.order,
    turnColor: ['HUNT_POLICE_MOVE', 'HUNT_POLICE_ACT'].includes(s.phase) ? currentColor(s) : null,
    police: s.police, crimeScenes: s.crimeScenes, clues: s.clues || [],
    track: s.track || [], movesUsed: movesUsed(s), specials: s.specials,
    womenFaceDown: (s.women || []).map(w => w.num),
    whitePawns: s.whitePawns || [],
    movedWomen: s.phase === 'WOMEN_MOVE' ? s.movedWomen : [],
    revealedWomen: s.phase === 'CRIME' || s.phase === 'WOMEN_MOVE' || s.phase === 'PATROL_PEEK' ? s.revealedWomen : null,
    patrols: (s.patrols || []).map(p => (isPolice || p.revealed || seeAll ? p : { token: null, pos: p.pos, revealed: false })),
    patrolSlots: s.phase === 'PATROL_PLACE' ? patrolSlots(s) : null,
    active: s.active,
    searched: s.searched || {}, acted: s.acted || {},
    winner: s.winner || null, reason: s.reason || null, how: s.how || null,
  });
  if (isJack || seeAll) {
    Object.assign(v, { hideout: s.hideout, jackPos: s.jackPos, notebook: s.notebook, history: s.history });
  }
  v.legal = legal(s, me);
  return v;
}

// Bersagli validi per chi guarda, così il client evidenzia senza conoscere le regole.
function legal(s, me) {
  if (!me) return {};
  const L = {};
  const isJack = me.role === 'jack', isPolice = me.role === 'police';
  const mine = isPolice && me.colors.includes(currentColor(s));
  switch (s.phase) {
    case 'HIDEOUT': if (isJack) L.hideout = G.HIDEOUTS; break;
    case 'WOMEN_PLACE': if (isJack) L.placeWomen = true; break;
    case 'PATROL_PLACE': if (isPolice) {
      L.patrol = patrolSlots(s);
      L.patrolTokens = patrolTokens(s).filter(t => !COLORS.includes(t) || me.colors.includes(t)); // i tuoi + i falsi
      L.patrolCover = s.night > 1 ? s.active.map(c => s.police[c]) : []; // posizioni da coprire
    } break;
    case 'WOMEN_REVEAL': if (isJack) L.revealWomen = true; break;
    case 'CRIME': if (isJack) { L.kill = s.whitePawns; L.killCount = s.night === 3 ? 2 : 1; L.wait = s.hour < 5; } break;
    case 'WOMEN_MOVE': if (isPolice) {
      L.moveWoman = Object.fromEntries(s.whitePawns.filter(w => !s.movedWomen.includes(w)).map(w => [w, womanTargets(s, w)]));
    } break;
    case 'PATROL_PEEK': if (isJack) L.peek = s.patrols.filter(p => !p.revealed).map(p => p.pos); break;
    case 'HUNT_JACK': if (isJack) L.jack = jackOptions(s); break;
    case 'HUNT_POLICE_MOVE': if (mine) {
      const c = currentColor(s);
      L.policeMove = { color: c, to: [...G.crossWithin(s.police[c], 2).keys()].filter(x => { const o = policeAt(s, x); return !o || o === c; }) };
    } break;
    case 'HUNT_POLICE_ACT': if (mine) {
      const c = currentColor(s);
      const done = s.searched[c] || [];
      L.investigate = {
        color: c, from: s.police[c],
        search: s.acted[c] === 'arrest' ? [] : [...G.crossSees.get(s.police[c])].filter(n => !done.includes(n) && !s.clues.includes(n)),
        arrest: s.acted[c] ? [] : [...G.crossSees.get(s.police[c])],
      };
    } break;
    case 'NIGHT_END': L.nextNight = true; break;
    case 'GAME_OVER': if (me === s.seats[0]) L.rematch = true; break;
  }
  return L;
}

module.exports = { createGame, apply, view, COLORS, NIGHT, SPECIALS, MAX_MOVES, _internal: { jackOptions, womanTargets, patrolSlots, patrolTokens } };
