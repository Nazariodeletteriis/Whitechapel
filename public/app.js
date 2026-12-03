// Client del tavolo. Il server è autorevole: qui si mostra `state` e si mandano comandi.
// Le destinazioni valide arrivano già calcolate in `state.legal`: il client non conosce le regole.
import { createBoard } from './board.js';

const $ = id => document.getElementById(id);
const COLORS = ['blu', 'giallo', 'marrone', 'rosso', 'verde'];
const PATROL_N = 7; // gettoni pattuglia: i colori in gioco più i falsi
const ROMAN = ['I', 'II', 'III', 'IV', 'V'];
const MAX_MOVES = 15;
const PRE_HUNT = new Set(['HIDEOUT', 'WOMEN_PLACE', 'PATROL_PLACE', 'WOMEN_REVEAL', 'CRIME', 'WOMEN_MOVE', 'PATROL_PEEK']);
const SESSION_KEY = 'whitechapel-session';
const ACK_TIMEOUT_MS = 8000;
const TOAST_MS = 4200;
const TOKEN_SRC = name => `/assets/token/${name}.webp`;

const session = {
  load() { try { return JSON.parse(localStorage.getItem(SESSION_KEY)); } catch { return null; } },
  save(v) { try { localStorage.setItem(SESSION_KEY, JSON.stringify(v)); } catch { /* storage non disponibile */ } },
  clear() { try { localStorage.removeItem(SESSION_KEY); } catch { /* idem */ } },
};
const pref = { // interruttori locali: '1' / '0'
  get(k, def) { try { const v = localStorage.getItem(k); return v == null ? def : v === '1'; } catch { return def; } },
  set(k, on) { try { localStorage.setItem(k, on ? '1' : '0'); } catch { /* storage non disponibile */ } },
};
const AUDIO_KEY = 'whitechapel-audio';
const CUTSCENE_KEY = 'whitechapel-cutscene';
const VIDEO_KINDS = new Set(['covo', 'omicidio', 'carrozza', 'lanterna', 'investiga', 'arresto']);
const STILL_MS = 2200;      // poster + didascalia (cutscene spente o movimento ridotto)
const OUTCOME_MS = 1800;    // esito dell'arresto a fine video
const STALL_MS = 15000;     // un video fermo (rete lenta) per così tanto non blocca la coda
const WIN_MS = 3400;        // vittoria al covo: messaggio in vista (clic o Esc la chiudono prima)
const WIN_IN_MS = 320;      // entrata del messaggio
const CONFETTI_MS = 2500;
const CONFETTI_N = 140;
const CONFETTI_COLORS = ['#a8241f', '#e3b228', '#efe3c8']; // rosso sangue, oro, carta
const REDUCE = '(prefers-reduced-motion: reduce)';
// fine partita: video, prima pagina, esito personale, nero con THE END, pulsanti
const FINAL_CLIP = { police: 'arrestato', jack: 'fuga' };
const PAPER = { police: ['arresto', 'La Cronaca di Londra: Jack lo Squartatore, il mostro di Whitechapel, è stato arrestato!'],
  jack: ['fuga', 'La Cronaca di Londra: Jack lo Squartatore, il mostro di Whitechapel, scappa!'] };
const PAPER_IN_MS = 520;    // il giornale sbattuto sul tavolo
const PAPER_MS = 2200;      // la prima pagina da sola, prima dell'esito
const VERDICT_IN_MS = 320;
const VERDICT_MS = 3600;    // esito in vista; clic o Esc lo accorciano, ma non sotto VERDICT_MIN_MS
const VERDICT_MIN_MS = 1200;
const BLACK_MS = 1600;      // dissolvenza lenta al nero
const THE_END_MS = 1400;
const ACTIONS_IN_MS = 400;

// I video si scaricano tutti in anticipo: al momento della cutscene partono dalla memoria,
// senza buffering attraverso il tunnel. Finché un video non è pronto si usa l'URL diretto.
const videoBlobs = new Map();
(async () => {
  for (const k of [...VIDEO_KINDS, ...Object.values(FINAL_CLIP)]) {
    // ?v=2: scavalca le copie vecchie rimaste nella cache dei browser (prima valeva 7 giorni)
    try { videoBlobs.set(k, URL.createObjectURL(await (await fetch(`/assets/video/${k}.mp4?v=2`)).blob())); } catch { /* resta l'URL */ }
  }
})();
const FADE_MS = 180;        // uscita dell'overlay
const CAPO_IN_MS = 600;     // Capo: entrata dalla tavola (evento raro, una volta per notte)
const CAPO_FLIP_MS = 1100;  // giro a moneta che rallenta
const CAPO_TURNS = 3;
const CAPO_HOLD_MS = 1500;  // pausa sul testo
const CAPO_OUT_MS = 450;    // ritorno al posto
const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
const EASE_IN_OUT = 'cubic-bezier(0.77, 0, 0.175, 1)';
const INV_CLOSE_MS = 1200;  // il popup d'indagine resta aperto un attimo sull'esito
// randomUUID esiste solo in contesto sicuro (https o localhost): in LAN su http serve il ripiego
const newId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

const socket = io();
let S = null;            // ultima vista dal server
let board = null;
let joined = false;
let lastVersion = -1;
let roomCode = '';
let lastEvent = null;    // id dell'ultimo evento visto; null = da fissare al prossimo state
const ui = {
  ctx: '', selected: null, mode: 'foot', carriageEnd: null, hover: null, viaHover: null, kills: [], inv: null,
  pending: false, optimistic: null, kbdTarget: null, finalSeen: false, fitted: false,
};
const pieceAt = new Map(); // chiave pedina -> nodo, dall'ultimo render

// ---------- utilità UI ----------
function toast(msg) {
  const box = $('toasts');
  while (box.children.length > 2) box.firstChild.remove();
  const d = document.createElement('div');
  d.className = 'toast';
  d.textContent = msg;
  box.appendChild(d);
  setTimeout(() => { d.classList.add('out'); setTimeout(() => d.remove(), 200); }, TOAST_MS);
}
const show = (el, on) => { el.hidden = !on; };
const seatName = id => S.seats.find(p => p.id === id)?.name || '?';
const ownerOf = color => S.seats.find(p => p.colors && p.colors.includes(color));
const isJack = () => S.me?.role === 'jack';
const isPolice = () => S.me?.role === 'police';
const nodeLabel = n => (typeof n === 'number' ? `Numero ${n}` : `Incrocio ${n.slice(1)}`);
// i poliziotti si chiamano col nome di chi li gioca: il colore resta solo nella pedina
const copName = c => ownerOf(c)?.name || 'il poliziotto';
const tokenLabel = t => (t.startsWith('falso') ? `Falsa ${t.slice(5)}` : copName(t));
const live = p => p.connected || p.bot; // i bot non hanno un socket: per il tavolo sono sempre presenti

function screen(name) {
  for (const s of ['entry', 'lobby', 'game']) show($(`screen-${s}`), s === name);
  document.body.dataset.screen = name;
  if (name !== 'entry' && entryDlg.open) entryDlg.close();
}

// ---------- rete ----------
// arrivo: /?stanza=CODE è un invito (solo il nome), /?dev crea una stanza dove una persona gioca tutti i posti
let invite = (new URLSearchParams(location.search).get('stanza') || '').toUpperCase();
const isDev = () => !invite && new URLSearchParams(location.search).has('dev');
const NO_ANSWER = 'Il server non risponde. Riprova.';

function entered(res) {
  joined = true;
  roomCode = res.code;
  invite = '';
  session.save({ code: res.code, token: res.token });
  history.replaceState(null, '', `/?stanza=${res.code}`);
  socket.emit('busy', !!scene); // dopo l'ack il socket è agganciato alla stanza: alla riconnessione riparte da qui
  render(); // lo state arriva prima dell'ack: ridisegna col codice
}
// errId: la riga d'errore del modulo d'ingresso; null = rientro con la sessione salvata
function join(payload, errId) {
  socket.timeout(ACK_TIMEOUT_MS).emit('join', payload, (err, res) => {
    if (res?.ok) { entered(res); return; }
    const msg = err ? NO_ANSWER : res?.error || 'Impossibile entrare.';
    // senza risposta il posto potrebbe esserci ancora: la sessione resta e si riprova
    if (!errId && err) { setTimeout(() => { if (!joined && socket.connected) join(payload, null); }, 1500); return; }
    if (!errId) { // posto perso dopo "Gioca ancora" o stanza chiusa: si rientra col nome nella stessa stanza
      session.clear();
      endFinale(); // la vecchia partita sparisce: niente cutscene o fine partita sopra l'ingresso
      if (scene) stopScene();
      if (cs.open) cs.close();
      S = null;
      invite = payload.code;
      openEntry();
      $('err-name').textContent = msg;
      return;
    }
    entryBusy(false);
    $(errId).textContent = msg;
  });
}
function create(payload, errId) {
  entryBusy(true);
  socket.timeout(ACK_TIMEOUT_MS).emit('create', payload, (err, res) => {
    if (res?.ok) { entered(res); return; }
    entryBusy(false);
    $(errId).textContent = err ? NO_ANSWER : res?.error || 'Impossibile creare la stanza.';
  });
}

socket.on('connect', () => {
  $('net').hidden = true;
  const saved = session.load();
  if (saved && !isDev() && (!invite || saved.code === invite)) join({ code: saved.code, token: saved.token }, null);
  else if (!S) openEntry();
});
socket.on('disconnect', () => {
  joined = false;
  ui.pending = false;
  lastEvent = null; // alla riconnessione non si rivedono gli eventi persi
  $('net').hidden = false;
});
socket.on('state', view => {
  if (board?.isDragging() && view.version !== lastVersion) {
    board.cancelDrag();
    toast('La situazione è cambiata durante lo spostamento: pedina riportata al suo posto.');
  }
  lastVersion = view.version;
  S = view;
  takeEvents(view.events);
  render();
});

function send(cmd, optimistic) {
  if (ui.pending) return;
  // sopra un modal i toast finiscono sotto il velo: l'errore va nella riga del modal
  const box = cmd.type === 'setPlayers' ? $('players-err') : cmd.type === 'rematch' ? $('end-status') : null;
  const say = msg => { if (box) box.textContent = msg; else toast(msg); };
  if (!socket.connected || !joined) { say('Sei offline: riprova quando torna la connessione.'); return; }
  ui.pending = true;
  ui.optimistic = optimistic || null;
  render();
  socket.timeout(ACK_TIMEOUT_MS).emit('cmd', { ...cmd, cmdId: newId() }, (err, res) => {
    ui.pending = false;
    ui.optimistic = null;
    if (err) say(NO_ANSWER);
    else if (!res.ok) { say(res.error); ui.kills = []; ui.carriageEnd = null; }
    else { ui.selected = null; $('players-err').textContent = ''; }
    render();
  });
}

