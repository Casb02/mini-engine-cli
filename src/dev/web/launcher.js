const $ = selector => document.querySelector(selector);
const seatsElement = $('#seats');
const cards = new Map();
const statusText = { lobby: 'in de lobby', running: 'bezig', finished: 'afgelopen' };
let generation = null;
let reloads = 0;

// The chaos switch: per seat a few disturbances of a bad Wi-Fi evening, done by src/dev/chaos.mjs.
const CHAOS = {
  host: ['lock', 'silence', 'delay', 'refresh'],
  display: ['lock', 'silence', 'delay'],
  player: ['lock', 'silence', 'delay', 'double', 'leave'],
};
const CHAOS_LABELS = { lock: 'Op slot', silence: 'Stil', delay: 'Vertraging', double: 'Dubbele actie', leave: 'Vertrekken', refresh: 'Verversen' };
const TOGGLES = new Set(['lock', 'silence', 'delay', 'double']);
let chaosOn = false;
let limits = { lock_ms: 20000, delay_ms: 800 };
let lockTicker = null;

function chaosTitle(kind) {
  return {
    lock: `Telefoon op slot: ${limits.lock_ms / 1000} seconden offline, daarna komt hij vanzelf terug`,
    silence: `${limits.lock_ms / 1000} seconden gaat er niets heen of terug, maar de verbinding blijft open: de engine ziet de stoel nog als verbonden`,
    delay: `${limits.delay_ms} ms vertraging per richting`,
    double: 'De volgende actie van deze stoel komt twee keer aan, als een tweede tik',
    leave: 'De speler verlaat de kamer',
    refresh: 'De spelleider ververst het tabblad en haalt de sessie uit de browser, zoals bij F5',
  }[kind];
}

function notice(text) {
  $('#notice').hidden = !text;
  $('#notice').textContent = text ?? '';
}

/** Without the hash the seat finds its session in the browser, as after a refresh of a real tab. */
function seatUrl(seat, bump, withHash = true) {
  const query = bump === undefined ? '' : `?r=${bump}`;
  return `${location.protocol}//${location.hostname}:${seat.port}${seat.path}${query}${withHash ? `#${seat.hash}` : ''}`;
}

function createCard(seat) {
  const card = document.createElement('section');
  card.className = `seat seat-${seat.role}`;
  const header = document.createElement('header');
  const dot = document.createElement('span');
  dot.className = 'dot';
  const presence = document.createElement('span');
  presence.className = 'sr-only';
  const title = document.createElement('h2');
  title.tabIndex = -1;
  const port = document.createElement('span');
  port.className = 'port';
  const open = document.createElement('a');
  open.className = 'quiet';
  open.target = '_blank';
  open.rel = 'noopener';
  open.textContent = 'Openen';
  const reload = document.createElement('button');
  reload.className = 'quiet';
  reload.type = 'button';
  reload.textContent = 'Herladen';
  const chaos = document.createElement('div');
  chaos.className = 'chaos';
  chaos.hidden = true;
  chaos.setAttribute('role', 'group');
  const row = document.createElement('div');
  row.className = 'chaos-buttons';
  const buttons = {};
  for (const kind of CHAOS[seat.role] ?? []) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'toggle';
    button.textContent = CHAOS_LABELS[kind];
    button.title = chaosTitle(kind);
    if (TOGGLES.has(kind)) button.setAttribute('aria-pressed', 'false');
    row.append(button);
    buttons[kind] = button;
  }
  const chaosStatus = document.createElement('p');
  chaosStatus.className = 'chaos-status';
  chaosStatus.hidden = true;
  chaos.append(row, chaosStatus);
  const leaks = document.createElement('div');
  leaks.className = 'leaks';
  leaks.hidden = true;
  const screen = document.createElement('div');
  screen.className = 'screen';
  header.append(dot, presence, title, port, open, reload);
  card.append(header, chaos, leaks, screen);
  const entry = { card, dot, presence, title, port, open, reload, chaos, buttons, chaosStatus, leaks, screen, key: null, empty: null, seat, shown: '', info: null, lockEnd: null, silentEnd: null };
  reload.addEventListener('click', () => load(entry));
  for (const [kind, button] of Object.entries(buttons)) button.addEventListener('click', () => disturb(entry, kind, button));
  return entry;
}

function load(entry, { fromStorage = false } = {}) {
  const { seat } = entry;
  if (!seat.path) return;
  reloads += 1;
  let frame = entry.screen.querySelector('iframe');
  if (!frame) {
    frame = document.createElement('iframe');
    frame.allow = 'fullscreen; autoplay; clipboard-write; screen-wake-lock';
    entry.screen.replaceChildren(frame);
    entry.empty = null;
  }
  frame.title = seat.label;
  frame.src = seatUrl(seat, reloads, !fromStorage);
}

