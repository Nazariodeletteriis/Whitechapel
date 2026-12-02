// Grafo di gioco derivato da mappa.json.
// Numeri = interi (es. 10), incroci = stringhe (es. "I44").
const mappa = require('./mappa.json');

// 7 incroci di partenza pattuglie (bordo giallo), scelti per copertura uniforme della tavola.
const YELLOW = ['I44', 'I27', 'I21', 'I67', 'I62', 'I13', 'I15'];

const idToNum = new Map(mappa.luoghi.map(l => [l.id, l.numero]));
const crossings = new Set(mappa.incroci.map(i => i.id));
const isCross = id => crossings.has(id);
const node = id => (isCross(id) ? id : idToNum.get(id));
const streetType = new Map(mappa.strade.map(s => [s.id, s.tipo]));

const RED = mappa.luoghi.filter(l => l.piazzamento).map(l => l.numero);
const NUMBERS = mappa.luoghi.map(l => l.numero);

// adiacenza grezza, separata tra strade percorribili a piedi e vicoli
const walk = new Map();
const alleyEdges = new Map(); // strada vicolo -> nodi in ordine
const add = (a, b) => {
  if (!walk.has(a)) walk.set(a, new Set());
  walk.get(a).add(b);
};
for (const t of mappa.tratti) {
  const a = node(t.da), b = node(t.a);
  if (streetType.get(t.strada) === 'vicolo') {
    if (!alleyEdges.has(t.strada)) alleyEdges.set(t.strada, []);
    alleyEdges.get(t.strada).push([a, b]);
    continue;
  }
  add(a, b); add(b, a);
}
const nb = n => walk.get(n) || new Set();

// Jack a piedi (e pedine bianche): numero adiacente, direttamente o attraverso un solo incrocio.
// footAdj[n] = Map(dest -> [via...]) dove via = null (diretto) o id incrocio.
const footAdj = new Map();
for (const n of NUMBERS) {
  const m = new Map();
  const push = (d, via) => { if (d === n) return; if (!m.has(d)) m.set(d, []); m.get(d).push(via); };
  for (const x of nb(n)) {
    if (isCross(x)) { for (const y of nb(x)) if (!isCross(y)) push(y, x); }
    else push(x, null);
  }
  footAdj.set(n, m);
}

// Vicoli: estremo -> altro estremo (la lanterna attraversa tutto il vicolo). Il numero centrale non è una tappa.
const alleyAdj = new Map();
const alleyMid = new Set();
for (const edges of alleyEdges.values()) {
  const deg = new Map();
  for (const [a, b] of edges) { deg.set(a, (deg.get(a) || 0) + 1); deg.set(b, (deg.get(b) || 0) + 1); }
  const ends = [...deg].filter(([, d]) => d === 1).map(([k]) => k);
  for (const [k, d] of deg) if (d > 1) alleyMid.add(k);
  const [a, b] = ends;
  if (!alleyAdj.has(a)) alleyAdj.set(a, new Set());
  if (!alleyAdj.has(b)) alleyAdj.set(b, new Set());
  alleyAdj.get(a).add(b); alleyAdj.get(b).add(a);
}

// Incrocio -> numeri lungo le sue strade fino all'incrocio successivo (indagini della polizia)
// e incrocio -> incroci raggiungibili con un passo.
const crossSees = new Map();
const crossAdj = new Map();
for (const c of crossings) {
  const sees = new Set(), next = new Set(), seen = new Set([c]);
  const stack = [...nb(c)];
  while (stack.length) {
    const x = stack.pop();
    if (seen.has(x)) continue;
    seen.add(x);
    if (isCross(x)) { next.add(x); continue; }
    sees.add(x);
    for (const y of nb(x)) if (!seen.has(y)) stack.push(y);
  }
  crossSees.set(c, sees);
  crossAdj.set(c, next);
}

// Incroci toccati direttamente da un numero (per "termina accanto a una pattuglia")
const numCross = new Map(NUMBERS.map(n => [n, [...nb(n)].filter(isCross)]));

function crossWithin(c, max) {
  const dist = new Map([[c, 0]]);
  let frontier = [c];
  for (let d = 1; d <= max; d++) {
    const nxt = [];
    for (const x of frontier) for (const y of crossAdj.get(x)) if (!dist.has(y)) { dist.set(y, d); nxt.push(y); }
    frontier = nxt;
  }
  return dist;
}

const HIDEOUTS = NUMBERS.filter(n => !RED.includes(n) && !alleyMid.has(n));

module.exports = {
  YELLOW, RED, NUMBERS, HIDEOUTS, CROSSINGS: [...crossings],
  footAdj, alleyAdj, alleyMid, crossSees, crossAdj, numCross, crossWithin, isCross,
};