// ---------- ingresso: modal a passi ----------
const entryDlg = $('entry');
const STEPS = ['name', 'mode', 'setup'];
const STEP_MS = 240;        // cambio di passo: scivola di poco nella direzione in cui si va
const CARD_IN_MS = 420;     // card della modalità: entrata sfalsata
const CARD_STAGGER_MS = 70;
let step = 'name';
let mode = 'solo';

function openEntry() {
  screen('entry');
  show($('invite-note'), !!invite);
  $('invite-code').textContent = invite;
  show($('to-new'), !!invite);
  show($('by-code'), !invite);
  $('name-go').textContent = invite ? 'Entra nella stanza' : isDev() ? 'Crea la stanza di prova' : 'Avanti';
  entryBusy(false);
  // alla riconnessione il modal è già aperto: passo e nome restano dove sono
  if (!entryDlg.open) { entryDlg.showModal(); goStep('name', 0); }
}
function entryBusy(on) {
  for (const b of entryDlg.querySelectorAll('[type="submit"]')) b.disabled = on;
}
function goStep(to, dir = 1) {
  step = to;
  for (const s of STEPS) show($(`step-${s}`), s === to);
  entryDlg.dataset.step = to;
  const reduce = matchMedia(REDUCE).matches;
  if (dir) {
    $(`step-${to}`).animate(reduce ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ opacity: 0, transform: `translateX(${dir * 16}px)` }, { opacity: 1, transform: 'none' }],
    { duration: reduce ? 150 : STEP_MS, easing: EASE_OUT });
  }
  // le card entrano una dopo l'altra solo andando avanti: tornando indietro sono già note
  if (to === 'mode' && dir === 1) {
    entryDlg.querySelectorAll('.mode-card').forEach((c, i) => c.animate(
      reduce ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(18px) scale(0.97)' }, { opacity: 1, transform: 'none' }],
      { duration: reduce ? 150 : CARD_IN_MS, delay: reduce ? 0 : 60 + i * CARD_STAGGER_MS, easing: EASE_OUT, fill: 'backwards' }));
  }
  const first = to === 'name' ? $('in-name')
    : to === 'mode' ? entryDlg.querySelector('.mode-card[aria-pressed="true"]') || entryDlg.querySelector('.mode-card')
      : entryDlg.querySelector('[name="role"]:checked');
  first.focus({ preventScroll: true });
}
// Esc torna indietro di un passo; il primo passo non si chiude
entryDlg.addEventListener('cancel', e => {
  e.preventDefault();
  const i = STEPS.indexOf(step);
  if (i > 0) goStep(STEPS[i - 1], -1);
});
// il browser può chiudere comunque un modal al secondo Esc: finché si è all'ingresso si riapre
entryDlg.addEventListener('close', () => { if (document.body.dataset.screen === 'entry') { entryDlg.showModal(); goStep(step, 0); } });
for (const b of entryDlg.querySelectorAll('[data-back]')) b.addEventListener('click', () => goStep(b.dataset.back, -1));

function readName() {
  const name = $('in-name').value.trim();
  $('err-name').textContent = name ? '' : 'Scrivi un nome (al massimo 20 caratteri).';
  if (!name) $('in-name').focus();
  return name;
}
$('form-name').addEventListener('submit', e => {
  e.preventDefault();
  const name = readName();
  if (!name) return;
  if (invite) { entryBusy(true); join({ code: invite, name }, 'err-name'); return; }
  if (isDev()) { create({ name, dev: true }, 'err-name'); return; }
  goStep('mode');
});
$('to-new').addEventListener('click', () => {
  invite = '';
  history.replaceState(null, '', '/');
  $('err-name').textContent = '';
  openEntry();
  $('in-name').focus();
});
$('form-join').addEventListener('submit', e => {
  e.preventDefault();
  const code = $('in-code').value.trim().toUpperCase();
  const valid = /^[A-Z0-9]{5}$/.test(code);
  $('err-code').textContent = valid ? '' : 'Il codice ha 5 caratteri, lettere e numeri.';
  if (!valid) { $('in-code').focus(); return; }
  const name = readName();
  if (name) { entryBusy(true); join({ code, name }, 'err-code'); }
});
for (const card of entryDlg.querySelectorAll('.mode-card')) {
  card.addEventListener('click', () => {
    mode = card.dataset.mode;
    for (const c of entryDlg.querySelectorAll('.mode-card')) c.setAttribute('aria-pressed', c === card);
    setupText();
    goStep('setup');
  });
}
function setupText() {
  const n = Number($('in-n').value), solo = mode === 'solo';
  $('n-out').textContent = n;
  $('setup-why').textContent = `1 Jack e ${n - 1} poliziotti. ${solo ? 'Gli altri posti li prende il computer.' : 'Poi ricevi il link da mandare agli altri.'}`;
  $('setup-go').textContent = solo ? 'Inizia la partita' : 'Crea la stanza';
}
$('in-n').addEventListener('input', setupText);
$('step-setup').addEventListener('submit', e => {
  e.preventDefault();
  $('err-setup').textContent = '';
  const name = readName();
  if (!name) { goStep('name', -1); return; }
  create({ name, mode, role: new FormData(e.target).get('role'), n: Number($('in-n').value) }, 'err-setup');
});

// ---------- sala d'attesa ----------
$('btn-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('invite-link').value); toast('Link copiato.'); }
  catch { $('invite-link').select(); toast('Copia il link selezionato con Ctrl+C.'); }
});
$('role-jack').addEventListener('click', () => send({ type: 'role', role: 'jack' }));
$('role-police').addEventListener('click', () => { if (!isPolice()) send({ type: 'role', role: 'police' }); });
$('btn-start').addEventListener('click', () => send({ type: 'start' }));
// numero di giocatori (solo l'host): l'etichetta segue il cursore, il comando parte a cursore fermo
let playersTimer = 0;
$('in-players').addEventListener('input', e => {
  $('players-out').textContent = e.target.value;
  $('players-err').textContent = '';
  clearTimeout(playersTimer);
  const fire = () => {
    if (ui.pending) { playersTimer = setTimeout(fire, 150); return; } // send() scarterebbe il comando
    playersTimer = 0;
    send({ type: 'setPlayers', n: Number($('in-players').value) });
  };
  playersTimer = setTimeout(fire, 300);
});

let autoRole = ''; // posto per cui il ruolo di polizia è già stato chiesto da solo
function renderLobby() {
  $('lobby-code').textContent = roomCode;
  $('invite-link').value = roomCode ? `${location.origin}/?stanza=${roomCode}` : '';
  $('btn-copy').disabled = !roomCode;
  const N = S.maxPlayers;
  const host = S.host === S.me?.id;
  show($('players-host'), host);
  show($('players-guest'), !host);
  $('players-guest').textContent = `Partita da ${N} giocatori`;
  // il cursore torna al valore del server solo a riposo: niente salti mentre lo si trascina
  if (!playersTimer && !ui.pending) { $('in-players').value = N; $('players-out').textContent = N; }
  $('players-why').textContent = `Siete ${N}: 1 Jack e ${N - 1} poliziotti. Le pedine della polizia senza giocatore diventano pattuglie false.`;
  const list = $('seats');
  list.replaceChildren();
  for (let i = 0; i < Math.max(N, S.seats.length); i++) {
    const p = S.seats[i];
    const li = document.createElement('li');
    if (!p) { li.className = 'free'; li.textContent = 'Posto libero'; list.appendChild(li); continue; }
    const name = document.createElement('strong');
    name.textContent = p.name + (p.id === S.me?.id ? ' (tu)' : '');
    const meta = document.createElement('span');
    const colors = p.role === 'police' ? p.colors || [] : [];
    meta.textContent = [
      p.role === 'jack' ? 'Jack' : p.role === 'police' ? 'Polizia' : 'Sceglie il ruolo',
      i === 0 ? 'ha creato la stanza' : null,
      live(p) ? 'connesso' : 'disconnesso',
    ].filter(Boolean).join(', ');
    li.className = live(p) ? '' : 'off';
    li.append(name, meta);
    if (colors.length) { // la pedina colorata è solo un indizio visivo: il ruolo è nel testo
      const mini = document.createElement('span');
      mini.className = 'mini';
      for (const c of colors) {
        const img = document.createElement('img');
        img.src = TOKEN_SRC(`poliziotto-${c}`);
        img.alt = '';
        img.width = img.height = 26;
        mini.appendChild(img);
      }
      li.appendChild(mini);
    }
    list.appendChild(li);
  }
  const jackTaken = S.seats.some(p => p.role === 'jack' && p.id !== S.me?.id);
  // chi entra con Jack già preso fa il poliziotto: la pedina la assegna il server
  if (joined && S.me && !S.me.role && jackTaken && !ui.pending && autoRole !== S.me.id) { autoRole = S.me.id; send({ type: 'role', role: 'police' }); }
  $('role-jack').setAttribute('aria-pressed', isJack());
  $('role-police').setAttribute('aria-pressed', isPolice());
  $('role-jack').disabled = jackTaken || ui.pending;
  $('role-jack').title = jackTaken ? 'Jack è già stato scelto' : '';
  $('role-police').disabled = ui.pending;

  const free = N - S.seats.length;
  const missing = free > 0 ? `Mancano ${free === 1 ? '1 giocatore' : `${free} giocatori`}: siete ${S.seats.length} su ${N}.`
    : !S.seats.some(p => p.role === 'jack') ? 'Serve un giocatore che interpreti Jack.'
      : S.seats.some(p => !p.role) ? 'Tutti devono scegliere un ruolo.' : '';
  show($('btn-start'), host);
  $('btn-start').disabled = !!missing || ui.pending;
  $('start-hint').textContent = host ? missing : `In attesa che ${seatName(S.host)} avvii la partita.`;
}

