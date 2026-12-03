// Giocatori automatici. Onesti per costruzione: decidono solo dalla vista del proprio posto
// (E.view) più una memoria propria, mai dallo stato completo della partita.
const G = require('./graph');

const COLORS = ['blu', 'giallo', 'marrone', 'rosso', 'verde'];
const MAX_MOVES = 15;
const MAX_CLUE_BITS = 8;
const W_DANGER = 4;   // Jack: peso del pericolo di un passo
const ARREST_MAX = 2; // polizia: si arresta con al massimo tante posizioni possibili
const pick = (arr, rng) => arr[Math.floor(rng() * arr.length)];
const minBy = (arr, f) => arr.reduce((b, x) => { const v = f(x); return v < b.v ? { x, v } : b; }, { x: undefined, v: Infinity }).x;

// ---------- distanze ----------
function bfs(start, next) {
  const d = new Map([[start, 0]]);
  let fr = [start];
  for (let k = 1; fr.length; k++) {
    const nx = [];
    for (const a of fr) for (const b of next(a)) if (!d.has(b)) { d.set(b, k); nx.push(b); }
    fr = nx;
  }
  return d;
}
const numNext = n => G.footAdj.get(n).keys();
const numDistCache = new Map();
const numDist = (a, b) => {
  if (!numDistCache.has(a)) numDistCache.set(a, bfs(a, numNext));
  return numDistCache.get(a).get(b) ?? 99;
};
const crossDistCache = new Map();
const crossDist = (a, b) => {
  if (!crossDistCache.has(a)) crossDistCache.set(a, bfs(a, x => G.crossAdj.get(x)));
  return crossDistCache.get(a).get(b) ?? 99;
};
const seers = new Map(G.NUMBERS.map(n => [n, G.CROSSINGS.filter(c => G.crossSees.get(c).has(n))]));
// passi di poliziotto da un incrocio a un incrocio che vede il numero
const crossToNum = (x, n) => Math.min(99, ...seers.get(n).map(y => crossDist(x, y)));

// ---------- polizia: dove può essere Jack ----------
// Livelli di posizioni possibili, passo per passo, con i vincoli noti alla polizia:
// gli indizi (numeri visitati) e le ricerche a vuoto (numero non visitato fino a quel momento).
function deduce(v, mem, night = v.night) {
  const start = (v.crimeScenes || []).filter(c => c.night === night).map(c => c.num);
  if (!start.length) return null;
  const steps = (v.track || []).filter(t => t !== 'delitto');
  const K = steps.length;
  const clues = (v.clues || []).filter(n => !start.includes(n)).slice(-MAX_CLUE_BITS);
  const bit = new Map(clues.map((n, i) => [n, 1 << i]));
  const full = (1 << clues.length) - 1;
  const neg = mem.neg || {};
  const solve = (useNeg, useClues) => {
    const ok = (p, t) => !useNeg || !(p in neg) || neg[p] < t;
    const mk = p => (useClues ? bit.get(p) || 0 : 0);
    const layers = [new Set(start.filter(p => ok(p, 0)).map(p => p * 512 + mk(p)))];
    for (let t = 1; t <= K; t++) {
      const out = new Set();
      const next = steps[t - 1] === 'lantern' ? (p => G.lanternAdj.get(p)) : (p => G.footAdj.get(p).keys());
      for (const st of layers[t - 1]) {
        const p = Math.floor(st / 512), m = st % 512;
        for (const q of next(p)) if (ok(q, t)) out.add(q * 512 + (m | mk(q)));
      }
      layers.push(out);
    }
    const want = useClues ? full : 0;
    let alive = new Set([...layers[K]].filter(st => st % 512 === want));
    if (!alive.size) return null;
    const now = new Set([...alive].map(st => Math.floor(st / 512)));
    const visits = new Map(); // numero -> quante volte compare su un percorso coerente
    const count = st => { const p = Math.floor(st / 512); visits.set(p, (visits.get(p) || 0) + 1); };
    alive.forEach(count);
    for (let t = K - 1; t >= 0; t--) {
      const back = new Set();
      const next = steps[t] === 'lantern' ? (p => G.lanternAdj.get(p)) : (p => G.footAdj.get(p).keys());
      for (const st of layers[t]) {
        const p = Math.floor(st / 512), m = st % 512;
        for (const q of next(p)) if (alive.has(q * 512 + (m | mk(q)))) { back.add(st); break; }
      }
      back.forEach(count);
      alive = back;
    }
    return { now, visits, K };
  };
  // se i vincoli si contraddicono (lettura sbagliata da parte nostra) si allentano, mai si blocca
  return solve(true, true) || solve(false, true) || solve(false, false);
}

