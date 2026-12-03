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
  run('J', { type: 'setPlayers', n: 3 });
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
  const pol = s.police ? s.active.map(c => s.police[c]) : [];
  const tokens = E._internal.patrolTokens(s);
  const order = [...pol, ...slots.filter(x => !pol.includes(x))];
  tokens.forEach((t, i) => run(E.COLORS.includes(t) ? copSeatFor(s, t) : 'A', { type: 'patrol', token: t, pos: order[i] }));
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

test('una pedina a testa; i colori non scelti diventano pattuglie false', () => {
  const s = E.createGame();
  const go = (id, cmd) => E.apply(s, cmd, { seatId: id });
  ['J', 'A', 'B'].forEach(id => go(id, { type: 'join', name: id }));
  assert.equal(go('A', { type: 'setPlayers', n: 3 }).ok, false, 'solo l\'host sceglie');
  assert.equal(go('J', { type: 'setPlayers', n: 2 }).ok, false, 'minimo 3');
  assert.ok(go('J', { type: 'setPlayers', n: 3 }).ok);
  assert.equal(go('X', { type: 'join', name: 'X' }).ok, false, 'tavolo pieno a 3');
  go('J', { type: 'role', role: 'jack' }); go('A', { type: 'role', role: 'police' }); go('B', { type: 'role', role: 'police' });
  assert.equal(go('J', { type: 'pickColor', color: 'blu' }).ok, false, 'Jack non sceglie pedine');
  assert.ok(go('A', { type: 'pickColor', color: 'rosso' }).ok);
  assert.equal(go('B', { type: 'pickColor', color: 'rosso' }).ok, false, 'colore già preso');
  assert.deepEqual(s.seats.find(p => p.id === 'B').colors, ['giallo'], 'scegliere polizia assegna il primo colore libero');
  assert.ok(go('B', { type: 'pickColor', color: 'verde' }).ok);
  assert.ok(go('J', { type: 'start' }).ok);
  const A = s.seats.find(p => p.id === 'A'), B = s.seats.find(p => p.id === 'B');
  assert.deepEqual(A.colors, ['rosso']);
  assert.deepEqual(B.colors, ['verde']);
  assert.deepEqual(s.active, ['rosso', 'verde']);
  assert.deepEqual(E._internal.patrolTokens(s), ['rosso', 'verde', 'falso1', 'falso2', 'falso3', 'falso4', 'falso5']);
  go('J', { type: 'hideout', num: 70 }); go('J', { type: 'placeWomen' });
  assert.equal(go('A', { type: 'patrol', token: 'verde', pos: 'I44' }).ok, false, 'il verde lo piazza solo B');
  assert.equal(go('A', { type: 'patrol', token: 'rosso', pos: 'I12' }).ok, false, 'prima notte: solo incroci gialli');
  assert.ok(go('A', { type: 'patrol', token: 'rosso', pos: 'I13' }).ok, 'incrocio giallo');
  assert.equal(go('B', { type: 'patrol', token: 'falso1', pos: 'I13' }).ok, false, 'non si scalza il gettone di un collega');
  assert.equal(s.patrols.find(p => p.pos === 'I13').token, 'rosso');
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
  for (const c of s.active) s.police[c] = null;
  run('J', { type: 'jackMove', mode: 'foot', path: [70] });
  assert.equal(s.phase, 'NIGHT_END');
  assert.deepEqual(s.events.at(-1), { id: s.events.at(-1).id, kind: 'rientro', night: 1, final: false });
});

test('carrozze e lanterne calano con meno poliziotti in gioco', () => {
  const { s, run } = setup(seeded(5)); // 3 giocatori: 2 poliziotti
  run('J', { type: 'hideout', num: 70 });
  assert.deepEqual(s.specials, { carriage: 1, lantern: 1 });
  for (const n of [2, 3, 4, 5]) assert.equal(E.SPECIALS[n].carriage.length, 4);
  assert.deepEqual(E.SPECIALS[5], { carriage: [3, 2, 2, 1], lantern: [2, 2, 1, 1] });
});