/** A text instead of the seat's page; for a player who left, with a way back. Built again only when it changes. */
function showEmpty(entry, text, rejoin = null) {
  const shown = `${text}\u0000${rejoin}`;
  if (entry.empty === shown) return;
  entry.empty = shown;
  const message = document.createElement('p');
  message.className = 'empty';
  message.textContent = text;
  const parts = [message];
  if (rejoin === 'button') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button';
    button.textContent = 'Weer laten meedoen';
    button.addEventListener('click', async () => {
      const state = await post('/__me/rejoin', button, { seat: entry.seat.id }, { keepFocus: true });
      if (state) (entry.chaos.hidden ? entry.title : entry.buttons.lock).focus();
    });
    const actions = document.createElement('p');
    actions.className = 'empty-actions';
    actions.append(button);
    parts.push(actions);
  } else if (rejoin) {
    const hint = document.createElement('p');
    hint.className = 'empty empty-hint';
    hint.textContent = rejoin === 'phone' ? 'Een telefoon doet opnieuw mee via de aanmeldpagina.' : 'Weer meedoen kan in de lobby, of na Nieuwe kamer.';
    parts.push(hint);
  }
  entry.screen.replaceChildren(...parts);
}

/** Marks a seat that sees something still secret, with the path it came by. */
function showLeaks(entry, leaks) {
  const shown = JSON.stringify(leaks);
  if (shown === entry.shown) return;
  entry.shown = shown;
  entry.card.classList.toggle('leaking', leaks.length > 0);
  entry.leaks.hidden = !leaks.length;
  const title = document.createElement('p');
  title.textContent = leaks.length === 1 ? 'Ziet iets wat nog geheim is' : `Ziet ${leaks.length} dingen die nog geheim zijn`;
  const list = document.createElement('ul');
  for (const leak of leaks.slice(0, 3)) {
    const item = document.createElement('li');
    const path = document.createElement('code');
    path.textContent = `${leak.from} → ${leak.to}`;
    const value = document.createElement('span');
    value.textContent = JSON.stringify(leak.value);
    item.append(path, ' ', value);
    list.append(item);
  }
  if (leaks.length > 3) {
    const more = document.createElement('li');
    more.textContent = `en nog ${leaks.length - 3}; zie de terminal`;
    list.append(more);
  }
  entry.leaks.replaceChildren(...(leaks.length ? [title, list] : []));
}

function chaosText(entry) {
  const { info } = entry;
  if (!info) return '';
  const parts = [];
  if (entry.lockEnd !== null) {
    const left = Math.ceil((entry.lockEnd - Date.now()) / 1000);
    parts.push(left > 0 ? `Offline, nog ${left} s.` : 'Verbindt opnieuw…');
  } else if (info.returning === 'lock') {
    parts.push('Verbindt opnieuw…');
  }
  if (entry.silentEnd !== null) {
    const left = Math.ceil((entry.silentEnd - Date.now()) / 1000);
    parts.push(left > 0 ? `Stil, nog ${left} s; de engine ziet de stoel nog als verbonden.` : 'Komt weer door…');
  }
  if (info.returning === 'refresh') parts.push('Ververst het tabblad…');
  if (info.delay) parts.push(`${limits.delay_ms} ms vertraging per richting.`);
  if (info.double) parts.push('De volgende actie komt twee keer aan.');
  else if (info.doubled) parts.push(`Actie ${info.doubled} kwam twee keer aan.`);
  return parts.join(' ');
}

function showChaosText(entry) {
  const text = chaosText(entry);
  entry.chaosStatus.hidden = !text;
  if (entry.chaosStatus.textContent !== text) entry.chaosStatus.textContent = text;
}

/** The countdown of a seat on lock; the timer runs only while one is. */
function tickLocks() {
  const locked = [...cards.values()].filter(entry => entry.lockEnd !== null || entry.silentEnd !== null);
  for (const entry of locked) showChaosText(entry);
  if (!locked.length && lockTicker) {
    clearInterval(lockTicker);
    lockTicker = null;
  } else if (locked.length && !lockTicker) {
    lockTicker = setInterval(tickLocks, 250);
  }
}

/** Says what happened by itself (back online, the double action) to a screen reader; the countdown is not read out. */
function announce(seat, before, info) {
  if (!before || !info) return;
  const away = before.offline_ms !== null || before.returning !== null || before.silent_ms !== null;
  const back = info.offline_ms === null && info.returning === null && info.silent_ms === null;
  let text = null;
  if (away && back && seat.connected) text = `${seat.label} is weer verbonden.`;
  else if (before.double && !info.double && info.doubled) text = `De actie ${info.doubled} van ${seat.label} kwam twee keer aan.`;
  if (text) $('#chaos-live').textContent = text;
}