// La memoria della polizia si aggiorna a ogni stato: ricerche a vuoto e covo probabile.
function observe(v, mem) {
  if (!v || v.phase === 'LOBBY') return;
  if (v.phase === 'NIGHT_END' || (v.phase === 'GAME_OVER' && v.winner === 'jack')) {
    const night = v.phase === 'NIGHT_END' ? v.night - 1 : v.night;
    if (mem.closed === night) return;
    mem.closed = night;
    const d = deduce(v, mem, night);
    if (d) { // Jack è rientrato a piedi: il covo è tra le posizioni finali possibili
      const fin = [...d.now].filter(n => G.HIDEOUTS.includes(n));
      const both = mem.hide ? fin.filter(n => mem.hide.includes(n)) : fin;
      mem.hide = both.length ? both : fin;
    }
    return;
  }
  if (mem.night !== v.night) { mem.night = v.night; mem.neg = {}; }
  const K = (v.track || []).filter(t => t !== 'delitto').length;
  for (const nums of Object.values(v.searched || {})) {
    for (const n of nums) if (!(v.clues || []).includes(n) && !(n in mem.neg)) mem.neg[n] = K;
  }
}

function policeMoveTo(v, mem, rng) {
  const { color, to } = v.legal.policeMove;
  const d = deduce(v, mem);
  const C = d ? [...d.now] : [];
  const H = mem.hide || [];
  const others = v.order.filter(c => c !== color).map(c => v.police[c]);
  const score = x => {
    let s = 0;
    for (const p of C) s += 1 / (1 + crossToNum(x, p));
    s = C.length ? (s / C.length) * 3 : 0;
    // Jack torna verso il covo: ci si mette sulla strada tra lui e il covo probabile
    if (H.length) for (const h of H) s += (1.5 / H.length) / (1 + crossToNum(x, h));
    for (const o of others) if (crossDist(x, o) <= 1) s -= 0.4;
    return -s + rng() * 0.01;
  };
  return minBy(to, score);
}

function policeAct(v, mem, rng) {
  const inv = v.legal.investigate;
  const d = deduce(v, mem);
  const C = d ? [...d.now] : [];
  const inSight = C.filter(n => inv.arrest.includes(n));
  // si tenta l'arresto solo quando le posizioni possibili sono poche e quasi tutte sotto gli occhi
  if (inSight.length && C.length <= ARREST_MAX && inSight.length >= C.length - 1) {
    return { type: 'arrest', num: pick(inSight, rng) };
  }
  const v2 = d ? d.visits : new Map();
  const scenes = new Set((v.crimeScenes || []).filter(c => c.night === v.night).map(c => c.num)); // già note
  const worth = inv.search.filter(n => v2.get(n) > 0 && !scenes.has(n));
  if (worth.length) return { type: 'search', num: minBy(worth, n => -(v2.get(n)) + rng() * 0.01) };
  return { type: 'endAction' };
}

// incroci "buoni" per una pattuglia: vicino al covo probabile, altrimenti al centro dei numeri rossi
function slotValue(x, mem) {
  const H = mem.hide;
  if (H && H.length) return H.reduce((s, h) => s + 1 / (1 + crossToNum(x, h)), 0) / H.length;
  return -G.RED.reduce((s, n) => s + crossToNum(x, n), 0) / G.RED.length;
}

function patrolStep(v, mem, rng, duty) {
  const L = v.legal;
  const placed = new Map(v.patrols.map(p => [p.token, p.pos]));
  const taken = new Set(v.patrols.map(p => p.pos));
  let free = L.patrol.filter(x => !taken.has(x));
  // le ultime posizioni dei poliziotti vanno coperte: se restano tanti gettoni quanti buchi, solo lì
  const uncovered = free.filter(x => L.patrolCover.includes(x));
  if (uncovered.length && uncovered.length >= 7 - v.patrols.length) free = uncovered;
  const mine = L.patrolTokens.find(t => COLORS.includes(t) && !placed.has(t));
  if (mine && free.length) return { type: 'patrol', token: mine, pos: minBy(free, x => -slotValue(x, mem) + rng() * 0.01) };
  if (!duty) return null;
  const fake = L.patrolTokens.find(t => !COLORS.includes(t) && !placed.has(t));
  if (fake && free.length) {
    return { type: 'patrol', token: fake, pos: uncovered.length ? uncovered[0] : pick(free, rng) };
  }
  // tutti i gettoni dei colleghi umani sono già giù solo se nessuno manca: allora si conferma
  if (v.patrols.length === 7) return { type: 'confirmPatrols' };
  return null;
}