// ---------- interazione: cosa posso muovere e dove ----------
function interaction() {
  const L = S.legal || {};
  const it = { targets: new Map(), movable: new Set(), pulse: false, expect: null, needsPiece: false };
  const add = (nodes, fn) => nodes.forEach(n => it.targets.set(n, () => fn(n)));
  switch (S.phase) {
    case 'HIDEOUT':
      if (L.hideout) { it.expect = 'num'; it.pulse = true; add(L.hideout, num => send({ type: 'hideout', num })); }
      break;
    case 'PATROL_PLACE':
      if (L.patrol) {
        it.expect = 'cross'; it.needsPiece = true;
        L.patrolTokens.forEach(t => it.movable.add(`pat:${t}`)); // il tuo colore e i falsi
        const token = ui.selected?.startsWith('pat:') && ui.selected.slice(4);
        const theirs = new Set(S.patrols.filter(p => !L.patrolTokens.includes(p.token)).map(p => p.pos)); // non si scalza un collega
        if (token) add(L.patrol.filter(n => !theirs.has(n)), pos => send({ type: 'patrol', token, pos }, { key: ui.selected, node: pos }));
      }
      break;
    case 'CRIME':
      if (L.kill) {
        it.expect = 'num';
        add(L.kill.filter(n => !ui.kills.includes(n)), num => {
          ui.kills = [...ui.kills, num];
          if (ui.kills.length === L.killCount) send({ type: 'kill', targets: ui.kills });
          else render();
        });
      }
      break;
    case 'WOMEN_MOVE':
      if (L.moveWoman) {
        it.expect = 'num'; it.needsPiece = true;
        S.whitePawns.forEach((n, i) => { if (L.moveWoman[n]) it.movable.add(`w:${i}`); });
        const from = it.movable.has(ui.selected) ? pieceAt.get(ui.selected) : null;
        if (from != null) add(L.moveWoman[from], to => send({ type: 'moveWoman', from, to }, { key: ui.selected, node: to }));
      }
      break;
    case 'PATROL_PEEK':
      if (L.peek) { it.expect = 'cross'; add(L.peek, pos => send({ type: 'peekPatrol', pos })); }
      break;
    case 'HUNT_JACK':
      if (L.jack) {
        it.expect = 'num';
        it.movable.add('jack');
        if (ui.mode !== 'carriage') add(L.jack[ui.mode], n => send({ type: 'jackMove', mode: ui.mode, path: [n] }, { key: 'jack', node: n }));
        else {
          // carrozza: si sceglie l'arrivo; la tappa si chiede solo se ce n'è più d'una (finisce nel taccuino)
          const go = (mid, end) => send({ type: 'jackMove', mode: 'carriage', path: [mid, end] }, { key: 'jack', node: end });
          add([...new Set(L.jack.carriage.map(p => p[1]))], end => {
            const mids = viaFor(end);
            if (mids.length === 1) go(mids[0], end); else openVia(end, mids, go);
          });
          it.kbd = [...L.jack.carriage].sort((a, b) => a[1] - b[1] || a[0] - b[0])
            .map(([mid, end]) => [`${end}<${mid}`, `Numero ${end} (via ${mid})`, () => go(mid, end)]);
        }
      }
      break;
    case 'HUNT_POLICE_MOVE':
      if (L.policeMove) {
        const key = `pol:${L.policeMove.color}`;
        it.expect = 'cross';
        it.movable.add(key);
        add(L.policeMove.to, to => send({ type: 'policeMove', to }, { key, node: to }));
      }
      break;
    case 'HUNT_POLICE_ACT':
      if (L.investigate) {
        it.expect = 'num';
        if (ui.inv === 'search') add(L.investigate.search, num => send({ type: 'search', num }));
        if (ui.inv === 'arrest') add(L.investigate.arrest, num => send({ type: 'arrest', num }));
      }
      break;
  }
  return it;
}

// Motivo leggibile per un rilascio vietato.
// ponytail: il server non espone perché una destinazione manca da `legal`, quindi
// "fuori portata" e "strada bloccata" restano accorpati (vedi report).
function reason(key, node, it) {
  const ph = S.phase;
  if (!it.movable.has(key)) {
    if (key.startsWith('pat:') && ph === 'PATROL_PLACE' && isPolice()) return lockedWhy(key.slice(4));
    if (key.startsWith('pol:')) {
      if (!isPolice()) return 'Le pedine della polizia non sono tue.';
      if (ph === 'HUNT_POLICE_MOVE') return `Non è il tuo turno: ora muove ${copName(S.turnColor)}.`;
      return 'Non è il tuo turno: i poliziotti si muovono dopo Jack.';
    }
    if (key.startsWith('w:')) {
      if (ph !== 'WOMEN_MOVE') return 'Le pedine bianche si spostano solo quando Jack attende.';
      return isJack() ? 'Le pedine bianche le muove la polizia.' : 'Questa pedina si è già mossa.';
    }
    if (key.startsWith('pat')) return isPolice() ? 'Le pattuglie si dispongono solo prima del delitto.' : 'Le pattuglie le dispone la polizia.';
    if (key.startsWith('fd:')) return 'Le donne coperte restano dove sono.';
    return 'Non è il tuo turno.';
  }
  if (it.expect === 'cross' && typeof node === 'number') return 'Qui serve un incrocio (quadrato scuro), non un numero.';
  if (it.expect === 'num' && typeof node === 'string') return ph === 'HUNT_JACK' ? 'Jack si muove solo sui numeri.' : 'Qui serve un numero, non un incrocio.';
  switch (ph) {
    case 'HUNT_JACK': return ui.mode === 'carriage' ? 'In carrozza l\'arrivo è un numero a due passi da Jack.'
      : ui.mode === 'lantern' ? 'Con la lanterna attraversi un isolato fino a un numero sul suo bordo.'
      : 'Destinazione fuori portata o strada bloccata da un poliziotto.';
    case 'HUNT_POLICE_MOVE': return 'Destinazione fuori portata: al massimo due incroci, non occupati.';
    case 'WOMEN_MOVE': return 'Destinazione vietata: non adiacente, occupata, accanto a una pattuglia o su una scena del crimine.';
    case 'PATROL_PLACE': {
      const other = S.patrols.find(p => p.pos === node);
      return other ? `Lì c'è già una pattuglia: ${lockedWhy(other.token)}` : 'Le pattuglie vanno su un incrocio.';
    }
    default: return 'Destinazione non valida.';
  }
}

const hooks = {
  canDrag: () => !ui.pending,
  isTarget: node => { const it = interaction(); return it.movable.has(ui.selected) && it.targets.has(node); },
  discClass,
  onDragStart(key) { ui.selected = key; ui.kbdTarget = null; render(); },
  onDrop(key, node, pt) {
    const it = interaction();
    if (node === undefined) { render(); return; }               // annullato
    const res = $('reserve').getBoundingClientRect();
    const onReserve = pt && !$('reserve').hidden && pt.x >= res.left && pt.x <= res.right && pt.y >= res.top && pt.y <= res.bottom;
    if (onReserve && key.startsWith('pat:') && it.movable.has(key)) {
      if (S.patrols.some(p => p.token === key.slice(4))) send({ type: 'patrol', token: key.slice(4), pos: null });
      else render();
      return;
    }
    if (node == null) { toast('Rilascia la pedina su un bersaglio evidenziato.'); render(); return; }
    if (it.movable.has(key) && it.targets.has(node)) {
      // la pedina è già sotto il dito: niente scivolata dall'origine (gli altri client la vedono scivolare)
      ui.dropped = key;
      requestAnimationFrame(() => requestAnimationFrame(() => { ui.dropped = null; }));
      it.targets.get(node)();
      return;
    }
    board.flashBad(node);
    toast(reason(key, node, it));
    render();
  },
  onTap(key, cx, cy) {
    if (ui.pending) return;
    const it = interaction();
    if (key && it.movable.has(key)) { ui.selected = ui.selected === key ? null : key; render(); return; }
    const node = key && it.targets.has(pieceAt.get(key)) ? pieceAt.get(key) : board.nearest(cx, cy, n => it.targets.has(n));
    if (node == null) return;
    if (key?.startsWith('pat:') && !it.movable.has(key)) { toast(reason(key, node, it)); return; }
    // una mossa è irreversibile: col tocco serve prima la pedina (il drag la seleziona da sé)
    if (it.movable.size && !it.movable.has(ui.selected)) { toast('Prima tocca la pedina, poi la destinazione.'); return; }
    it.targets.get(node)();
  },
};

// ---------- pannelli di gioco ----------
function turnText() {
  const ph = S.phase, me = S.me || {};
  const jackName = S.seats.find(p => p.role === 'jack')?.name || 'Jack';
  const c = S.turnColor, owner = c && ownerOf(c);
  const mine = owner && owner.id === me.id;
  switch (ph) {
    case 'HIDEOUT': return isJack() ? ['Scegli il covo', 'Scegli uno dei numeri evidenziati. Solo tu vedrai la posizione del covo.'] : ['Jack sta scegliendo il covo', `${jackName} sceglie in segreto dove nascondersi.`];
    case 'WOMEN_PLACE': return isJack() ? ['Posiziona le donne', 'Premi Posiziona per mettere le donne coperte sui numeri rossi.'] : ['Ora tocca a Jack', `${jackName} posiziona le donne coperte.`];
    case 'PATROL_PLACE': return isPolice() ? ['Disponete le pattuglie', `Trascina il tuo gettone e quelli falsi sugli incroci contornati di giallo: servono tutti e ${PATROL_N}.${S.legal?.patrolCover?.length ? ' Gli incroci segnati "da coprire" vanno coperti.' : ''} Poi premi Conferma pattuglie.`] : ['Ora tocca alla polizia', 'La polizia dispone le pattuglie coperte.'];
    case 'WOMEN_REVEAL': return isJack() ? ['Rivela le vittime', 'Premi Rivela: le donne marcate diventano pedine bianche.'] : ['Ora tocca a Jack', `${jackName} sta per rivelare le potenziali vittime.`];
    case 'CRIME': {
      if (!isJack()) return ['Jack decide', `Ora ${ROMAN[S.hour - 1]}. ${jackName} colpisce o attende.`];
      const n = S.legal?.killCount || 1;
      const hint = n === 2 ? `Clicca due pedine bianche in ordine: la seconda è la partenza della fuga${ui.kills.length ? ` (scelta: ${ui.kills[0]})` : ''}.` : 'Clicca la pedina bianca da colpire.';
      return ['Colpisci o attendi', `${hint}${S.legal?.wait ? ' Oppure premi Attendi.' : ' All\'ora V devi colpire.'}`];
    }
    case 'WOMEN_MOVE': return isPolice() ? ['Spostate le pedine bianche', 'Trascina ogni pedina bianca su un numero adiacente libero, una volta ciascuna.'] : ['Ora tocca alla polizia', 'La polizia sposta le pedine bianche.'];
    case 'PATROL_PEEK': return isJack() ? ['Scopri una pattuglia', 'Clicca una pattuglia coperta per vedere se è vera, oppure salta.'] : ['Ora tocca a Jack', `${jackName} può scoprire una pattuglia.`];
    case 'HUNT_JACK': {
      if (!isJack()) return ['Jack si muove nell\'ombra', 'Attendete che Jack completi la sua mossa segreta.'];
      const how = ui.mode === 'carriage' ? 'Carrozza: porta Jack direttamente all\'arrivo, a due numeri di distanza. Se ci arrivi da più strade, scegli da dove passare.'
        : ui.mode === 'lantern' ? 'Lanterna: attraversa l\'isolato fino a un numero sul suo bordo.' : 'A piedi: un numero vicino. Torna al covo per vincere la notte.';
      return ['Muovi Jack', `Trascina Jack, oppure tocca Jack e poi la destinazione. ${how}`];
    }
    case 'HUNT_POLICE_MOVE': return mine ? ['Muovi il tuo poliziotto', 'Trascinalo (o toccalo e poi tocca l\'incrocio) fino a due incroci di distanza, oppure premi Resta fermo.'] : [`Ora tocca a ${copName(c)}`, `${copName(c)} muove il suo poliziotto.`];
    case 'HUNT_POLICE_ACT': return mine ? ['Tocca a te indagare', 'Premi INVESTIGARE: cerca indizi sui numeri evidenziati o tenta un arresto.'] : [`Ora indaga ${copName(c)}`, `${copName(c)} cerca indizi o tenta un arresto.`];
    case 'NIGHT_END': return ['La notte è finita', 'Jack è rientrato al covo. Chiunque può avviare la notte seguente.'];
    case 'GAME_OVER': return [S.winner === 'jack' ? 'Vince Jack' : 'Vince la polizia', S.reason || ''];
    default: return ['', ''];
  }
}

