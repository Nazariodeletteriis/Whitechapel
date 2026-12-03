const test = require('node:test');
const assert = require('node:assert');
const E = require('../server/engine');
const B = require('../server/bot');

function seeded(seed) { return () => ((seed = (seed * 16807) % 2147483647) / 2147483647); }

// Partita intera: i bot giocano tutti i posti. humanCop = un poliziotto "umano" che fa solo
// lo stretto necessario (pattuglie false, conferma, donne, Prossima notte) a mosse casuali legali.
// override(view, seatId, rng) -> cmd | undefined: sostituisce la scelta del bot per quel posto
function play(n, seed, humanCop = false, override = null) {
  const rng = seeded(seed);
  const s = E.createGame('solo');
  const ids = Array.from({ length: n }, (_, i) => `s${i}`);
  ids.forEach((id, i) => E.apply(s, { type: 'join', name: id }, { seatId: id, bot: !(humanCop && i === 1) }));
  E.apply(s, { type: 'setPlayers', n }, { seatId: 's0' });
  ids.forEach((id, i) => E.apply(s, { type: 'role', role: i === 0 ? 'jack' : 'police' }, { seatId: id }));
  assert.ok(E.apply(s, { type: 'start' }, { seatId: 's0', rng }).ok);
  const mem = {};
  let rejected = 0, steps = 0;
  const cop = ids[1];
  while (s.phase !== 'GAME_OVER' && steps++ < 5000) {
    B.observe(E.view(s, cop), mem);
    const bots = s.seats.filter(p => p.bot).map(p => ({ seatId: p.id, view: E.view(s, p.id) }));
    let step = null;
    if (override) for (const b of bots) { const c = override(b.view, rng); if (c) { step = { seatId: b.seatId, cmd: c }; break; } }
    if (!step) step = B.next(bots, mem, rng);
    if (!step && humanCop) step = humanStep(s, cop, rng);
    if (!step) { const v = E.view(s, cop); if (v.legal.nextNight) step = { seatId: cop, cmd: { type: 'nextNight' } }; }
    assert.ok(step, `nessuno agisce in fase ${s.phase}`);
    let r = E.apply(s, step.cmd, { seatId: step.seatId, rng });
    if (!r.ok) {
      rejected++;
      const fb = B.fallback(E.view(s, step.seatId), rng);
      assert.ok(fb, `rifiutato ${JSON.stringify(step.cmd)}: ${r.error}`);
      r = E.apply(s, fb, { seatId: step.seatId, rng });
      assert.ok(r.ok, `anche il ripiego è rifiutato: ${r.error}`);
    }
  }
  assert.equal(s.phase, 'GAME_OVER', 'la partita finisce');
  return { winner: s.winner, how: s.how, rejected, night: s.night };
}

function humanStep(s, id, rng) {
  const v = E.view(s, id), L = v.legal;
  const pick = a => a[Math.floor(rng() * a.length)];
  if (L.patrol) {
    const placed = new Set(v.patrols.map(p => p.token)), taken = new Set(v.patrols.map(p => p.pos));
    const tok = L.patrolTokens.find(t => !placed.has(t));
    const free = L.patrol.filter(x => !taken.has(x));
    const cover = free.filter(x => L.patrolCover.includes(x));
    // aspetta che i bot abbiano piazzato i loro gettoni prima di usare l'ultimo posto
    if (tok && v.patrols.length === 6 && v.seats.some(p => p.bot && p.role === 'police' && !placed.has(p.colors[0]))) return null;
    if (tok) return { seatId: id, cmd: { type: 'patrol', token: tok, pos: cover[0] || pick(free) } };
    if (v.patrols.length === 7) return { seatId: id, cmd: { type: 'confirmPatrols' } };
    return null;
  }
  if (L.moveWoman) {
    const [from, tos] = Object.entries(L.moveWoman).find(([, t]) => t.length) || [];
    if (from) return { seatId: id, cmd: { type: 'moveWoman', from: Number(from), to: pick(tos) } };
  }
  if (L.policeMove) return { seatId: id, cmd: { type: 'policeMove', to: pick(L.policeMove.to) } };
  if (L.investigate) return { seatId: id, cmd: { type: 'endAction' } };
  if (L.nextNight) return { seatId: id, cmd: { type: 'nextNight' } };
  return null;
}

test('i bot finiscono ogni partita senza mosse rifiutate, da 3 a 6 giocatori', () => {
  const wins = { jack: 0, police: 0 };
  for (let n = 3; n <= 6; n++) {
    for (let seed = 1; seed <= 10; seed++) {
      const r = play(n, seed * 7919 + n);
      assert.equal(r.rejected, 0, `${n} giocatori, seme ${seed}: mosse rifiutate`);
      wins[r.winner]++;
    }
  }
  console.log('bot contro bot, vittorie:', wins);
});

// polizia che non fa niente: resta ferma e non indaga
const passiveCops = v => (v.legal.policeMove ? { type: 'policeMove', to: v.police[v.legal.policeMove.color] }
  : v.legal.investigate ? { type: 'endAction' } : undefined);
test('Jack torna sempre al covo se la polizia non lo insegue', () => {
  for (let n = 3; n <= 6; n++) for (let seed = 1; seed <= 5; seed++) {
    const r = play(n, seed * 613 + n, false, passiveCops);
    assert.equal(r.winner, 'jack', `${n} giocatori, seme ${seed}: ${r.how} alla notte ${r.night}`);
  }
});

// Jack a caso tra le mosse legali
const randomJack = (v, rng) => (v.me.role === 'jack' && v.legal.jack ? B.fallback(v, rng) : undefined);
test('la polizia cattura quasi sempre un Jack che si muove a caso', () => {
  let caught = 0;
  for (let seed = 1; seed <= 20; seed++) if (play(4, seed * 389, false, randomJack).how === 'arresto') caught++;
  assert.ok(caught >= 15, `arresti ${caught} su 20`);
});

test('con un poliziotto umano i bot non lo scavalcano e la partita va avanti', () => {
  for (let seed = 1; seed <= 6; seed++) {
    const r = play(4, seed * 104729, true);
    assert.equal(r.rejected, 0);
  }
});

test('i bot poliziotti non leggono la posizione di Jack', () => {
  const s = E.createGame('solo');
  ['J', 'A', 'B'].forEach(id => E.apply(s, { type: 'join', name: id }, { seatId: id, bot: true }));
  E.apply(s, { type: 'setPlayers', n: 3 }, { seatId: 'J' });
  E.apply(s, { type: 'role', role: 'jack' }, { seatId: 'J' });
  E.apply(s, { type: 'role', role: 'police' }, { seatId: 'A' });
  E.apply(s, { type: 'role', role: 'police' }, { seatId: 'B' });
  E.apply(s, { type: 'start' }, { seatId: 'J' });
  E.apply(s, { type: 'hideout', num: 70 }, { seatId: 'J' });
  const v = E.view(s, 'A');
  assert.equal(v.hideout, undefined);
  assert.equal(v.jackPos, undefined);
});