function updateChaos(entry, seat) {
  const info = seat.chaos ?? null;
  const before = entry.info;
  entry.info = info;
  entry.chaos.hidden = !chaosOn || !info;
  entry.chaos.setAttribute('aria-label', `Storingen voor ${seat.label}`);
  const offline = info?.offline_ms ?? null;
  const silent = info?.silent_ms ?? null;
  entry.lockEnd = offline === null ? null : Date.now() + offline;
  entry.silentEnd = silent === null ? null : Date.now() + silent;
  // A phone on lock, or one that hangs, cannot be tapped.
  entry.card.classList.toggle('offline', offline !== null || silent !== null);
  entry.screen.inert = offline !== null || silent !== null;
  const pressed = { lock: offline !== null, silence: silent !== null, delay: Boolean(info?.delay), double: Boolean(info?.double) };
  for (const [kind, button] of Object.entries(entry.buttons)) {
    if (TOGGLES.has(kind)) button.setAttribute('aria-pressed', String(pressed[kind]));
    button.title = chaosTitle(kind);
  }
  showChaosText(entry);
  announce(seat, before, info);
}

function update(entry, seat, reloadAll) {
  entry.seat = seat;
  showLeaks(entry, seat.leaks ?? []);
  updateChaos(entry, seat);
  entry.title.textContent = seat.label;
  entry.port.textContent = `poort ${seat.port}`;
  entry.dot.classList.toggle('on', seat.connected);
  entry.dot.classList.toggle('rest', Boolean(seat.resting));
  // A resting screen (0.11) is still connected; it only gets no realtime for the whole room.
  const presence = seat.connected ? (seat.resting ? 'Verbonden, het scherm rust' : 'Verbonden') : 'Niet verbonden';
  entry.presence.textContent = presence;
  entry.dot.title = presence;
  entry.reload.hidden = !seat.path || seat.remote;
  entry.open.hidden = !seat.path || seat.remote;
  if (seat.remote && seat.path) {
    entry.key = null;
    showEmpty(entry, 'Speelt op een ander apparaat.');
    return;
  }
  if (!seat.path) {
    entry.key = null;
    showEmpty(entry, seat.error ?? 'Geen kamer.', seat.left ? (seat.remote ? 'phone' : seat.rejoin ? 'button' : 'hint') : null);
    return;
  }
  entry.open.href = seatUrl(seat);
  const key = `${seat.path}#${seat.hash}`;
  if (key !== entry.key || reloadAll) {
    entry.key = key;
    load(entry);
  }
}

let phones = null;
function showPhones(url) {
  $('#phones').hidden = !url;
  if (!url || url === phones) return;
  phones = url;
  $('#phones-url').textContent = url;
  $('#phones-url').href = url;
  import('/__me/qr.js')
    .then(({ renderSVG }) => {
      $('#phones-qr').innerHTML = renderSVG(url, { border: 2 });
    })
    .catch(() => {});
}