function renderPanel(it) {
  const L = S.legal || {};
  // testata: La Cronaca Nera per Jack, La Gazzetta di Whitechapel per la polizia
  const paper = isJack() ? 'jack' : 'police';
  if ($('engraving').dataset.paper !== paper) {
    $('engraving').dataset.paper = paper;
    $('engraving').src = `/assets/pannello/incisione-${paper}.webp`;
    $('masthead').textContent = isJack() ? 'La Cronaca Nera' : 'La Gazzetta di Whitechapel';
    $('edition').textContent = isJack() ? 'Taccuino di Jack' : 'Bollettino di polizia';
  }
  // a NIGHT_END il server ha già avanzato `night`
  $('st-night').textContent = S.phase === 'NIGHT_END' ? `${S.night - 1} conclusa` : `${S.night} di 4`;
  $('st-hour').textContent = ROMAN[(S.hour || 1) - 1];
  $('st-moves').textContent = `${S.movesUsed}/${MAX_MOVES}`;
  const [title, hint] = turnText();
  $('turn-title').textContent = title;
  $('turn-hint').textContent = hint;

  const dis = b => { b.disabled = ui.pending; return b; };
  show(dis($('a-wait')), L.wait !== undefined);
  $('a-wait').disabled = !L.wait || ui.pending;
  show(dis($('a-kill-reset')), ui.kills.length > 0);
  show(dis($('a-peek-skip')), !!L.peek);
  show(dis($('a-stay')), !!L.policeMove);
  show(dis($('a-next')), !!L.nextNight);

  // Jack
  show($('jack'), isJack());
  if (isJack()) {
    $('a-place').disabled = !L.placeWomen || ui.pending;
    $('a-reveal').disabled = !L.revealWomen || ui.pending;
    $('n-carriage').textContent = `×${S.specials?.carriage ?? 0}`;
    $('n-lantern').textContent = `×${S.specials?.lantern ?? 0}`;
    for (const b of document.querySelectorAll('.mode')) {
      const m = b.dataset.mode;
      b.setAttribute('aria-pressed', ui.mode === m);
      b.disabled = m !== 'foot' && !(S.specials?.[m] > 0);
    }
    $('jk-hideout').textContent = S.hideout ?? 'non scelto';
    $('jk-count').textContent = `${S.movesUsed}/${MAX_MOVES}`;
    $('jk-notebook').textContent = S.notebook?.length && S.phase !== 'NIGHT_END' ? S.notebook.join(' - ') : 'vuoto';
    fillHistory($('jk-history'), S.history || []);
  }

  // riserva pattuglie
  show($('reserve'), !!L.patrol);
  if (L.patrol) {
    buildReserve();
    for (const b of $('reserve-tokens').children) {
      const t = b.dataset.token, placed = S.patrols.find(p => p.token === t);
      const locked = !L.patrolTokens.includes(t);
      b.classList.toggle('placed', !!placed);
      b.setAttribute('aria-disabled', locked);
      b.setAttribute('aria-pressed', ui.selected === `pat:${t}`);
      b.querySelector('small').textContent = [locked && 'non tua', placed ? `su ${placed.pos.slice(1)}` : !locked && 'in riserva'].filter(Boolean).join(', ');
    }
    $('a-confirm-patrols').disabled = S.patrols.length !== PATROL_N || ui.pending;
  }

  // poliziotti: prima si muovono tutti in ordine, poi indagano nello stesso ordine
  const act = S.phase === 'HUNT_POLICE_ACT';
  const hunt = !!S.order && (act || S.phase === 'HUNT_POLICE_MOVE');
  const now = hunt ? S.order.indexOf(S.turnColor) : -1;
  show($('police-turns'), !!S.order); // tutta la notte: il Capo resta segnalato
  if (S.order) {
    $('police-seq').replaceChildren(...S.order.map((c, i) => {
      const li = document.createElement('li');
      li.className = [i === now && 'now', c === S.chief && 'chief'].filter(Boolean).join(' ');
      if (i === now) li.setAttribute('aria-current', 'step');
      const img = document.createElement('img'); // il nome è nel testo: la pedina colorata è decorativa
      img.src = TOKEN_SRC(`poliziotto-${c}`);
      img.alt = '';
      img.width = img.height = 26;
      const name = document.createElement(c === S.chief ? 'strong' : 'span');
      name.textContent = copName(c) + (S.me?.colors?.includes(c) ? ' (tu)' : '') + (c === S.chief ? ' · Capo' : '');
      const st = document.createElement('small');
      st.className = 'stamp-small';
      if (hunt) st.textContent = i < now ? (act ? 'Ha indagato' : 'Mosso') : i === now ? 'In corso' : act ? 'Mosso' : 'In attesa';
      li.append(img, name, st);
      return li;
    }));
  }
  show($('investigate'), hunt && isPolice());
  if (hunt) {
    const I = L.investigate;
    $('a-investigate').disabled = !I || ui.pending;
    $('a-investigate').setAttribute('aria-expanded', !!I && ui.inv !== null);
    $('a-investigate').classList.toggle('attn', !!I && ui.inv === null);
    $('inv-why').textContent = !act ? `Si indaga dopo che tutti i poliziotti si sono mossi (${now}/${S.order.length} mossi).`
      : I ? 'Tocca a te: indaga.' : `Ora indaga ${copName(S.turnColor)}.`;
    show($('inv-choices'), !!I && ui.inv !== null);
    show($('a-end'), !!I);
    if (I) {
      $('a-search').disabled = !I.search.length || ui.pending;
      $('a-arrest').disabled = !I.arrest.length || ui.pending;
      $('a-end').disabled = ui.pending;
    }
  }

  renderKeyboard(it);

  const players = $('players');
  players.replaceChildren(...S.seats.map(p => {
    const li = document.createElement('li');
    const turn = (p.role === 'jack' && ['HUNT_JACK', 'HIDEOUT', 'WOMEN_PLACE', 'WOMEN_REVEAL', 'CRIME', 'PATROL_PEEK'].includes(S.phase))
      || (S.turnColor && p.colors?.includes(S.turnColor));
    li.className = (live(p) ? '' : 'off') + (turn ? ' now' : '');
    const name = document.createElement(live(p) ? 'strong' : 'span');
    name.textContent = `${p.name}${p.id === S.me?.id ? ' (tu)' : ''}`;
    const st = document.createElement('small');
    st.className = 'stamp-small';
    st.textContent = [p.role === 'jack' ? 'Jack' : 'Polizia', turn && 'in corso', !live(p) && 'disconnesso'].filter(Boolean).join(' · ');
    li.append(name, ' ', st); // lo spazio tiene separati nome e ruolo per i lettori di schermo
    return li;
  }));

  const log = $('log');
  log.replaceChildren(...S.log.slice(-30).map(t => { const li = document.createElement('li'); li.textContent = t; return li; }));
  log.scrollTop = log.scrollHeight;
}

function fillHistory(list, nights) {
  list.replaceChildren(...nights.map(h => {
    const li = document.createElement('li');
    li.textContent = `Notte ${h.night}: ${(h.notebook || []).join(' - ') || 'nessuna mossa'}`;
    return li;
  }));
}

// select nativi: alternativa da tastiera al drag, ricostruiti solo se cambiano le opzioni
let kbdSig = '';
function renderKeyboard(it) {
  const pieces = it.needsPiece ? [...it.movable].filter(k => pieceAt.has(k) || k.startsWith('pat:')) : [];
  // voci: [valore, etichetta]; la carrozza ha una voce per ogni coppia tappa/arrivo
  const targets = it.kbd ?? [...it.targets.keys()]
    .sort((a, b) => String(a).localeCompare(String(b), 'it', { numeric: true })).map(n => [String(n), nodeLabel(n)]);
  show($('kbd'), targets.length > 0 || pieces.length > 0);
  const sig = JSON.stringify([pieces, targets, ui.selected]);
  if (sig !== kbdSig) {
    kbdSig = sig;
    const opt = (value, text) => { const o = document.createElement('option'); o.value = value; o.textContent = text; return o; };
    const ps = $('kbd-piece');
    show($('kbd-piece-field'), pieces.length > 0);
    ps.replaceChildren(opt('', 'Scegli la pedina'), ...pieces.map(k => opt(k, pieceTitle(k))));
    ps.value = ui.selected && pieces.includes(ui.selected) ? ui.selected : '';
    const ts = $('kbd-target');
    ts.replaceChildren(opt('', targets.length ? 'Scegli la destinazione' : 'Prima scegli la pedina'), ...targets.map(([v, t]) => opt(v, t)));
    ts.value = ui.kbdTarget != null && targets.some(([v]) => v === String(ui.kbdTarget)) ? String(ui.kbdTarget) : '';
  }
  $('kbd-target').disabled = !targets.length; // senza pedina scelta non ci sono destinazioni
  $('kbd-go').disabled = ui.pending || !$('kbd-target').value;
}
$('kbd-piece').addEventListener('change', e => { ui.selected = e.target.value || null; render(); });
$('kbd-target').addEventListener('change', e => {
  const v = e.target.value;
  ui.kbdTarget = v === '' ? null : /^\d+$/.test(v) ? Number(v) : v;
  render();
});
$('kbd-go').addEventListener('click', () => {
  const it = interaction(), n = ui.kbdTarget;
  const fn = it.kbd ? it.kbd.find(([v]) => v === n)?.[2] : it.targets.get(n);
  if (n != null && fn) { ui.kbdTarget = null; fn(); }
});

function pieceTitle(key) {
  if (key === 'jack') return 'Jack';
  if (key.startsWith('pol:')) return `Poliziotto di ${copName(key.slice(4))}`;
  if (key.startsWith('pat:')) return key.startsWith('pat:falso') ? `Pattuglia ${tokenLabel(key.slice(4)).toLowerCase()}` : `Pattuglia di ${copName(key.slice(4))}`;
  if (key.startsWith('w:')) return `Pedina bianca in ${pieceAt.get(key)}`;
  return key;
}
function discClass(key) {
  if (key.startsWith('pat@')) return 'covered';
  const t = key.slice(4);
  return t.startsWith('falso') ? 'fake' : `c-${t}`;
}

