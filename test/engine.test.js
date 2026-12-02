const test = require('node:test');
const assert = require('node:assert');
const E = require('../server/engine');
const G = require('../server/graph');

function seeded(seed) { return () => ((seed = (seed * 16807) % 2147483647) / 2147483647); }

function setup(rng) {
  const s = E.createGame();
  const run = (seatId, cmd) => { const r = E.apply(s, cmd, { seatId, rng }); assert.ok(r.ok, `${cmd.type}: ${r.error}`); };
  run('J', { type: 'join', name: 'Jack' });
  run('A', { type: 'join', name: 'Anna' });
  run('B', { type: 'join', name: 'Bruno' });
  run('J', { type: 'role', role: 'jack' });
  run('A', { type: 'role', role: 'police' });
  run('B', { type: 'role', role: 'police' });
  run('A', { type: 'pickColor', color: 'blu' });
  run('B', { type: 'pickColor', color: 'giallo' });
  run('J', { type: 'start' });
  return { s, run };
}

function copSeatFor(s, color) { return s.seats.find(p => p.colors.includes(color)).id; }

function playNightSetup(s, run) {
  run('J', { type: 'placeWomen' });
  const slots = E._internal.patrolSlots(s);
  const pol = s.police ? E.COLORS.map(c => s.police[c]) : null;
  const tokens = [...E.COLORS, 'falso1', 'falso2'];
  const order = pol ? [...pol, ...slots.filter(x => !pol.includes(x))] : slots;
  tokens.forEach((t, i) => run('A', { type: 'patrol', token: t, pos: order[i] }));
  run('A', { type: 'confirmPatrols' });
  run('J', { type: 'revealWomen' });
}

test('7° giocatore rifiutato', () => {
  const s = E.createGame();
  for (let i = 0; i < 6; i++) assert.ok(E.apply(s, { type: 'join', name: 'p' + i }, { seatId: 'p' + i }).ok);
  assert.equal(E.apply(s, { type: 'join', name: 'x' }, { seatId: 'x' }).ok, false);
});

test('il covo non può stare su un rosso né in un vicolo', () => {
  const { s } = setup(seeded(1));
  assert.equal(E.apply(s, { type: 'hideout', num: 10 }, { seatId: 'J' }).ok, false);
  assert.equal(E.apply(s, { type: 'hideout', num: 23 }, { seatId: 'J' }).ok, false);
  assert.equal(E.apply(s, { type: 'hideout', num: 70 }, { seatId: 'A' }).ok, false);
});

test('la vista della polizia non contiene posizione, covo o taccuino di Jack', () => {
  const rng = seeded(7);
  const { s, run } = setup(rng);
  run('J', { type: 'hideout', num: 70 });
  playNightSetup(s, run);
  run('J', { type: 'kill', targets: [s.whitePawns[0]] });
  const pv = JSON.stringify(E.view(s, 'A'));
  for (const k of ['hideout', 'jackPos', 'notebook', 'history', 'marked']) assert.ok(!pv.includes(`"${k}"`), k);
  const jv = E.view(s, 'J');
  assert.ok(jv.patrols.every(p => p.token === null));
  assert.equal(jv.jackPos, s.jackPos);
});

test('partita completa: Jack torna sempre al covo, poi vince', () => {
  const rng = seeded(42);
  const { s, run } = setup(rng);
  run('J', { type: 'hideout', num: 70 });
  for (let night = 1; night <= 4; night++) {
    assert.equal(s.night, night);
    playNightSetup(s, run);
    // attesa con spostamento pedine bianche
    run('J', { type: 'wait' });
    while (s.phase === 'WOMEN_MOVE') {
      const v = E.view(s, 'A').legal.moveWoman;
      const [from, tos] = Object.entries(v).find(([, t]) => t.length);
      run('A', { type: 'moveWoman', from: +from, to: tos[0] });
    }
    if (s.phase === 'PATROL_PEEK') run('J', { type: 'peekPatrol', pos: null });
    const k = night === 3 ? s.whitePawns.slice(0, 2) : [s.whitePawns[0]];
    run('J', { type: 'kill', targets: k });
    let guard = 0;
    while (!['NIGHT_END', 'GAME_OVER'].includes(s.phase) && guard++ < 200) {
      if (s.phase === 'HUNT_JACK') {
        // BFS verso il covo a piedi, aggirando i poliziotti
        const o = E._internal.jackOptions(s);
        const dist = bfs(s.hideout);
        const best = o.foot.sort((a, b) => dist.get(a) - dist.get(b))[0];
        if (best !== undefined) run('J', { type: 'jackMove', mode: 'foot', path: [best] });
        else run('J', { type: 'jackMove', mode: 'carriage', path: o.carriage[0] });
      } else if (s.phase === 'HUNT_POLICE_MOVE') {
        const c = s.order[s.turn];
        run(copSeatFor(s, c), { type: 'policeMove', to: s.police[c] });
      } else if (s.phase === 'HUNT_POLICE_ACT') {
        const c = s.order[s.turn];
        run(copSeatFor(s, c), { type: 'endAction' });
      }
    }
    if (s.phase === 'GAME_OVER') break;
    run('A', { type: 'nextNight' });
  }
  assert.equal(s.phase, 'GAME_OVER');
  assert.ok(['jack', 'police'].includes(s.winner));
  assert.ok(E.view(s, 'A').hideout, 'a fine partita tutto è rivelato');
});