const formatBytes = bytes => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toLocaleString('nl-NL', { maximumFractionDigits: 1 })} KiB`);
/** A size near the limit in bytes, so that 65537 does not read as 64 KiB. */
const formatSize = (bytes, limit) => (formatBytes(bytes) === formatBytes(limit) ? `${bytes.toLocaleString('nl-NL')} bytes` : formatBytes(bytes));

function meter(element, value, limit, text) {
  element.firstElementChild.style.width = `${Math.min(100, (value / limit) * 100)}%`;
  element.classList.toggle('high', value >= limit * 0.8 && value <= limit);
  element.classList.toggle('over', value > limit);
  element.setAttribute('aria-valuemax', String(limit));
  element.setAttribute('aria-valuenow', String(Math.min(value, limit)));
  element.setAttribute('aria-valuetext', text);
}

/** The budget of the room: with the switch on, or by itself once a limit was crossed. */
function showBudget(chaos) {
  const budget = chaos?.budget ?? null;
  $('#budget').hidden = !budget || !(chaos.on || budget.warned.length);
  $('#chaos-help').hidden = !chaos?.on;
  $('#chaos-help').textContent = `Per stoel: op slot is ${limits.lock_ms / 1000} s offline, stil is ${limits.lock_ms / 1000} s geen verkeer over een open verbinding, vertraging is ${limits.delay_ms} ms per richting, een dubbele actie komt twee keer aan. Chaos uit zet alles terug.`;
  if (!budget) return;
  const { state, realtime } = budget;
  const stateText = `${formatBytes(state.bytes)} van ${formatBytes(state.limit)}`;
  meter($('#state-meter'), state.bytes, state.limit, stateText);
  const refused = state.refused === null ? null : `set_state van ${formatSize(state.refused, state.limit)} geweigerd`;
  $('#state-text').replaceChildren(stateText, ...(refused ? [', ', Object.assign(document.createElement('strong'), { className: 'over-text', textContent: refused })] : []));
  const rateText = `${realtime.rate} per seconde van ${realtime.limit}${realtime.busiest ? ` (${realtime.busiest})` : ''}`;
  meter($('#realtime-meter'), realtime.rate, realtime.limit, rateText);
  const peak = realtime.peak > realtime.rate ? `piek ${realtime.peak}` : null;
  const peakNode = peak && realtime.peak > realtime.limit ? Object.assign(document.createElement('strong'), { className: 'over-text', textContent: peak }) : peak;
  $('#realtime-text').replaceChildren(rateText, ...(peakNode ? [', ', peakNode] : []));
}

function render(state) {
  const { game, room } = state;
  showPhones(state.join);
  document.title = `${game.title} · me dev`;
  $('#title').textContent = game.title;
  const parts = [`versie ${game.version}`, room ? `kamer ${room.code}, ${statusText[room.status] ?? room.status}` : 'geen kamer'];
  if (state.set) parts.push(`set ${state.set.title}`);
  $('#meta').textContent = parts.join(' · ');
  $('#problem').hidden = !state.problem;
  $('#problem-text').textContent = state.problem ?? '';
  $('#add-player').disabled = !room;
  const chaos = state.chaos ?? null;
  chaosOn = Boolean(chaos?.on);
  if (chaos) limits = { lock_ms: chaos.lock_ms, delay_ms: chaos.delay_ms };
  $('#chaos').hidden = !chaos;
  $('#chaos').setAttribute('aria-pressed', String(chaosOn));
  showBudget(chaos);
  if (!room) notice('De kamer is gesloten. Maak een nieuwe kamer om verder te testen.');
  else if ($('#notice').dataset.kind !== 'error') notice(null);
  const reloadAll = generation !== null && state.generation !== generation;
  generation = state.generation;
  const seen = new Set();
  let previous = null;
  for (const seat of state.seats) {
    seen.add(seat.id);
    let entry = cards.get(seat.id);
    if (!entry) {
      entry = createCard(seat);
      cards.set(seat.id, entry);
      seatsElement.insertBefore(entry.card, previous ? previous.card.nextSibling : seatsElement.firstChild);
    }
    update(entry, seat, reloadAll);
    previous = entry;
  }
  for (const [id, entry] of cards) {
    if (!seen.has(id)) {
      entry.card.remove();
      cards.delete(id);
    }
  }
  tickLocks();
}

/** Posts to me dev and shows the answer. A toggle keeps its focus: it is not disabled while it waits. */
async function post(path, button, body, { keepFocus = false } = {}) {
  if (button.dataset.busy) return null;
  button.dataset.busy = 'true';
  if (!keepFocus) button.disabled = true;
  $('#notice').dataset.kind = '';
  try {
    const init = body === undefined ? { method: 'POST' } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const response = await fetch(path, init);
    const result = await response.json();
    if (!response.ok) throw new Error(result.error?.message ?? 'Dat lukte niet.');
    render(result);
    return result;
  } catch (error) {
    $('#notice').dataset.kind = 'error';
    notice(error.message);
    return null;
  } finally {
    delete button.dataset.busy;
    button.disabled = false;
  }
}

async function disturb(entry, kind, button) {
  const body = { kind, seat: entry.seat.id };
  if (TOGGLES.has(kind)) body.on = button.getAttribute('aria-pressed') !== 'true';
  const state = await post('/__me/chaos', button, body, { keepFocus: true });
  if (!state) return;
  if (kind === 'refresh') load(entry, { fromStorage: true });
  // The buttons of a seat that left are gone; the way back is in its place.
  if (kind === 'leave') (entry.screen.querySelector('button') ?? entry.title).focus();
}

$('#add-player').addEventListener('click', event => post('/__me/players', event.currentTarget));
$('#new-room').addEventListener('click', event => post('/__me/room', event.currentTarget));
$('#chaos').addEventListener('click', event => {
  const button = event.currentTarget;
  post('/__me/chaos', button, { kind: 'switch', on: button.getAttribute('aria-pressed') !== 'true' }, { keepFocus: true });
});

const events = new EventSource('/__me/events');
events.addEventListener('state', event => render(JSON.parse(event.data)));
events.addEventListener('open', () => {
  if ($('#notice').dataset.kind === 'offline') {
    $('#notice').dataset.kind = '';
    notice(null);
  }
});
events.addEventListener('error', () => {
  $('#notice').dataset.kind = 'offline';
  notice('Geen verbinding met me dev. Draait het nog?');
});