// ---------- plancia ----------
function renderBoard(it) {
  const P = [];
  pieceAt.clear();
  const opt = ui.carriageEnd != null ? { key: 'jack', node: ui.carriageEnd } : ui.optimistic;
  const put = (key, node, src, title, extra = {}) => {
    const n = opt?.key === key ? opt.node : node;
    const q = board.pos.get(n);
    if (!q) return;
    pieceAt.set(key, n);
    // un gettone di un collega non è un bersaglio anche se sta su un incrocio
    const locked = S.phase === 'PATROL_PLACE' && key.startsWith('pat:') && !it.movable.has(key);
    const cls = [extra.cls, it.movable.has(key) && 'movable', ui.selected === key && 'selected', locked && 'locked',
      (ui.optimistic?.key === key || (key === 'jack' && ui.carriageEnd != null)) && 'pending', it.targets.has(n) && !it.movable.has(key) && !locked && 'on-target', board.isDragging() && ui.selected === key && 'lifted', ui.dropped === key && 'no-anim'];
    P.push({ key, x: q.x, y: q.y, src, title, label: extra.label, cls: cls.filter(Boolean).join(' ') });
  };

  for (const n of S.womenFaceDown || []) put(`fd:${n}`, n, TOKEN_SRC('donna-vuoto'), `Donna coperta in ${n}`);
  (S.whitePawns || []).forEach((n, i) => put(`w:${i}`, n, TOKEN_SRC(`donna-${(i % 5) + 1}`), `Potenziale vittima in ${n}`,
    { cls: ui.kills.includes(n) ? 'chosen' : '' }));
  if (S.police) {
    const dim = PRE_HUNT.has(S.phase);
    if (!dim || S.phase === 'PATROL_PLACE') for (const c of COLORS) if (S.police[c]) put(`pol:${c}`, S.police[c], TOKEN_SRC(`poliziotto-${c}`),
      dim ? `Ultima posizione di ${copName(c)}: serve una pattuglia` : `${copName(c)}${c === S.turnColor ? ', di turno' : ''}`,
      { cls: dim ? 'dim' : c === S.turnColor ? 'turn' : '' });
  }
  for (const p of S.patrols || []) {
    if (!p.pos) continue;
    const key = p.token ? `pat:${p.token}` : `pat@${p.pos}`;
    const label = !p.token ? '?' : p.token.startsWith('falso') ? 'F' : 'P';
    const title = !p.token ? 'Pattuglia coperta' : p.token.startsWith('falso') ? 'Pattuglia falsa' : `Pattuglia di ${copName(p.token)}`;
    put(key, p.pos, '', title, { cls: `patrol ${discClass(key)}`, label });
  }
  if (S.jackPos != null) put('jack', S.jackPos, TOKEN_SRC('jack'), isJack() ? 'Jack, lo vedi solo tu' : 'Jack');
  board.setPieces(P);

  const L = S.legal || {};
  const inv = L.investigate && !ui.inv ? [...new Set([...L.investigate.search, ...L.investigate.arrest])] : [];
  // dalla notte 2: le ultime posizioni dei poliziotti ancora scoperte
  const cover = (L.patrolCover || []).filter(n => !S.patrols.some(p => p.pos === n));
  const kbdNode = typeof ui.kbdTarget === 'string' && ui.kbdTarget.includes('<') ? Number(ui.kbdTarget.split('<')[0]) : ui.kbdTarget;
  board.setNodeClasses({
    clue: S.clues || [], // verdi per tutti fino a fine notte; i "niente" si vedono solo nel popup
    inv,
    cover,
    slot: L.patrol || [], // incroci ammessi per le pattuglie: contorno giallo
    'kbd-focus': kbdNode != null ? [kbdNode] : [],
    target: [...it.targets.keys()],
  });
  // puntatore dei bersagli: coltello sulla vittima, lente e manette nell'indagine; attesa se non puoi agire
  const svg = $('board');
  svg.dataset.clic = S.phase === 'CRIME' ? 'coltello' : ui.inv === 'search' ? 'lente' : ui.inv === 'arrest' ? 'arresto' : '';
  svg.classList.toggle('waiting', !Object.keys(L).length && S.phase !== 'GAME_OVER');

  const data = board.data;
  board.setMarks(mk => {
    for (const c of S.crimeScenes || []) {
      const q = board.pos.get(c.num);
      const g = mk('g', { class: 'crime' });
      mk('circle', { cx: q.x, cy: q.y, r: 14 }, g);
      mk('text', { x: q.x, y: q.y - 15 }, g).textContent = ROMAN[c.night - 1];
    }
    if (S.hideout != null) {
      const q = board.pos.get(S.hideout);
      // il numero del covo diventa una casetta: S.hideout arriva solo nella vista di Jack (e a fine partita)
      const g = mk('g', { class: 'hideout', transform: `translate(${q.x} ${q.y})` });
      mk('path', { d: 'M0 -14 L14 -2 H10.5 V11 H-10.5 V-2 H-14 Z' }, g);
      mk('text', { y: 7.5 }, g).textContent = S.hideout;
    }
    if (S.phase === 'GAME_OVER') {
      for (const h of finalNights()) {
        const pts = (h.notebook || []).map(n => board.pos.get(n)).filter(Boolean);
        mk('polyline', { class: `path${h.night === S.night ? ' last' : ''}`, points: pts.map(p => `${p.x},${p.y}`).join(' ') });
      }
    }
    ui.kills.forEach((n, i) => {
      const q = board.pos.get(n);
      mk('text', { class: 'order', x: q.x + 14, y: q.y - 12 }, undefined).textContent = String(i + 1);
    });
    // carrozza: percorso Jack -> tappa -> arrivo in anteprima
    for (const [mid, end] of previewPairs()) {
      const pts = [S.jackPos, mid, end].map(n => board.pos.get(n));
      const cls = ui.viaHover != null && ui.viaHover !== mid ? ' off' : ''; // nel popup: la tappa puntata in evidenza
      mk('polyline', { class: `via${cls}`, points: pts.map(p => `${p.x},${p.y}`).join(' ') });
      mk('circle', { class: `via-stop${cls}`, cx: pts[1].x, cy: pts[1].y, r: 15 });
    }
    for (const n of cover) {
      const q = board.pos.get(n);
      mk('circle', { class: 'cover-ring', cx: q.x, cy: q.y, r: 25 }); // più largo del poliziotto che ci sta sopra
      mk('text', { class: 'cover-label', x: q.x, y: q.y - 30 }).textContent = 'da coprire';
    }
    const tg = it.pulse ? mk('g', { class: 'pulse' }) : mk('g', { class: 'targets' });
    // pattuglie: ogni incrocio è valido, segnarli tutti coprirebbe la mappa (resta il verde al passaggio)
    if (S.phase !== 'PATROL_PLACE') for (const n of it.targets.keys()) {
      const q = board.pos.get(n);
      mk('circle', { class: 'tgt', cx: q.x, cy: q.y, r: typeof n === 'number' ? 13 : 10 }, tg);
      if (!it.pulse) mk('text', { class: 'tick', x: q.x + 10, y: q.y - 9 }, tg).textContent = '✓';
    }
    // pista: ora, mosse colorate per tipo, notte
    const pista = data.pista;
    const hourP = pista.filter(p => p.gruppo === 'ore')[(S.hour || 1) - 1];
    if (hourP) mk('circle', { class: 'track-hour', cx: hourP.x, cy: hourP.y, r: 11 });
    const moves = pista.filter(p => p.gruppo === 'mosse');
    const LETTER = { mossa: '', carriage: 'C', lantern: 'L', delitto: '†' };
    (S.track || []).forEach((type, i) => {
      const p = moves[i];
      if (!p) return;
      mk('circle', { class: `track-move t-${type}`, cx: p.x, cy: p.y, r: 10 });
      if (LETTER[type]) mk('text', { class: 'track-letter', x: p.x, y: p.y + 4 }).textContent = LETTER[type];
    });
    const nightP = pista.filter(p => p.gruppo === 'notti')[S.night - 1];
    if (nightP) mk('circle', { class: 'track-night', cx: nightP.x, cy: nightP.y, r: 17 });
  });
}

function finalNights() {
  const nights = [...(S.history || [])];
  if (S.notebook && !nights.some(h => h.night === S.night)) nights.push({ night: S.night, notebook: S.notebook });
  return nights;
}

// "Il percorso di Jack": covo e mosse di tutte le notti, aperto dalla fine della sequenza finale
function openPath() {
  $('final-title').textContent = S.winner === 'jack' ? 'Vince Jack' : 'Vince la polizia';
  $('final-reason').textContent = S.reason || '';
  $('final-hideout').textContent = S.hideout != null ? `Il covo era al numero ${S.hideout}.` : '';
  fillHistory($('final-path'), finalNights());
  $('final').showModal();
}
// la sequenza finale entra in coda dopo tutto il resto: l'arresto riuscito ha prima il suo video
function queueFinale() {
  // a scheda nascosta si aspetta: chi torna deve vedere l'esito, non solo i pulsanti
  if (S?.phase === 'GAME_OVER' && !ui.finalSeen && !scene && !queue.length && !document.hidden) { ui.finalSeen = true; queue.push({ kind: 'finale' }); }
}
document.addEventListener('visibilitychange', render);
// nuova partita (rematch) o ritorno in sala d'attesa: la sequenza si chiude e il tavolo riparte pulito
function endFinale() {
  ui.finalSeen = false;
  ui.ctx = '';
  queue.length = 0;
  if ($('final').open) $('final').close();
  if (scene?.e.kind === 'finale') { stopScene(); cs.close(); }
}

// ---------- render principale ----------
// ---------- modalità sviluppatore ----------
// Barra in alto: un pulsante per posto (il punto indica chi ha qualcosa da fare),
// "Riempi tavolo" in sala d'attesa, "Segui il turno" salta da solo al posto che deve agire.
const devBar = document.createElement('div');
devBar.id = 'devbar';
devBar.hidden = true;
document.body.appendChild(devBar);
let devFollow = pref.get('whitechapel-dev-follow', true);
function devEmit(payload) {
  socket.emit('dev', payload, res => { if (!res?.ok) toast(res?.error || 'Comando sviluppatore fallito.'); });
}
function devSwitch(id) {
  ui.ctx = ''; // azzera selezioni e popup del posto precedente
  devEmit({ action: 'switch', seatId: id });
}
function renderDev() {
  devBar.hidden = !S.dev;
  if (!S.dev) return;
  const me = S.dev.find(p => p.id === S.me?.id);
  if (devFollow && S.phase !== 'LOBBY' && me && !me.turn) {
    const next = S.dev.find(p => p.turn);
    if (next) { devSwitch(next.id); return; }
  }
  const label = document.createElement('strong');
  label.textContent = 'DEV';
  const btns = S.dev.map(p => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'devseat' + (p.turn ? ' turn' : '');
    b.setAttribute('aria-pressed', p.id === S.me?.id);
    b.textContent = `${p.name} · ${p.role === 'jack' ? 'Jack' : p.role === 'police' ? 'polizia' : 'senza ruolo'}`;
    b.title = p.turn ? 'Ha qualcosa da fare' : '';
    b.addEventListener('click', () => devSwitch(p.id));
    return b;
  });
  const follow = document.createElement('label');
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = devFollow;
  box.addEventListener('change', () => { devFollow = box.checked; pref.set('whitechapel-dev-follow', devFollow); render(); });
  follow.append(box, ' Segui il turno');
  const extra = [];
  if (S.phase === 'LOBBY') {
    const fill = document.createElement('button');
    fill.type = 'button';
    fill.textContent = 'Riempi tavolo';
    fill.addEventListener('click', () => devEmit({ action: 'fill' }));
    extra.push(fill);
  }
  devBar.replaceChildren(label, ...btns, ...extra, follow);
}