function moveWomanStep(v) {
  const cops = (v.patrols || []).filter(p => COLORS.includes(p.token)).map(p => p.pos);
  for (const [from, tos] of Object.entries(v.legal.moveWoman)) {
    if (!tos.length) continue;
    // le donne verso le pattuglie vere: il delitto avverrà sotto gli occhi della polizia
    const to = minBy(tos, n => Math.min(99, ...cops.map(c => crossToNum(c, n))));
    return { type: 'moveWoman', from: Number(from), to };
  }
  return null;
}

// ---------- Jack ----------
// pericolo di un numero: quanti poliziotti possono arrivare (2 incroci) dove lo vedono
function danger(v, n) {
  let d = 0;
  for (const c of v.active || []) {
    const p = v.police?.[c];
    if (!p) continue;
    const k = crossToNum(p, n);
    d += k <= 2 ? 1 : k === 3 ? 0.25 : 0; // entro due incroci si muove, vede il numero e arresta
  }
  return d;
}
function patrolDanger(v, n) { // prima della caccia Jack vede solo gettoni coperti
  let d = 0;
  for (const p of v.patrols || []) {
    const w = p.revealed ? (p.token && p.token.startsWith('falso') ? 0 : 1) : 0.5;
    const k = crossToNum(p.pos, n);
    d += w * (k === 0 ? 1 : k === 1 ? 0.5 : 0);
  }
  return d;
}
// distanza dal covo a piedi con le strade che i poliziotti bloccano adesso
function blockedDist(v) {
  const pol = new Set(Object.values(v.police || {}));
  return bfs(v.hideout, n => [...G.footAdj.get(n)].filter(([, vias]) => vias.some(x => x === null || !pol.has(x))).map(([d]) => d));
}

// costo del percorso migliore fino al covo: ogni passo vale 1 più il pericolo del numero dove arriva
function riskDist(v) {
  const pol = new Set(Object.values(v.police || {}));
  const cost = new Map([[v.hideout, 0]]);
  const todo = [[0, v.hideout]];
  while (todo.length) {
    todo.sort((a, b) => a[0] - b[0]);
    const [c, n] = todo.shift();
    if (c > cost.get(n)) continue;
    for (const [d, vias] of G.footAdj.get(n)) {
      if (!vias.some(x => x === null || !pol.has(x))) continue;
      const nc = c + 1 + W_DANGER * danger(v, n);
      if (nc < (cost.get(d) ?? Infinity)) { cost.set(d, nc); todo.push([nc, d]); }
    }
  }
  return cost;
}

function victims(v) {
  return [...v.legal.kill].sort((a, b) => (numDist(a, v.hideout) + 3 * patrolDanger(v, a)) - (numDist(b, v.hideout) + 3 * patrolDanger(v, b)));
}

