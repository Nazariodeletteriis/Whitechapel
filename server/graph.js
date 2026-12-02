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

// Isolati = facce del grafo planare delle strade (vicoli esclusi). La lanterna porta Jack
// da un numero a un altro sul perimetro dello stesso isolato. Il canale non è un isolato.
const blocks = (() => {
  const out = new Map(), seg = new Map();
  const addHalf = (u, v, pts) => {
    seg.set(`${u}>${v}`, pts);
    if (!out.has(u)) out.set(u, []);
    out.get(u).push({ v, ang: Math.atan2(pts[1][1] - pts[0][1], pts[1][0] - pts[0][0]) });
  };
  for (const t of mappa.tratti) {
    if (streetType.get(t.strada) === 'vicolo') continue;
    addHalf(t.da, t.a, t.punti);
    addHalf(t.a, t.da, [...t.punti].reverse());
  }
  for (const l of out.values()) l.sort((a, b) => a.ang - b.ang);
  const inside = (pts, x, y) => {
    let c = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  };
  const CANAL = [[500, 452], [700, 450], [900, 440], [1100, 430]]; // punti sull'acqua
  const used = new Set(), res = [];
  for (const [u, l] of out) for (const e of l) {
    let a = u, b = e.v;
    const ids = [], pts = [];
    while (!used.has(`${a}>${b}`)) {
      used.add(`${a}>${b}`);
      ids.push(a);
      pts.push(...seg.get(`${a}>${b}`).slice(0, -1));
      const lb = out.get(b);
      const nx = lb[(lb.findIndex(x => x.v === a) - 1 + lb.length) % lb.length];
      a = b; b = nx.v;
    }
    let area = 0;
    for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; area += x1 * y2 - x2 * y1; }
    if (area <= 0 || CANAL.some(([x, y]) => inside(pts, x, y))) continue; // contorno esterno o canale
    res.push(ids.filter(id => !isCross(id)).map(id => idToNum.get(id)));
  }
  return res;
})();
const lanternAdj = new Map(NUMBERS.map(n => [n, new Set(alleyAdj.get(n) || [])]));
for (const b of blocks) for (const n of b) for (const m of b) if (m !== n) lanternAdj.get(n).add(m);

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
  footAdj, alleyAdj, lanternAdj, blocks, alleyMid, crossSees, crossAdj, numCross, crossWithin, isCross,
};