function render() {
  if (!S) return;
  if (ui.finalSeen && S.phase !== 'GAME_OVER') endFinale(); // prima del return della sala d'attesa
  renderDev();
  // puntatori del ruolo: dalla scelta del ruolo in sala d'attesa in poi (prima resta quello di sistema)
  document.body.classList.toggle('role-jack', S.me?.role === 'jack');
  document.body.classList.toggle('role-police', S.me?.role === 'police');
  if (S.phase === 'LOBBY') { screen('lobby'); renderLobby(); return; }
  screen('game');
  const ctx = `${S.phase}|${S.night}|${S.turnColor}|${S.hour}`;
  if (ctx !== ui.ctx) {
    ui.ctx = ctx;
    Object.assign(ui, { selected: null, carriageEnd: null, hover: null, kills: [], inv: null, kbdTarget: null });
    if (viaDlg.open) viaDlg.close();
    if (S.phase === 'HUNT_POLICE_ACT' && S.legal?.investigate) toast('Tocca a te indagare');
  }
  if (ui.mode !== 'foot' && !(S.specials?.[ui.mode] > 0)) ui.mode = 'foot';
  if (!board) return; // la plancia arriva da /api/board
  if (!ui.fitted) { ui.fitted = true; board.reset(); } // misura solo quando la plancia è visibile
  const it = interaction();
  renderBoard(it);
  renderPanel(it);
  renderInv();
  queueFinale();
  playNext();
}

// ---------- pulsanti di gioco ----------
const on = (id, fn) => $(id).addEventListener('click', fn);
on('a-place', () => send({ type: 'placeWomen' }));
on('a-reveal', () => send({ type: 'revealWomen' }));
on('a-wait', () => send({ type: 'wait' }));
on('a-kill-reset', () => { ui.kills = []; render(); });
on('a-peek-skip', () => send({ type: 'peekPatrol', pos: null }));
on('a-stay', () => send({ type: 'policeMove', to: S.police[S.turnColor] }));
on('a-next', () => send({ type: 'nextNight' }));
on('a-confirm-patrols', () => send({ type: 'confirmPatrols' }));
on('a-investigate', () => {
  if (ui.inv !== null) { ui.inv = null; render(); return; }
  ui.inv = 'search'; // il clic sulla mappa resta valido, come prima
  send({ type: 'investigate' }); // fa partire il video per tutti; il server lo emette una volta per turno
  render();
});
on('a-search', () => openInv('search'));
on('a-arrest', () => openInv('arrest'));
on('a-end', () => send({ type: 'endAction' }));
on('final-close', () => $('final').close());
const leave = () => { session.clear(); location.href = '/'; };
on('end-exit', leave);
on('end-path', openPath);
on('end-again', () => {
  $('end-status').textContent = '';
  if (S.legal?.rematch) send({ type: 'rematch' }); // la sequenza si chiude quando arriva il nuovo state
  else $('end-status').textContent = `In attesa che ${seatName(S.host)} faccia ripartire la partita.`;
});
on('exit-lobby', leave);
on('exit-game', () => { if (confirm('Uscire dalla stanza? Potrai rientrare solo con un nuovo posto, a partita non iniziata.')) leave(); });
for (const b of document.querySelectorAll('.mode')) {
  b.addEventListener('click', () => { ui.mode = b.dataset.mode; ui.kbdTarget = null; render(); });
}
for (const b of document.querySelectorAll('[data-zoom]')) {
  b.addEventListener('click', () => {
    if (!board) return;
    if (b.dataset.zoom === 'reset') board.reset(); else board.zoomAt(b.dataset.zoom === 'in' ? 1.3 : 1 / 1.3);
  });
}
document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return; // Esc chiude il dialog, non la scelta sotto
  if (e.key === 'Escape' && (ui.selected || ui.kills.length)) {
    Object.assign(ui, { selected: null, kills: [] });
    render();
  }
});

// riserva: ricostruita solo quando cambiano i colori in gioco (il focus sopravvive ai render)
const lockedWhy = t => (t.startsWith('falso') ? 'le pattuglie false le spostano i poliziotti.' : `questa la dispone ${copName(t)}.`);
let reserveSig = '';
function buildReserve() {
  const tokens = [...S.active, ...Array.from({ length: PATROL_N - S.active.length }, (_, i) => `falso${i + 1}`)];
  if (tokens.join() === reserveSig) return;
  reserveSig = tokens.join();
  $('reserve-tokens').replaceChildren(...tokens.map(reserveToken));
}
function reserveToken(t) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'token-btn';
  b.dataset.token = t;
  const disc = document.createElement('span');
  disc.className = `disc ${discClass(`pat:${t}`)}`;
  disc.textContent = t.startsWith('falso') ? 'F' : 'P';
  const name = document.createElement('span');
  name.textContent = tokenLabel(t);
  b.append(disc, name, document.createElement('small'));
  const locked = () => b.getAttribute('aria-disabled') === 'true';
  b.addEventListener('click', () => {
    if (locked()) { toast(`Pattuglia bloccata: ${lockedWhy(t)}`); return; }
    ui.selected = ui.selected === `pat:${t}` ? null : `pat:${t}`; render();
  });
  b.addEventListener('pointerdown', e => { if (!ui.pending && !locked()) board?.pressExternal(`pat:${t}`, '', e); });
  return b;
}

// focus perso (elemento sparito o disabilitato): torna al pannello
const refocus = () => setTimeout(() => {
  const a = document.activeElement;
  if (!a || a === document.body || a.disabled || !a.getClientRects().length) $('panel').focus();
});

// ---------- carrozza: scelta della tappa ----------
const viaDlg = $('via-dlg');
const viaFor = end => S.legal.jack.carriage.filter(p => p[1] === end).map(p => p[0]).sort((a, b) => a - b);
function openVia(end, mids, go) {
  ui.carriageEnd = end;
  $('via-grid').replaceChildren(...mids.map(m => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn';
    b.textContent = m;
    b.setAttribute('aria-label', `Passando dal numero ${m}`);
    b.addEventListener('click', () => { viaDlg.close(); go(m, end); });
    for (const ev of ['pointerenter', 'focus']) b.addEventListener(ev, () => { ui.viaHover = m; renderBoard(interaction()); });
    return b;
  }));
  viaDlg.showModal();
  // accanto all'arrivo, dentro lo schermo
  const r = document.querySelector(`[data-node="${end}"]`).getBoundingClientRect(), d = viaDlg.getBoundingClientRect();
  viaDlg.style.left = `${Math.max(8, Math.min(r.right + 12, innerWidth - d.width - 8))}px`;
  viaDlg.style.top = `${Math.max(8, Math.min(r.top - d.height / 2, innerHeight - d.height - 8))}px`;
  render();
}
viaDlg.addEventListener('close', () => { Object.assign(ui, { carriageEnd: null, viaHover: null }); render(); });
// clic sul velo: fuori dal riquadro del dialog (il padding del dialog non conta come "fuori")
const closeOutside = dlg => dlg.addEventListener('click', e => {
  const r = dlg.getBoundingClientRect();
  if (e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)) dlg.close();
});
closeOutside(viaDlg);
// coppie [tappa, arrivo] da disegnare: scelta da tastiera, tappa sotto il puntatore, arrivo aperto o sorvolato
function previewPairs() {
  const C = S.phase === 'HUNT_JACK' && ui.mode === 'carriage' && S.legal?.jack?.carriage;
  if (!C) return [];
  if (typeof ui.kbdTarget === 'string' && ui.kbdTarget.includes('<')) return [ui.kbdTarget.split('<').map(Number).reverse()];
  const end = ui.carriageEnd ?? ui.hover;
  if (end == null) return [];
  return C.filter(([, e]) => e === end);
}
$('board').addEventListener('pointermove', e => {
  if (!board || S?.phase !== 'HUNT_JACK' || ui.mode !== 'carriage' || ui.carriageEnd != null) return;
  const it = interaction();
  const n = board.nearest(e.clientX, e.clientY, x => it.targets.has(x));
  if (n !== ui.hover) { ui.hover = n; renderBoard(it); }
});

// ---------- regolamento ----------
// Frammento statico in public/regolamento.html, caricato alla prima apertura.
const rulesDlg = $('rules-dlg');
let rulesLoaded = false;
async function openRules() {
  rulesDlg.showModal();
  if (rulesLoaded) return;
  const body = $('rules-body');
  body.textContent = 'Caricamento del regolamento…';
  try {
    const r = await fetch('/regolamento.html');
    if (!r.ok) throw new Error(r.status);
    body.innerHTML = await r.text(); // file nostro, stessa origine
    rulesLoaded = true;
  } catch {
    body.textContent = 'Impossibile caricare il regolamento. Chiudi e riprova.';
  }
}
for (const b of document.querySelectorAll('.rules-open')) b.addEventListener('click', openRules);
on('rules-close', () => rulesDlg.close());
closeOutside(rulesDlg);