function jackStep(v, rng) {
  const L = v.legal;
  if (L.hideout) {
    // vicino al centro delle possibili vittime (i numeri rossi), così ogni notte il covo è a portata
    // e con molte vie d'accesso: le strade senza incroci in mezzo nessun poliziotto le può chiudere
    const avg = h => G.RED.reduce((t, r) => t + numDist(r, h), 0) / G.RED.length;
    const open = h => [...G.footAdj.get(h).values()].some(vias => vias.includes(null))
      || new Set([...G.footAdj.get(h).values()].flat()).size > 1; // un solo incrocio lo sigillerebbe
    const near = L.hideout.filter(open).sort((a, b) => avg(a) - avg(b));
    const pool = near.length ? near : [...L.hideout];
    return { type: 'hideout', num: pick(pool.slice(0, Math.ceil(pool.length / 4)), rng) };
  }
  if (L.placeWomen) return { type: 'placeWomen' };
  if (L.revealWomen) return { type: 'revealWomen' };
  if (L.peek) {
    const best = victims({ ...v, legal: { kill: v.whitePawns } })[0];
    return { type: 'peekPatrol', pos: best == null ? null : minBy(L.peek, x => crossToNum(x, best)) };
  }
  if (L.kill) {
    const order = victims(v);
    const best = order[0];
    const bad = numDist(best, v.hideout) + 3 * patrolDanger(v, best);
    if (L.wait && bad > 7 && rng() < 0.6) return { type: 'wait' };
    return { type: 'kill', targets: L.killCount === 2 ? [order[1], best] : [best] };
  }
  if (L.jack) {
    const left = MAX_MOVES - v.movesUsed;
    const dist = blockedDist(v);
    const dd = n => dist.get(n) ?? numDist(n, v.hideout) + 1; // strada chiusa ora: i poliziotti si spostano
    const risk = riskDist(v);
    if (L.jack.foot.includes(v.hideout)) return { type: 'jackMove', mode: 'foot', path: [v.hideout] };
    const opts = [
      ...L.jack.foot.map(n => ({ mode: 'foot', path: [n], end: n, cost: 1 })),
      ...L.jack.carriage.map(p => ({ mode: 'carriage', path: p, end: p[1], cost: 2 })),
      ...L.jack.lantern.map(n => ({ mode: 'lantern', path: [n], end: n, cost: 1 })),
    ];
    const spare = v.specials || {};
    const worst = Math.max(0, ...risk.values());
    const score = o => {
      const after = left - o.cost;
      const slack = after - dd(o.end);                 // mosse di margine per strade che si chiuderanno
      // una strada chiusa adesso costa sempre più di qualsiasi strada aperta
      const rc = risk.get(o.end) ?? worst + numDist(o.end, v.hideout) * 2;
      let s = rc + W_DANGER * danger(v, o.end);
      if (slack < 0) s += 1000;                        // non arriverebbe più al covo
      else if (slack < 3) s += (3 - slack) * 6;        // il margine non si consuma per prudenza
      if (o.mode !== 'foot' && o.end === v.hideout) s += 8; // al covo si entra solo a piedi
      if (o.mode === 'carriage') s += 2.5 - 0.5 * spare.carriage; // le risorse speciali si risparmiano
      if (o.mode === 'lantern') s += 2 - 0.5 * spare.lantern;
      if ((v.notebook || []).includes(o.end)) s += 0.6;
      return s + rng() * 0.3;
    };
    const o = minBy(opts, score);
    return { type: 'jackMove', mode: o.mode, path: o.path };
  }
  return null;
}

// ---------- scelta del prossimo passo ----------
// views: [{ seatId, view }] dei posti bot. Restituisce { seatId, cmd } o null.
function next(views, mem, rng = Math.random) {
  if (!views.length) return null;
  const seats = views[0].view.seats;
  const humanCop = seats.some(p => p.role === 'police' && !p.bot);
  const allBots = !seats.some(p => !p.bot);
  for (const { seatId, view: v } of views) {
    const L = v.legal || {};
    let cmd = null;
    if (v.me.role === 'jack') cmd = jackStep(v, rng);
    else if (L.policeMove) cmd = { type: 'policeMove', to: policeMoveTo(v, mem, rng) };
    else if (L.investigate) cmd = policeAct(v, mem, rng);
    else if (L.patrol) cmd = patrolStep(v, mem, rng, !humanCop);
    else if (L.moveWoman && !humanCop) cmd = moveWomanStep(v);
    if (!cmd && L.nextNight && allBots) cmd = { type: 'nextNight' };
    if (cmd) return { seatId, cmd };
  }
  return null;
}

// Rete di sicurezza: una mossa qualsiasi tra quelle legali, se la scelta ragionata viene rifiutata.
function fallback(v, rng = Math.random) {
  const L = v.legal || {};
  if (L.jack) {
    const f = L.jack.foot.length ? { mode: 'foot', path: [pick(L.jack.foot, rng)] }
      : L.jack.lantern.length ? { mode: 'lantern', path: [pick(L.jack.lantern, rng)] }
        : L.jack.carriage.length ? { mode: 'carriage', path: pick(L.jack.carriage, rng) } : null;
    return f && { type: 'jackMove', ...f };
  }
  if (L.policeMove) return { type: 'policeMove', to: v.police[L.policeMove.color] };
  if (L.investigate) return { type: 'endAction' };
  if (L.kill) return { type: 'kill', targets: L.kill.slice(0, L.killCount) };
  if (L.peek) return { type: 'peekPatrol', pos: null };
  return null;
}

module.exports = { next, observe, fallback, _internal: { deduce } };