test('la ricerca trova un indizio sul percorso della notte', () => {
  const rng = seeded(3);
  const { s, run } = setup(rng);
  run('J', { type: 'hideout', num: 70 });
  playNightSetup(s, run);
  run('J', { type: 'kill', targets: [s.whitePawns[0]] });
  const start = s.jackPos;
  const o = E._internal.jackOptions(s);
  run('J', { type: 'jackMove', mode: 'foot', path: [o.foot[0]] });
  // tutti fermi; il primo poliziotto che vede il luogo del delitto ci cerca
  while (s.phase === 'HUNT_POLICE_MOVE') { const c = s.order[s.turn]; run(copSeatFor(s, c), { type: 'policeMove', to: s.police[c] }); }
  let found = false;
  while (s.phase === 'HUNT_POLICE_ACT') {
    const c = s.order[s.turn];
    const sees = G.crossSees.get(s.police[c]);
    if (!found && sees.has(start)) { run(copSeatFor(s, c), { type: 'search', num: start }); found = true; }
    else run(copSeatFor(s, c), { type: 'endAction' });
  }
  if (found) assert.ok(s.clues.includes(start));
});

function bfs(target) {
  const d = new Map([[target, 0]]); const q = [target];
  while (q.length) { const x = q.shift(); for (const y of G.footAdj.get(x).keys()) if (!d.has(y)) { d.set(y, d.get(x) + 1); q.push(y); } }
  return d;
}

test('gli eventi delle cutscene sono pubblici e non rivelano Jack', () => {
  const rng = seeded(7);
  const { s, run } = setup(rng);
  run('J', { type: 'hideout', num: 70 });
  playNightSetup(s, run);
  run('J', { type: 'kill', targets: [s.whitePawns[0]] });
  const kinds = E.view(s, 'A').events.map(e => e.kind);
  assert.deepEqual(kinds, ['covo', 'capo', 'omicidio']);
  const ev = JSON.stringify(E.view(s, 'A').events);
  assert.ok(!ev.includes('"70"') && !ev.includes(':70'), 'il covo non compare negli eventi');
});

test('i poliziotti scelgono le pedine; i colori liberi vengono distribuiti', () => {
  const s = E.createGame();
  const go = (id, cmd) => E.apply(s, cmd, { seatId: id });
  ['J', 'A', 'B'].forEach(id => go(id, { type: 'join', name: id }));
  go('J', { type: 'role', role: 'jack' }); go('A', { type: 'role', role: 'police' }); go('B', { type: 'role', role: 'police' });
  assert.equal(go('J', { type: 'pickColor', color: 'blu' }).ok, false, 'Jack non sceglie pedine');
  assert.ok(go('A', { type: 'pickColor', color: 'rosso' }).ok);
  assert.equal(go('B', { type: 'pickColor', color: 'rosso' }).ok, false, 'colore già preso');
  assert.equal(go('J', { type: 'start' }).ok, false, 'B non ha ancora scelto');
  assert.ok(go('B', { type: 'pickColor', color: 'verde' }).ok);
  assert.ok(go('J', { type: 'start' }).ok);
  const A = s.seats.find(p => p.id === 'A'), B = s.seats.find(p => p.id === 'B');
  assert.ok(A.colors.includes('rosso') && B.colors.includes('verde'));
  assert.equal(A.colors.length + B.colors.length, 5);
});

test('la lanterna attraversa un isolato, mai il canale', () => {
  assert.deepEqual([...G.lanternAdj.get(22)].sort((a, b) => a - b), [2, 3, 13, 34, 35]);
  for (const ponte of [71, 75, 76]) assert.equal(G.lanternAdj.get(ponte).size, 0);
});

test('il rientro al covo emette l\'evento della vittoria di notte', () => {
  const rng = seeded(9);
  const { s, run } = setup(rng);
  run('J', { type: 'hideout', num: 70 });
  playNightSetup(s, run);
  run('J', { type: 'kill', targets: [s.whitePawns[0]] });
  s.jackPos = [...G.footAdj.get(70).keys()][0]; // Jack accanto al covo
  for (const c of E.COLORS) s.police[c] = null;
  run('J', { type: 'jackMove', mode: 'foot', path: [70] });
  assert.equal(s.phase, 'NIGHT_END');
  assert.deepEqual(s.events.at(-1), { id: s.events.at(-1).id, kind: 'rientro', night: 1, final: false });
});