// ---------- popup d'indagine ----------
// La griglia nasce da crossSees della posizione del poliziotto, non da legal: legal si accorcia
// a ogni tentativo e sparisce al cambio turno, mentre gli esiti devono restare leggibili.
const invDlg = $('inv-dlg');
function openInv(mode) {
  const I = S.legal?.investigate;
  if (!I || !board) return;
  ui.inv = mode;
  const nums = [...(board.data.crossSees[I.from] || [])].sort((a, b) => a - b);
  ui.invDlg = { mode, color: I.color, tried: null, closing: null };
  invDlg.dataset.mode = mode;
  $('inv-title').textContent = mode === 'search' ? 'Cerca indizi' : 'Tenta un arresto';
  $('inv-hint').textContent = mode === 'search' ? 'Scegli un numero vicino al poliziotto. Al primo indizio la ricerca finisce.'
    : 'Un solo tentativo: se Jack è lì, la partita finisce.';
  $('inv-status').textContent = '';
  $('inv-grid').replaceChildren(...nums.map(n => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn inv-num';
    b.dataset.num = n;
    const big = document.createElement('span');
    big.textContent = n;
    b.append(big, document.createElement('small'));
    b.addEventListener('click', () => tryInv(n));
    return b;
  }));
  invDlg.showModal();
  render();
}
function tryInv(n) {
  if (ui.invDlg.mode === 'arrest') { invDlg.close(); send({ type: 'arrest', num: n }); return; } // l'esito lo racconta il video
  ui.invDlg.tried = n;
  send({ type: 'search', num: n });
}
function renderInv() {
  const d = ui.invDlg;
  if (!d || !invDlg.open) return;
  const I = S.phase === 'HUNT_POLICE_ACT' && S.turnColor === d.color ? S.legal?.investigate : null;
  const open = I ? I[d.mode] : [];
  const clues = S.clues || [], tried = S.searched?.[d.color] || [];
  for (const b of $('inv-grid').children) {
    const n = Number(b.dataset.num);
    const hit = clues.includes(n), miss = !hit && tried.includes(n);
    b.classList.toggle('hit', hit);
    b.classList.toggle('miss', miss);
    b.disabled = ui.pending || !open.includes(n);
    b.lastChild.textContent = hit ? (n === d.tried ? '✓ Jack è passato di qui!' : '✓ Indizio già trovato') : miss ? '× Nessuna traccia' : '';
  }
  if (d.tried != null && tried.includes(d.tried)) {
    $('inv-status').textContent = clues.includes(d.tried) ? `Numero ${d.tried}: Jack è passato di qui!` : `Numero ${d.tried}: nessuna traccia.`;
  }
  $('inv-end').disabled = !I || ui.pending;
  // turno finito (indizio trovato o numeri esauriti): l'esito resta in vista un attimo
  if (!I && !d.closing) d.closing = setTimeout(() => invDlg.close(), INV_CLOSE_MS);
  const a = document.activeElement;
  if (I && !ui.pending && (!invDlg.contains(a) || a.disabled)) (invDlg.querySelector('.inv-num:not(:disabled)') || $('inv-map')).focus();
}
invDlg.addEventListener('close', () => {
  clearTimeout(ui.invDlg?.closing);
  ui.invDlg = null;
  refocus();
  playNext(); // le cutscene aspettano che il popup si chiuda
});
on('inv-map', () => invDlg.close());
on('inv-end', () => { invDlg.close(); send({ type: 'endAction' }); });

// ---------- cutscene ----------
// Una coda sola per video e Capo. Lo stato sotto continua ad aggiornarsi: l'overlay copre, non blocca.
const cs = $('cutscene'), vid = $('cs-video');
const queue = [];
let scene = null; // { e, still, timer, outcome, autoMuted }
let capoAnims = []; // fuori da scene: il token resta dov'è atterrato durante la dissolvenza d'uscita
const cancelCapo = () => { capoAnims.forEach(a => a.cancel()); capoAnims = []; };
let audioOn = pref.get(AUDIO_KEY, true);
$('pref-cutscene').checked = pref.get(CUTSCENE_KEY, true);

function takeEvents(events = []) {
  const top = events.reduce((m, e) => Math.max(m, e.id), 0);
  if (lastEvent === null) { lastEvent = top; return; } // primo state: niente repliche
  for (const e of events) {
    if (e.id <= lastEvent) continue;
    if (e.kind === 'indizio') toast(`${copName(e.color)} trova una traccia al numero ${e.num}!`);
    // il rientro dell'ultima notte non ha scena sua: lo racconta la sequenza finale
    else if (VIDEO_KINDS.has(e.kind) || e.kind === 'capo' || (e.kind === 'rientro' && !e.final)) queue.push(e);
  }
  lastEvent = Math.max(lastEvent, top);
  if (queue.length > 2) queue.splice(1, queue.length - 2); // arretrati: il primo e l'ultimo
  playNext();
}

function caption(e) {
  switch (e.kind) {
    case 'covo': return 'Jack sparisce nella nebbia verso il suo covo…';
    case 'omicidio': return 'Un grido squarcia la notte';
    case 'carrozza': return 'Una carrozza sfreccia nel buio';
    case 'lanterna': return 'Una lanterna rischiara un vicolo';
    case 'investiga': return `${copName(e.color)} indaga…`;
    case 'arresto': return `${copName(e.color)} tenta l'arresto al ${e.num}…`;
    case 'capo': return S.me?.colors?.includes(e.color) ? 'Sei tu il Capo della polizia per questa notte'
      : `Notte ${e.night} · ${copName(e.color)} è il Capo della polizia`;
    case 'rientro': return 'Jack è tornato al suo covo…';
    case 'finale': return S.winner === 'jack' ? 'Jack svanisce nella nebbia, per sempre'
      : S.how === 'arresto' ? 'Jack lo Squartatore è in manette' : S.how === 'bloccato' ? 'Jack è circondato, senza vie di fuga'
        : 'L\'alba sorprende Jack lontano dal covo';
    default: return '';
  }
}
const outcome = (e, still) => (e.success ? 'JACK È PRESO!' : still ? 'A vuoto.' : '…a vuoto.');
const setCaption = t => { $('cs-caption').textContent = t; };
// cutscene spente: la stessa notizia in un toast
function brief(e) {
  if (e.kind === 'arresto') return `${caption(e)} ${outcome(e, true)}`;
  if (e.kind === 'capo') return S.me?.colors?.includes(e.color) ? 'Sei tu il Capo della polizia per questa notte'
    : `${copName(e.color)} è il Capo della polizia per questa notte`;
  return caption(e);
}

