// Plancia: fondo + strade + numeri + incroci + pedine in un unico <g> trasformato.
// Pan dallo sfondo, drag dalle pedine, zoom con rotella o pizzico. Non conosce le regole.
const NS = 'http://www.w3.org/2000/svg';
const W = 1586, H = 992;
const MAX_ZOOM = 6;
const DRAG_THRESHOLD = 6;   // px prima che una pressione diventi drag o pan
const HIT_PX = 26;          // raggio di aggancio in pixel schermo
export const TOKEN = 42;    // lato dei token in unità plancia

const el = (tag, attrs = {}, parent) => {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
};

export function createBoard(svg, data, hooks) {
  const world = el('g', {}, svg);
  el('image', { href: '/assets/fondo.webp', width: W, height: H }, world);
  const streets = el('g', { class: 'streets' }, world);
  const nodesG = el('g', { class: 'nodes' }, world);
  const marks = el('g', { class: 'marks' }, world);      // ricostruito a ogni render
  const piecesG = el('g', { class: 'pieces' }, world);

  // ---- strato fisso: strade, numeri, incroci ----
  for (const s of data.strade) {
    el('polyline', { points: s.punti.map(p => p.join(',')).join(' '), class: `street ${s.tipo}` }, streets);
  }
  const pos = new Map();       // id nodo (numero o "I44") -> {x,y}
  const nodeEl = new Map();
  const yellow = new Set(data.yellow), mid = new Set(data.alleyMid);
  for (const c of data.incroci) {
    pos.set(c.id, { x: c.x, y: c.y });
    const g = el('g', { class: 'cross' + (yellow.has(c.id) ? ' yellow' : ''), 'data-node': c.id }, nodesG);
    el('rect', { x: c.x - 5, y: c.y - 5, width: 10, height: 10, rx: 1 }, g);
    nodeEl.set(c.id, g);
  }
  for (const l of data.luoghi) {
    pos.set(l.numero, { x: l.x, y: l.y });
    const g = el('g', { class: 'num' + (l.piazzamento ? ' red' : '') + (mid.has(l.numero) ? ' mid' : ''), 'data-node': l.numero }, nodesG);
    el('circle', { cx: l.x, cy: l.y, r: 11 }, g);
    el('text', { x: l.x, y: l.y + 3.8 }, g).textContent = l.numero;
    nodeEl.set(l.numero, g);
  }

  // ---- trasformazione unica ----
  let t = { k: 1, x: 0, y: 0 };
  // area visibile in coordinate viewBox (con "meet" può superare la plancia, es. telefono in verticale)
  function visible() {
    const r = svg.getBoundingClientRect();
    if (!r.width) return null;
    const a = rootPt(r.left, r.top), b = rootPt(r.right, r.bottom);
    return { x0: a.x, y0: a.y, x1: b.x, y1: b.y };
  }
  // la plancia copre l'area visibile; se è più piccola, resta centrata
  const fit = (off, size, lo, hi) => (size <= hi - lo ? lo + (hi - lo - size) / 2 : Math.min(lo, Math.max(hi - size, off)));
  const clamp = () => {
    const v = visible();
    t.k = Math.min(MAX_ZOOM, Math.max(1, t.k));
    if (v) { t.x = fit(t.x, W * t.k, v.x0, v.x1); t.y = fit(t.y, H * t.k, v.y0, v.y1); }
    world.setAttribute('transform', `translate(${t.x} ${t.y}) scale(${t.k})`);
  };
  // vista intera; sugli schermi stretti riempie l'altezza (poi si scorre di lato)
  function reset() {
    const v = visible();
    const cover = v && matchMedia('(max-width: 900px)').matches ? Math.max((v.x1 - v.x0) / W, (v.y1 - v.y0) / H) : 1;
    t = { k: cover, x: W / 2 - (W * cover) / 2, y: 0 };
    clamp();
  }
  window.addEventListener('resize', clamp);
  const rootPt = (cx, cy) => new DOMPoint(cx, cy).matrixTransform(svg.getScreenCTM().inverse());
  const worldPt = (cx, cy) => new DOMPoint(cx, cy).matrixTransform(world.getScreenCTM().inverse());
  const pxPerUnit = () => world.getScreenCTM().a;
  function zoomAt(factor, rx = W / 2, ry = H / 2) {
    const k = Math.min(MAX_ZOOM, Math.max(1, t.k * factor));
    t.x = rx - (rx - t.x) * (k / t.k);
    t.y = ry - (ry - t.y) * (k / t.k);
    t.k = k;
    clamp();
  }

  // nodo più vicino al punto schermo, entro HIT_PX; filter limita ai candidati
  function nearest(cx, cy, filter) {
    const p = worldPt(cx, cy);
    const max = HIT_PX / pxPerUnit();
    let best = null, bd = max;
    for (const [id, q] of pos) {
      if (filter && !filter(id)) continue;
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (d < bd) { bd = d; best = id; }
    }
    return best;
  }

  // ---- puntatori: tap, pan, pizzico, drag ----
  const pointers = new Map();
  let press = null, drag = null, pinch = null;
  // mano chiusa durante drag e pan, vietato sopra un rilascio non valido (vedi style.css)
  const grabbing = on => { document.body.classList.toggle('dragging', on); if (!on) document.body.classList.remove('drop-bad'); };

  function startDrag(key, src, e) {
    const size = TOKEN * pxPerUnit();
    const ghost = document.createElement(src ? 'img' : 'div');
    if (src) { ghost.src = src; ghost.alt = ''; }
    ghost.className = 'drag-ghost' + (src ? '' : ` disc ${hooks.discClass(key)}`);
    ghost.style.width = ghost.style.height = `${Math.max(40, size)}px`;
    document.body.appendChild(ghost);
    drag = { key, id: e.pointerId, ghost, over: undefined };
    grabbing(true);
    piecesG.querySelector(`[data-piece="${CSS.escape(key)}"]`)?.classList.add('lifted');
    hooks.onDragStart(key);
    moveDrag(e);
  }
  function moveDrag(e) {
    drag.ghost.style.transform = `translate(${e.clientX}px, ${e.clientY}px) translate(-50%, -50%)`;
    const node = nearest(e.clientX, e.clientY);
    if (node !== drag.over) {
      if (drag.over != null) nodeEl.get(drag.over)?.classList.remove('hover-ok', 'hover-bad');
      drag.over = node;
      const ok = node != null && hooks.isTarget(node);
      if (node != null) nodeEl.get(node)?.classList.add(ok ? 'hover-ok' : 'hover-bad');
      drag.ghost.classList.toggle('ok', ok);
      drag.ghost.classList.toggle('bad', node != null && !ok);
      document.body.classList.toggle('drop-bad', node != null && !ok);
    }
  }
  function endDrag(e, cancelled) {
    const d = drag; drag = null;
    grabbing(false);
    d.ghost.remove();
    if (d.over != null) nodeEl.get(d.over)?.classList.remove('hover-ok', 'hover-bad');
    piecesG.querySelector('.lifted')?.classList.remove('lifted');
    hooks.onDrop(d.key, cancelled ? undefined : d.over, e ? { x: e.clientX, y: e.clientY } : null);
  }
  const cancelDrag = () => { if (drag) endDrag(null, true); press = null; };

  svg.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    svg.setPointerCapture(e.pointerId);
    if (pointers.size === 2) { if (drag) cancelDrag(); press = null; pinch = null; return; }
    const piece = e.target.closest('[data-piece]');
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, key: piece?.dataset.piece, src: piece?.dataset.src, moved: false };
  });

  // la riserva (HTML) usa lo stesso drag: la pressione parte fuori dall'SVG
  function pressExternal(key, src, e) {
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, key, src, moved: false, external: true };
  }

  window.addEventListener('pointermove', e => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const m = rootPt((a.x + b.x) / 2, (a.y + b.y) / 2);
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) {
        t.x += m.x - pinch.m.x; t.y += m.y - pinch.m.y;
        zoomAt(dist / pinch.dist, m.x, m.y);
      }
      pinch = { m, dist };
      return;
    }
    if (drag && e.pointerId === drag.id) return moveDrag(e);
    if (!press || e.pointerId !== press.id) return;
    if (!press.moved && Math.hypot(e.clientX - press.x, e.clientY - press.y) < DRAG_THRESHOLD) return;
    if (!press.moved) {
      press.moved = true;
      if (press.key && hooks.canDrag(press.key)) { startDrag(press.key, press.src, e); return; }
      if (press.external) { press = null; return; }
      press.last = rootPt(press.x, press.y);
      grabbing(true); // pan
    }
    const p = rootPt(e.clientX, e.clientY);
    t.x += p.x - press.last.x; t.y += p.y - press.last.y;
    press.last = p;
    clamp();
  });

  const up = e => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinch = null;
    if (drag && e.pointerId === drag.id) { endDrag(e, e.type === 'pointercancel'); press = null; return; }
    if (press && e.pointerId === press.id && !press.moved && !press.external && e.type === 'pointerup') {
      hooks.onTap(press.key, e.clientX, e.clientY);
    }
    if (press && e.pointerId === press.id) press = null;
    if (!pointers.size) grabbing(false); // fine del pan (anche dopo un pizzico)
  };
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);

  svg.addEventListener('wheel', e => {
    e.preventDefault();
    const p = rootPt(e.clientX, e.clientY);
    zoomAt(Math.exp(-e.deltaY * 0.0015), p.x, p.y);
  }, { passive: false });

  svg.addEventListener('keydown', e => {
    const step = 80 / t.k;
    const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (e.key === '+' || e.key === '=') zoomAt(1.25);
    else if (e.key === '-') zoomAt(0.8);
    else if (e.key === '0') reset();
    else if (moves[e.key]) { t.x += moves[e.key][0] * t.k; t.y += moves[e.key][1] * t.k; clamp(); }
    else return;
    e.preventDefault();
  });

  // ---- pedine: aggiornamento per chiave, così la transizione CSS anima lo spostamento ----
  const pieceEls = new Map();
  function setPieces(list) {
    const keep = new Set();
    for (const p of list) {
      keep.add(p.key);
      let g = pieceEls.get(p.key);
      if (!g) {
        g = el('g', { 'data-piece': p.key }, piecesG);
        if (p.src) el('image', { href: p.src, width: TOKEN, height: TOKEN, x: -TOKEN / 2, y: -TOKEN / 2 }, g);
        else {
          el('circle', { r: 12 }, g);
          el('text', { y: 4 }, g);
        }
        el('title', {}, g);
        pieceEls.set(p.key, g);
      }
      g.dataset.src = p.src || '';
      g.setAttribute('class', `piece ${p.cls || ''}`);
      g.querySelector('title').textContent = p.title;
      if (!p.src) g.querySelector('text').textContent = p.label || '';
      g.style.transform = `translate(${p.x}px, ${p.y}px)`;
    }
    for (const [k, g] of pieceEls) if (!keep.has(k)) { g.remove(); pieceEls.delete(k); }
  }

  // ---- segni e classi sui nodi (ricostruiti a ogni render) ----
  let marked = [];
  function setNodeClasses(map) {
    for (const [id, c] of marked) nodeEl.get(id)?.classList.remove(c);
    marked = [];
    for (const [c, ids] of Object.entries(map)) {
      for (const id of ids) { nodeEl.get(id)?.classList.add(c); marked.push([id, c]); }
    }
  }
  function setMarks(build) {
    marks.replaceChildren();
    build((tag, attrs, parent = marks) => el(tag, attrs, parent));
  }
  function flashBad(node) {
    const q = pos.get(node);
    if (!q) return;
    const g = el('g', { class: 'bad-flash' }, world);
    el('circle', { cx: q.x, cy: q.y, r: 13 }, g);
    el('text', { x: q.x, y: q.y + 5 }, g).textContent = '×';
    setTimeout(() => g.remove(), 1400);
  }

  clamp();
  return { pos, nearest, zoomAt, reset, setPieces, setNodeClasses, setMarks, flashBad, pressExternal, cancelDrag, isDragging: () => !!drag };
}