// unico punto di uscita dalla coda: a cutscene spente niente overlay, tranne gli esiti (vittoria della notte, fine partita)
const OUTCOMES = new Set(['rientro', 'finale']);
function playNext() {
  if (scene) return;
  while (queue.length && !$('pref-cutscene').checked && !OUTCOMES.has(queue[0].kind)) toast(brief(queue.shift()));
  if (queue.length && !invDlg.open) startScene(queue.shift());
}
function startScene(e) {
  const still = document.hidden || matchMedia(REDUCE).matches;
  const capo = e.kind === 'capo';
  scene = { e, still };
  resetStage();
  cs.classList.toggle('capo', capo);
  cs.classList.toggle('still', still);
  show(vid, !capo);
  show($('cs-token'), capo);
  show($('cs-sub'), capo);
  $('cs-sub').textContent = 'Muove e indaga per primo';
  setCaption(caption(e));
  syncAudio();
  if (!cs.open) { cs.showModal(); socket.emit('busy', true); } // i bot aspettano chi guarda
  if (capo) { drawCapo(scene); return; }
  if (e.kind === 'finale') paperImg(); // il giornale si carica mentre gira il video
  if (!$('pref-cutscene').checked) { if (e.kind === 'finale') showPaper(); else showWin(); return; } // qui arrivano solo gli esiti
  const clip = e.kind === 'rientro' ? 'covo' : e.kind === 'finale' ? FINAL_CLIP[winSide()] : e.kind;
  vid.poster = `/assets/video/${clip}.jpg?v=2`;
  if (still) { stillFrame(scene); return; }
  vid.src = videoBlobs.get(clip) || `/assets/video/${clip}.mp4?v=2`;
  armStall(scene);
  playVideo(scene);
}
// poster fermo con la didascalia: movimento ridotto, scheda nascosta o video non riproducibile
function stillFrame(sc) {
  clearTimeout(sc.timer);
  sc.still = true;
  vid.removeAttribute('src');
  vid.load();
  if (sc.e.kind === 'arresto') { setCaption(`${caption(sc.e)} ${outcome(sc.e, true)}`); cs.classList.toggle('caught', !!sc.e.success); sc.outcome = true; }
  sc.timer = setTimeout(afterVideo, STILL_MS);
}
// fine, salto o blocco del video: gli esiti (arresto, vittoria) non si saltano
function afterVideo() {
  if (!scene) return;
  if (scene.e.kind === 'finale') advanceFinale();
  else if (scene.e.kind === 'arresto' && !scene.outcome) showOutcome();
  else if (scene.e.kind === 'rientro' && !scene.won) showWin();
  else endScene();
}
// vittoria al covo, per tutti: messaggio e coriandoli (col movimento ridotto solo la dissolvenza)
function showWin() {
  clearTimeout(scene.timer);
  scene.won = true;
  vid.pause();
  show(vid, false);
  cs.classList.remove('caught');
  cs.classList.add('win');
  const { night } = scene.e;
  setCaption(isJack() ? 'HO VINTO!' : `Jack ha vinto la notte ${night}`);
  $('cs-sub').textContent = `La notte ${night} è tua`;
  show($('cs-sub'), isJack());
  const reduce = matchMedia(REDUCE).matches;
  const enter = reduce ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }];
  for (const el of [$('cs-caption'), $('cs-sub')]) el.animate(enter, { duration: WIN_IN_MS, easing: EASE_OUT });
  if (!reduce && !document.hidden) confetti();
  scene.timer = setTimeout(endScene, WIN_MS);
}
let confettiRaf = 0;
function confetti() {
  const cv = $('cs-confetti'), ctx = cv.getContext('2d'), dpr = devicePixelRatio || 1;
  const w = innerWidth, h = innerHeight, R = Math.random;
  cv.width = w * dpr; cv.height = h * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const bits = Array.from({ length: CONFETTI_N }, () => ({
    x: R() * w, y: -20 - R() * h * 0.4, vy: (h * (0.35 + R() * 0.35)) / 1000, vx: (R() - 0.5) * 0.05,
    sway: 8 + R() * 26, freq: 0.002 + R() * 0.003, ph: R() * 6.3, rot: R() * 6.3, spin: (R() - 0.5) * 0.01,
    w: 6 + R() * 6, h: 3 + R() * 4, c: CONFETTI_COLORS[(R() * CONFETTI_COLORS.length) | 0],
  }));
  const t0 = performance.now();
  const frame = now => {
    const t = now - t0;
    ctx.clearRect(0, 0, w, h);
    if (t >= CONFETTI_MS) { confettiRaf = 0; return; }
    ctx.globalAlpha = Math.min(1, (CONFETTI_MS - t) / 400); // si spengono negli ultimi 400 ms
    for (const b of bits) {
      ctx.save();
      ctx.translate(b.x + b.vx * t + Math.sin(b.ph + t * b.freq) * b.sway, b.y + b.vy * t);
      ctx.rotate(b.rot + b.spin * t);
      ctx.scale(1, Math.cos(b.ph + t * b.freq * 3)); // il foglietto che si gira cadendo
      ctx.fillStyle = b.c;
      ctx.fillRect(-b.w / 2, -b.h / 2, b.w, b.h);
      ctx.restore();
    }
    confettiRaf = requestAnimationFrame(frame);
  };
  confettiRaf = requestAnimationFrame(frame);
}
function stopConfetti() {
  cancelAnimationFrame(confettiRaf);
  confettiRaf = 0;
  const cv = $('cs-confetti');
  cv.getContext('2d').clearRect(0, 0, cv.width, cv.height);
}
async function playVideo(sc) {
  vid.muted = !audioOn;
  try { await vid.play(); return; } catch (err) {
    if (scene !== sc) return; // saltata nel frattempo (AbortError)
    if (err.name !== 'NotAllowedError' || vid.muted) { stillFrame(sc); return; }
  }
  sc.autoMuted = true; // autoplay con audio bloccato: riprova muto
  vid.muted = true;
  syncAudio();
  try { await vid.play(); } catch { if (scene === sc) stillFrame(sc); }
}
// rettangolo a schermo di un elemento, solo se è davvero in vista
function onScreen(el) {
  const r = el?.getBoundingClientRect();
  return r && r.width && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth ? r : null;
}
// Capo: dalla tavola verso lo schermo, giro a moneta, ritorno al suo posto (o al segno Capo del pannello).
// Solo transform e opacity, via WAAPI; il tab nascosto o il movimento ridotto passano dal fermo immagine.
function drawCapo(sc) {
  const box = $('cs-token'), img = box.firstElementChild, c = sc.e.color;
  box.className = `cs-token c-${c}`;
  img.src = TOKEN_SRC(`poliziotto-${c}`);
  if (sc.still) { cs.classList.add('drawn'); sc.timer = setTimeout(endScene, STILL_MS); return; }
  const pos = S.police?.[c];
  const from = pos != null ? onScreen(document.querySelector(`[data-piece="pol:${c}"]`) || document.querySelector(`[data-node="${pos}"]`)) : null;
  const to = from || onScreen(document.querySelector('#police-seq .chief img'));
  const home = box.getBoundingClientRect(); // al centro, senza transform
  const at = r => (r ? `translate(${r.left + r.width / 2 - home.left - home.width / 2}px, ${r.top + r.height / 2 - home.top - home.height / 2}px) scale(${Math.max(r.width, 20) / home.width})` : 'scale(0.6)');
  cancelCapo();
  capoAnims = [
    box.animate([{ transform: at(from), opacity: from ? 1 : 0 }, { transform: 'none', opacity: 1 }],
      { duration: CAPO_IN_MS, easing: EASE_OUT, fill: 'both' }),
    img.animate([{ transform: 'rotateY(0deg)' }, { transform: `rotateY(${CAPO_TURNS * 360}deg)` }],
      { duration: CAPO_FLIP_MS, delay: CAPO_IN_MS, easing: EASE_OUT, fill: 'both' }),
  ];
  sc.timer = setTimeout(() => {
    cs.classList.add('drawn'); // il testo arriva mentre la moneta rallenta
    sc.timer = setTimeout(() => {
      cs.classList.remove('drawn');
      capoAnims.push(box.animate([{ transform: 'none', opacity: 1 }, { transform: at(to), opacity: to ? 1 : 0 }],
        { duration: CAPO_OUT_MS, easing: EASE_IN_OUT, fill: 'forwards' }));
      sc.timer = setTimeout(endScene, CAPO_OUT_MS);
    }, CAPO_FLIP_MS * 0.4 + CAPO_HOLD_MS);
  }, CAPO_IN_MS + CAPO_FLIP_MS * 0.6);
}
function showOutcome() {
  clearTimeout(scene.timer);
  scene.outcome = true;
  vid.pause();
  setCaption(outcome(scene.e));
  cs.classList.toggle('caught', !!scene.e.success);
  scene.timer = setTimeout(endScene, OUTCOME_MS);
}
// ---------- fine partita ----------
// Ultima scena della coda: video a tutto schermo, prima pagina sbattuta sul tavolo, esito personale,
// dissolvenza al nero con THE END, poi Gioca ancora / Esci. Clic ed Esc accorciano ogni passo,
// ma l'esito resta in vista almeno VERDICT_MIN_MS e i pulsanti non si saltano.
const winSide = () => (S.winner === 'jack' ? 'jack' : 'police');
function resetStage() {
  cs.classList.remove('leaving', 'caught', 'drawn', 'win', 'final', 'lost');
  delete cs.dataset.stage;
  show($('cs-paper'), false);
  show($('cs-end'), false);
}
function paperImg() {
  const [file, alt] = PAPER[winSide()], img = $('cs-paper').firstElementChild;
  img.src = `/assets/giornale/${file}.webp`;
  img.alt = alt;
  return img;
}
function verdict() {
  const jack = isJack(), won = jack === (S.winner === 'jack');
  if (won) return ['HAI VINTO!', jack ? 'Sei scappato' : S.how === 'arresto' ? 'Jack è stato arrestato' : 'Jack non è tornato al covo', true];
  return ['HAI PERSO', !jack ? 'Jack è scappato' : S.how === 'arresto' ? 'Sei stato catturato' : 'Non sei rientrato al covo', false];
}
function advanceFinale() {
  const st = scene.stage;
  if (!st) showPaper();
  else if (st === 'paper') showVerdict();
  else if (st === 'verdict') { if (performance.now() - scene.verdictAt >= VERDICT_MIN_MS) showEnd(); }
  else scene.anims?.forEach(a => a.finish()); // fine: tutto subito in vista
}
function showPaper() {
  const sc = scene;
  clearTimeout(sc.timer);
  sc.stage = 'paper';
  vid.pause();
  vid.removeAttribute('src'); // niente ended/timeupdate tardivi sopra il giornale
  vid.load();
  show(vid, false);
  cs.classList.add('final');
  cs.dataset.stage = 'paper';
  setCaption('');
  show($('cs-sub'), false);
  const box = $('cs-paper'), reduce = matchMedia(REDUCE).matches;
  // il giornale arriva dall'alto, un po' più grande e storto, e si posa con un minimo assestamento
  paperImg().decode().catch(() => {}).then(() => {
    if (scene !== sc || sc.stage !== 'paper') return;
    show(box, true); // solo a immagine pronta: niente lampo di un riquadro vuoto
    box.animate(reduce ? [{ opacity: 0 }, { opacity: 1 }] : [
      { opacity: 0, transform: 'translateY(-3%) scale(1.1) rotate(-5deg)' },
      { opacity: 1, transform: 'scale(0.995) rotate(-1.3deg)', offset: 0.7 },
      { opacity: 1, transform: 'rotate(-1.5deg)' },
    ], { duration: reduce ? 200 : PAPER_IN_MS, easing: EASE_OUT, fill: 'backwards' });
  });
  sc.timer = setTimeout(showVerdict, PAPER_IN_MS + PAPER_MS);
}
function showVerdict() {
  const sc = scene;
  clearTimeout(sc.timer);
  sc.stage = 'verdict';
  sc.verdictAt = performance.now();
  show($('cs-paper'), true); // anche se il passo del giornale è stato saltato prima che l'immagine fosse pronta
  cs.dataset.stage = 'verdict';
  const [title, sub, won] = verdict();
  cs.classList.toggle('lost', !won);
  setCaption(title);
  $('cs-sub').textContent = sub;
  show($('cs-sub'), true);
  const reduce = matchMedia(REDUCE).matches;
  const enter = reduce ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'none' }];
  for (const el of [$('cs-caption'), $('cs-sub')]) el.animate(enter, { duration: VERDICT_IN_MS, easing: EASE_OUT });
  if (won && !reduce && !document.hidden) confetti();
  sc.timer = setTimeout(showEnd, VERDICT_MS);
}
function showEnd() {
  const sc = scene;
  clearTimeout(sc.timer);
  sc.stage = 'end';
  cs.dataset.stage = 'end';
  $('end-status').textContent = '';
  const box = $('cs-end'), acts = box.querySelector('.cs-actions'), k = matchMedia(REDUCE).matches ? 0.2 : 1;
  acts.inert = true; // invisibili finché non compaiono: niente clic o tab alla cieca
  show(box, true);
  sc.anims = [
    box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: BLACK_MS * k, easing: 'ease', fill: 'backwards' }),
    box.querySelector('.the-end').animate([{ opacity: 0 }, { opacity: 1 }],
      { duration: THE_END_MS * k, delay: BLACK_MS * k, easing: 'ease', fill: 'backwards' }),
    acts.animate(k < 1 ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
      { duration: ACTIONS_IN_MS, delay: (BLACK_MS + THE_END_MS * 0.6) * k, easing: EASE_OUT, fill: 'backwards' }),
  ];
  sc.anims[2].finished.then(() => {
    if (scene !== sc) return;
    stopConfetti();
    acts.inert = false;
    $('end-again').focus();
  }, () => {});
}
function stopScene() {
  clearTimeout(scene.timer);
  stopConfetti();
  scene = null;
}
function endScene() {
  if (!scene) return;
  stopScene();
  vid.pause();
  queueFinale(); // dopo l'arresto la fine partita segue senza richiudere
  playNext(); // la successiva senza richiudere
  if (scene) return;
  cs.classList.add('leaving');
  setTimeout(() => { if (!scene && cs.open) cs.close(); }, FADE_MS);
}
vid.addEventListener('ended', () => { if (scene && !scene.still) afterVideo(); });
// il controllo si riarma a ogni avanzamento: si chiude solo un video davvero piantato, mai uno lento
function armStall(sc) {
  clearTimeout(sc.timer);
  sc.timer = setTimeout(() => { if (scene === sc) afterVideo(); }, STALL_MS);
}
vid.addEventListener('timeupdate', () => { if (scene && !scene.still && !scene.outcome && !scene.won && !scene.stage && scene.e.kind !== 'capo') armStall(scene); });
vid.addEventListener('error', () => { if (scene && !scene.still && !scene.won && vid.getAttribute('src')) stillFrame(scene); });
cs.addEventListener('cancel', e => { e.preventDefault(); afterVideo(); }); // Esc
cs.addEventListener('click', e => { if (!e.target.closest('.cs-controls, .cs-actions')) afterVideo(); });
cs.addEventListener('close', () => {
  // il browser può chiudere il modal al secondo Esc: l'esito della partita resta in vista
  if (scene?.e.kind === 'finale' && S?.phase === 'GAME_OVER') { cs.showModal(); return; }
  if (scene) stopScene(); // chiuso dal browser
  socket.emit('busy', false);
  cancelCapo();
  resetStage();
  vid.removeAttribute('src');
  vid.load();
  refocus();
  render(); // la fine partita aspettava la coda
  playNext();
});

function syncAudio() {
  const sounding = audioOn && !scene?.autoMuted;
  for (const b of [$('pref-audio'), $('cs-audio')]) {
    b.setAttribute('aria-pressed', sounding);
    b.querySelector('.ico').textContent = sounding ? '🔊' : '🔇';
  }
  const lbl = $('cs-audio').querySelector('.lbl');
  lbl.textContent = scene?.autoMuted ? 'Tocca per l\'audio' : 'Audio';
  lbl.classList.toggle('sr', !scene?.autoMuted);
}
function toggleAudio() {
  audioOn = scene?.autoMuted ? true : !audioOn; // "tocca per l'audio" accende, non spegne
  pref.set(AUDIO_KEY, audioOn);
  if (scene) { scene.autoMuted = false; vid.muted = !audioOn; }
  syncAudio();
}
on('cs-skip', afterVideo);
on('cs-audio', toggleAudio);
on('pref-audio', toggleAudio);
$('pref-cutscene').addEventListener('change', e => pref.set(CUTSCENE_KEY, e.target.checked));
syncAudio();

// ---------- avvio ----------
fetch('/api/board')
  .then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then(data => {
    board = createBoard($('board'), data, hooks);
    board.data = data;
    render();
  })
  .catch(() => toast('Impossibile caricare la plancia. Ricarica la pagina.'));
