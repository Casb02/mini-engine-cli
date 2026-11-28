import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { performance } from 'node:perf_hooks';
import { formatBytes } from '../format.mjs';
import { MAX_STATE_BYTES } from './engine.mjs';
import { bad, conflict, notFound } from './errors.mjs';
import { jsonBytes, stringify } from './json.mjs';
import { BURST, isRealtime, RATE_PER_SECOND } from './realtime.mjs';

// The chaos layer of me dev: a bad Wi-Fi evening, one switch away. It sits between the websocket of a seat and the
// dev engine: http.mjs hands serveRoomSocket a wrapped socket, so socket.mjs, realtime.mjs and the engine know nothing
// of it. A seat is its credential (the token in the auth frame), so a seat in another tab or on a phone counts too.
//
// - Op slot: the connection drops at once, without a closed message, like a phone whose network goes. For LOCK_MS a
//   new connection of that seat is held: the socket opens, but its frames wait. Then they go on, auth first, so the
//   seat is back right away, as a phone that is unlocked.
// - Stil: the connection stays open, but nothing goes either way for LOCK_MS, pings and pongs neither. The engine
//   still counts the seat as connected, as the real engine does until its heartbeat gives up after 45 to 60 s. Then
//   what waited arrives, in order.
// - Vertraging: every frame of the seat waits DELAY_MS, in and out, in order. Pings and pongs do not.
// - Dubbele actie: the next action of the seat reaches the engine twice. The copy has its own request_id and, when the
//   action has one, its own action_id, as a second tap would. The engine does not deduplicate actions of a host
//   runtime either, so the host gets both, and the client two acks.
// - Vertrekken and verversen are not frames: the seat leaves through the engine, or the overview reloads the page.
// - Budget: per room the bytes of the state (as the engine counts them) against MAX_STATE_BYTES, and realtime
//   messages per connection in the last second against RATE_PER_SECOND. When the engine refuses a state as too large,
//   or a connection sends more than the rate, the terminal says so once per kind per room. This always runs, also
//   with the switch off; the overview follows the realtime meter only with the switch on or after a warning.

export const LOCK_MS = 20_000;
export const DELAY_MS = 800;
export const MIN_MS = 100;
export const MAX_MS = 120_000;
const WINDOW_MS = 1000;
const TICK_MS = 500;
/** How long me dev waits for a seat to connect again after a lock or a refresh before it stops watching. */
const RETURN_MS = 60_000;
/** Frames of a held connection beyond this are lost, as on a network that is down. */
const HOLD_FRAMES = 64;
/** As socket.mjs: a connection that names no seat within this time is refused, also while it waits for a lock. */
const AUTH_TIMEOUT = 5000;
const MAX_STAMPS = 10_000;
/** set_states over the limit that wait for their answer, per connection. */
const MAX_PENDING = 16;

export const CHAOS_KINDS = ['switch', 'lock', 'silence', 'delay', 'double', 'leave', 'refresh'];
/** Which seats know which disturbance: only players send actions and can leave; only the host has a tab to refresh. */
const ROLES = {
  lock: ['host', 'display', 'player'],
  silence: ['host', 'display', 'player'],
  delay: ['host', 'display', 'player'],
  double: ['player'],
  leave: ['player'],
  refresh: ['host'],
};
const REFUSED = {
  double: 'Alleen spelers sturen acties.',
  leave: 'Alleen een speler kan vertrekken.',
  refresh: 'Alleen de spelleider ververst het tabblad.',
};

/** 64 KiB, 70,1 KiB: as formatBytes, without a trailing ,0. */
const kib = bytes => formatBytes(bytes).replace(/,0 /, ' ');
/** A size against a limit in one unit: bytes when KiB would make them look equal. */
const sizes = (bytes, limit) => (kib(bytes) === kib(limit) ? [`${bytes} bytes`, `${limit} bytes`] : [kib(bytes), kib(limit)]);
/** 140 ms, 1,5 s, 20 s. */
const seconds = ms => (ms < 1000 ? `${Math.round(ms)} ms` : `${String(Math.round(ms / 100) / 10).replace('.', ',')} s`);
const capital = text => text[0].toUpperCase() + text.slice(1);

function peek(text) {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/** How the engine counts a state: the three parts together, as in DevEngine.setState. */
export function stateBytes(state) {
  return jsonBytes({ public: state.public_state, host: state.host_state ?? null, players: state.player_states ?? {} });
}

/** Frames in order, each after its own delay; a frame never overtakes one before it. Paused, nothing goes. */
class Pipe {
  constructor(deliver) {
    this.deliver = deliver;
    this.queue = [];
    this.timer = null;
    this.paused = false;
  }

  push(item, delay) {
    if (!delay && !this.queue.length && !this.paused) {
      this.deliver(item);
      return;
    }
    const due = Math.max(performance.now() + delay, this.queue.at(-1)?.due ?? 0);
    this.queue.push({ item, due });
    this.schedule();
  }

  schedule() {
    if (this.timer || !this.queue.length || this.paused) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, Math.max(0, this.queue[0].due - performance.now()));
    this.timer.unref?.();
  }

  flush() {
    const now = performance.now();
    while (!this.paused && this.queue.length && this.queue[0].due <= now) this.deliver(this.queue.shift().item);
    this.schedule();
  }

  pause() {
    this.paused = true;
    clearTimeout(this.timer);
    this.timer = null;
  }

  resume() {
    this.paused = false;
    this.flush();
  }

  clear() {
    clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
  }
}

/** What socket.mjs talks to: the part of WebSocketConnection it uses, with the frames passing through the link. */
class ChaosSocket extends EventEmitter {
  constructor(link) {
    super();
    this.link = link;
  }

  get open() {
    return this.link.ws.open && !this.link.closed;
  }

  sendText(text) {
    return this.link.send(text);
  }

  ping() {
    if (!this.link.muted) this.link.ws.ping();
  }

  close(code) {
    this.link.outgoing.push({ kind: 'close', code }, this.link.delay());
  }

  finish() {
    this.link.ws.finish();
  }
}

/** One websocket of a seat, from the upgrade until it closes. */
class Link {
  constructor(layer, ws, code, start) {
    this.layer = layer;
    this.ws = ws;
    this.code = code;
    this.start = start;
    this.created = performance.now();
    this.token = null;
    this.subject = null;
    this.started = false;
    this.closed = false;
    this.killed = false;
    this.muted = false;
    this.answered = false;
    this.held = [];
    this.wait = null;
    this.stamps = [];
    this.oversized = [];
    this.socket = new ChaosSocket(this);
    this.incoming = new Pipe(item => this.deliverIn(item));
    this.outgoing = new Pipe(item => this.deliverOut(item));
  }

  delay() {
    return this.token !== null && this.layer.seats.get(this.token)?.delay ? this.layer.delayMs : 0;
  }

  receive(text) {
    if (this.closed || this.killed) return;
    const message = peek(text);
    if (this.token === null && message?.type === 'auth' && typeof message.token === 'string') {
      this.token = message.token;
      // Opened before the lock, but says whose it is only now: the network goes after all.
      if (this.started && this.layer.isLocked(this.token)) {
        this.kill();
        return;
      }
      if (this.started && this.layer.isSilent(this.token)) this.mute(true);
    }
    if (this.started) {
      this.pass(text, message);
      return;
    }
    if (this.held.length < HOLD_FRAMES) this.held.push([text, message]);
    if (this.token !== null && this.layer.holds(this.token)) clearTimeout(this.wait);
    else this.begin();
  }

  /** Hands the connection to socket.mjs, with the frames that waited. */
  begin() {
    if (this.started || this.closed) return;
    this.started = true;
    clearTimeout(this.wait);
    this.start(this.socket);
    const held = this.held;
    this.held = [];
    for (const [text, message] of held) this.pass(text, message);
  }

  /** No auth in time while a lock made it wait: refused as socket.mjs refuses it, so it is five seconds in all. */
  timeOut() {
    if (this.started || this.closed) return;
    this.ws.sendText(stringify({ type: 'error', request_id: null, error: { code: 'auth_timeout', message: 'Authenticeer binnen vijf seconden.' } }));
    this.ws.close();
    this.finishClose();
  }

  pass(text, message) {
    const type = message?.type;
    if (typeof type === 'string' && isRealtime(type)) this.layer.countRealtime(this);
    else if (type === 'set_state') this.watchState(message);
    this.incoming.push({ kind: 'text', text }, this.delay());
    const name = type === 'action' ? this.layer.takeDouble(this, message) : null;
    if (name === null) return;
    // A second tap: the same action, with its own request_id and action_id.
    const copy = { ...message, request_id: `dubbel-${(this.layer.copies += 1)}` };
    if (typeof message.action_id === 'string') copy.action_id = `dubbel-${randomUUID()}`;
    this.incoming.push({ kind: 'text', text: JSON.stringify(copy), copy: name }, this.delay());
  }

  /** A set_state over the limit waits for its answer: only state_too_large is worth a warning. */
  watchState(message) {
    if (!Object.hasOwn(message, 'public_state')) return;
    let bytes;
    try {
      bytes = stateBytes(message);
    } catch {
      return;
    }
    if (bytes <= MAX_STATE_BYTES) return;
    if (this.oversized.length >= MAX_PENDING) this.oversized.shift();
    this.oversized.push({ id: typeof message.request_id === 'string' ? message.request_id : null, bytes });
  }

  /** The answer to a set_state that was too large: an ack or error with its request_id. */
  answer(text) {
    if (text.length > 4096) return;
    const message = peek(text);
    if (message?.type !== 'ack' && message?.type !== 'error') return;
    const index = this.oversized.findIndex(item => item.id === (message.request_id ?? null));
    if (index < 0) return;
    const [{ bytes }] = this.oversized.splice(index, 1);
    if (message.type === 'error' && message.error?.code === 'state_too_large') this.layer.stateRefused(this, bytes);
  }

  send(text) {
    if (this.closed || !this.ws.open) return false;
    if (!this.answered) {
      this.answered = true;
      const type = peek(text)?.type;
      if (type !== 'error' && type !== 'closed') this.layer.connected(this);
    }
    if (this.oversized.length) this.answer(text);
    this.outgoing.push({ kind: 'text', text }, this.delay());
    return true;
  }

  deliverIn(item) {
    if (this.closed) return;
    if (item.kind === 'close') {
      this.finishClose();
      return;
    }
    this.socket.emit(item.kind, item.payload ?? item.text);
    if (item.copy) this.layer.doubled(this, item.copy);
  }

  deliverOut(item) {
    if (item.kind === 'close') this.ws.close(item.code);
    else this.ws.sendText(item.text);
  }

  control(type) {
    if (this.started && !this.closed && !this.muted) this.socket.emit(type);
  }

  /** Stil: nothing goes either way until it is lifted; then what waited goes, in order. */
  mute(on) {
    this.muted = on;
    for (const pipe of [this.incoming, this.outgoing]) on ? pipe.pause() : pipe.resume();
  }

  /** The other side went away; what it sent before still arrives first. */
  closedRaw() {
    this.outgoing.clear();
    if (this.closed) return;
    if (!this.started || this.killed || this.layer.closing) {
      this.finishClose();
      return;
    }
    this.incoming.push({ kind: 'close' }, 0);
  }

  finishClose() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.wait);
    this.incoming.clear();
    this.outgoing.clear();
    this.layer.links.delete(this);
    if (this.started) this.socket.emit('close');
  }

  /** The network goes: no closed message, and what was on its way is lost. */
  kill() {
    this.killed = true;
    this.incoming.clear();
    this.outgoing.clear();
    this.ws.finish();
    this.finishClose();
  }

  rate(now) {
    while (this.stamps.length && this.stamps[0] <= now - WINDOW_MS) this.stamps.shift();
    return this.stamps.length;
  }
}

export class Chaos {
  constructor({ engine, session = () => null, log = () => {}, warn = () => {}, notify = () => {}, lockMs = LOCK_MS, delayMs = DELAY_MS, authMs = AUTH_TIMEOUT }) {
    this.engine = engine;
    this.session = session;
    this.log = log;
    this.warn = warn;
    this.notify = notify;
    this.lockMs = lockMs;
    this.delayMs = delayMs;
    this.authMs = authMs;
    this.on = false;
    this.closing = false;
    this.copies = 0;
    /** Per credential token: what is done to that seat. */
    this.seats = new Map();
    this.links = new Set();
    /** Per room code: the budget so far and which kinds the terminal has warned about. */
    this.rooms = new Map();
    this.sizes = new WeakMap();
    this.ticker = null;
    this.shown = null;
  }

  /** Serves one websocket of a room: start(socket) runs serveRoomSocket on the wrapped socket. */
  serve(ws, code, start) {
    const link = new Link(this, ws, code, start);
    this.links.add(link);
    ws.on('text', text => link.receive(text));
    ws.on('binary', payload => {
      if (link.started) link.incoming.push({ kind: 'binary', payload }, link.delay());
    });
    ws.on('ping', () => link.control('ping'));
    ws.on('pong', () => link.control('pong'));
    ws.on('close', () => link.closedRaw());
    // Without a lock or silence the connection is served at once, as without this layer. With one, its first frame
    // tells whose it is.
    if (![...this.seats.values()].some(seat => seat.lockedUntil !== null || seat.silentUntil !== null)) link.begin();
    else {
      link.wait = setTimeout(() => link.timeOut(), this.authMs);
      link.wait.unref?.();
    }
    return link.socket;
  }

  seat(token, extra = {}) {
    let seat = this.seats.get(token);
    if (!seat) {
      seat = { code: null, subject: null, lockedUntil: null, lockTimer: null, silentUntil: null, silenceTimer: null, delay: false, double: false, doubled: null, returning: null, returnTimer: null };
      this.seats.set(token, seat);
    }
    return Object.assign(seat, extra);
  }

  isLocked(token) {
    return (this.seats.get(token)?.lockedUntil ?? null) !== null;
  }

  isSilent(token) {
    return (this.seats.get(token)?.silentUntil ?? null) !== null;
  }

  /** A new connection of this seat waits. */
  holds(token) {
    return this.isLocked(token) || this.isSilent(token);
  }

  linksOf(token) {
    return [...this.links].filter(link => link.token === token);
  }

  /** The seat in words: a name, de spelleider or het scherm. */
  subjectOf(link) {
    const known = this.seats.get(link.token)?.subject;
    if (known) return known;
    if (link.subject === null) {
      try {
        const view = this.engine.snapshot(link.code, link.token);
        link.subject = view.you.role === 'host' ? 'de spelleider' : view.you.role === 'display' ? 'het scherm' : (view.players.find(player => player.id === view.you.player_id)?.name ?? 'een speler');
      } catch {
        link.subject = 'een verbinding';
      }
    }
    return link.subject;
  }

  lock(token, ms = this.lockMs) {
    this.speak(token, { quiet: true });
    const seat = this.seat(token);
    clearTimeout(seat.lockTimer);
    seat.lockedUntil = performance.now() + ms;
    seat.lockTimer = setTimeout(() => this.unlock(token), ms);
    seat.lockTimer.unref?.();
    this.watchReturn(seat, 'lock');
    for (const link of this.linksOf(token)) if (link.started) link.kill();
    this.notify();
  }

  unlock(token) {
    const seat = this.seats.get(token);
    if (!seat || seat.lockedUntil === null) return;
    clearTimeout(seat.lockTimer);
    seat.lockTimer = null;
    seat.lockedUntil = null;
    for (const link of this.linksOf(token)) link.begin();
    this.notify();
  }

  silence(token, ms = this.lockMs) {
    this.unlock(token);
    const seat = this.seat(token);
    clearTimeout(seat.silenceTimer);
    seat.silentUntil = performance.now() + ms;
    seat.silenceTimer = setTimeout(() => this.speak(token), ms);
    seat.silenceTimer.unref?.();
    for (const link of this.linksOf(token)) if (link.started) link.mute(true);
    this.notify();
  }

  speak(token, { quiet = false } = {}) {
    const seat = this.seats.get(token);
    if (!seat || seat.silentUntil === null) return;
    clearTimeout(seat.silenceTimer);
    seat.silenceTimer = null;
    seat.silentUntil = null;
    for (const link of this.linksOf(token)) {
      if (link.started) link.mute(false);
      else if (!this.isLocked(token)) link.begin();
    }
    if (!quiet && seat.subject) this.log(`${capital(seat.subject)} is niet meer stil; wat bleef hangen, komt nu aan.`);
    this.notify();
  }

  watchReturn(seat, why) {
    clearTimeout(seat.returnTimer);
    seat.returning = { why, since: performance.now() };
    seat.returnTimer = setTimeout(() => {
      seat.returning = null;
      this.notify();
    }, RETURN_MS + (why === 'lock' && seat.lockedUntil ? seat.lockedUntil - performance.now() : 0));
    seat.returnTimer.unref?.();
  }

  /** The first answer to a new connection that is no refusal: the seat is back. */
  connected(link) {
    const seat = this.seats.get(link.token);
    if (!seat?.returning || seat.lockedUntil !== null || link.created < seat.returning.since) return;
    const away = performance.now() - seat.returning.since;
    clearTimeout(seat.returnTimer);
    seat.returning = null;
    this.log(`${capital(this.subjectOf(link))} is weer verbonden na ${seconds(away)}.`);
    this.notify();
  }

  /** The name of the action to send twice, once. */
  takeDouble(link, message) {
    const seat = this.seats.get(link.token);
    if (!seat?.double || typeof message.name !== 'string') return null;
    seat.double = false;
    this.notify();
    return message.name;
  }

  /** The copy reached socket.mjs. */
  doubled(link, name) {
    const seat = this.seats.get(link.token);
    if (seat) seat.doubled = name;
    this.log(`De actie ${name} van ${this.subjectOf(link)} kwam twee keer aan.`);
    this.notify();
  }

  stats(code) {
    let stats = this.rooms.get(code);
    if (!stats) this.rooms.set(code, (stats = { refused: null, peak: 0, warned: new Set() }));
    return stats;
  }

  countRealtime(link) {
    const now = performance.now();
    if (link.stamps.length < MAX_STAMPS) link.stamps.push(now);
    const rate = link.rate(now);
    const stats = this.stats(link.code);
    stats.peak = Math.max(stats.peak, rate);
    if (rate > RATE_PER_SECOND && !stats.warned.has('realtime')) {
      stats.warned.add('realtime');
      this.warn(
        `Kamer ${link.code}: ${this.subjectOf(link)} stuurde meer dan ${RATE_PER_SECOND} realtime-berichten in één seconde. De engine staat ${RATE_PER_SECOND} per seconde per verbinding toe; bij aanhoudend verkeer daarboven raakt de buffer van ${BURST} leeg en gooit hij berichten weg (rt.throttled).`,
      );
      this.notify();
    }
    // The overview follows the meter only when it shows it; otherwise open tabs stay quiet.
    if (!this.ticker && (this.on || stats.warned.size)) {
      this.ticker = setInterval(() => this.tick(), TICK_MS);
      this.ticker.unref?.();
    }
  }

  /** Keeps the realtime meter current while messages flow, and stops when they do; the overview hears only changes. */
  tick() {
    const now = performance.now();
    const code = this.session()?.code ?? null;
    const watched = this.on || Boolean(this.rooms.get(code)?.warned.size);
    const busy = watched && [...this.links].some(link => link.rate(now) > 0);
    const shown = code && watched ? stringify(this.budget(code)?.realtime ?? null) : null;
    if (shown !== this.shown) {
      this.shown = shown;
      if (watched) this.notify();
    }
    if (!busy) {
      clearInterval(this.ticker);
      this.ticker = null;
    }
  }

  stateRefused(link, bytes) {
    const stats = this.stats(link.code);
    stats.refused = { bytes };
    if (!stats.warned.has('state')) {
      stats.warned.add('state');
      const [size, limit] = sizes(bytes, MAX_STATE_BYTES);
      this.warn(
        `Kamer ${link.code}: ${this.subjectOf(link)} stuurde een set_state van ${size}. De engine staat voor public_state, host_state en player_states samen ${limit} toe en weigerde hem met state_too_large; de vorige state blijft staan.`,
      );
    }
    this.notify();
  }

  /** The budget of a room for the overview, or null when it does not exist. */
  budget(code) {
    const live = this.engine.rooms.get(code);
    if (!live) return null;
    let bytes = this.sizes.get(live.data);
    if (bytes === undefined) this.sizes.set(live.data, (bytes = stateBytes(live.data)));
    const now = performance.now();
    let rate = 0;
    let busiest = null;
    for (const link of this.links) {
      if (link.code !== code || !link.started) continue;
      const count = link.rate(now);
      if (count > rate) [rate, busiest] = [count, link];
    }
    const stats = this.rooms.get(code);
    return {
      state: { bytes, limit: MAX_STATE_BYTES, refused: stats?.refused?.bytes ?? null },
      realtime: { rate, limit: RATE_PER_SECOND, peak: stats?.peak ?? 0, busiest: busiest ? this.subjectOf(busiest) : null },
      warned: stats ? [...stats.warned].sort() : [],
    };
  }

  /** What the overview shows of one seat, by its credential token. */
  status(token) {
    const seat = this.seats.get(token);
    const left = until => (until != null ? Math.max(0, Math.ceil(until - performance.now())) : null);
    return {
      offline_ms: left(seat?.lockedUntil),
      silent_ms: left(seat?.silentUntil),
      returning: seat?.returning && seat.lockedUntil === null ? seat.returning.why : null,
      delay: Boolean(seat?.delay),
      double: Boolean(seat?.double),
      doubled: seat?.doubled ?? null,
    };
  }

  overview(code) {
    return { on: this.on, lock_ms: this.lockMs, delay_ms: this.delayMs, budget: code ? this.budget(code) : null };
  }

  setOn(on) {
    if (on === this.on) return;
    this.on = on;
    if (!on) {
      // The delay goes first, so that what waited for the lock goes on without it.
      for (const [token, seat] of this.seats) {
        Object.assign(seat, { delay: false, double: false, doubled: null });
        this.unlock(token);
        this.speak(token, { quiet: true });
      }
    }
    this.log(on ? 'Chaos aan: storingen per stoel staan in het overzicht.' : 'Chaos uit: alle stoelen werken weer normaal.');
    this.notify();
  }

  /** A disturbance from the overview: {kind, seat, on, ms}, with seat an id of the overview such as player-1. */
  async command({ kind, seat: id = null, on = null, ms = null }) {
    if (!CHAOS_KINDS.includes(kind)) throw bad(`Kies een van ${CHAOS_KINDS.join(', ')}.`);
    if (on !== null && typeof on !== 'boolean') throw bad('Geef on mee als true of false.');
    if (ms !== null && (!Number.isInteger(ms) || ms < MIN_MS || ms > MAX_MS)) throw bad(`Kies voor ms ${MIN_MS} tot ${MAX_MS}.`);
    if (kind === 'switch') {
      if (on === null) throw bad('Geef on mee als true of false.');
      this.setOn(on);
      return;
    }
    const session = this.session();
    const seat = session?.seatById(id);
    if (!seat) throw notFound('seat_not_found', 'Deze stoel bestaat niet.');
    if (!this.on) throw conflict('chaos_off', 'Zet eerst Chaos aan.');
    if (!ROLES[kind].includes(seat.role)) throw bad(REFUSED[kind]);
    const subject = seat.role === 'host' ? 'de spelleider' : seat.role === 'display' ? 'het scherm' : seat.label;
    const { credential } = seat;
    const presence = credential ? this.engine.presence(credential.code) : null;
    if (!presence || credential.code !== session.code || (seat.role === 'player' && !(credential.player_id in presence.players))) {
      throw conflict('seat_empty', `${capital(subject)} zit niet in de kamer.`);
    }
    const { token } = credential;
    const state = this.seat(token, { code: credential.code, subject });
    const wanted = on ?? true;
    const length = ms ?? this.lockMs;
    if (kind === 'lock') {
      if (!wanted) this.unlock(token);
      else {
        this.lock(token, length);
        this.log(`${capital(subject)} gaat ${seconds(length)} offline: telefoon op slot.`);
      }
    } else if (kind === 'silence') {
      if (!wanted) this.speak(token);
      else {
        this.silence(token, length);
        this.log(`${capital(subject)} valt ${seconds(length)} stil: de verbinding blijft open, maar er gaat niets heen of terug.`);
      }
    } else if (kind === 'delay') {
      if (state.delay !== wanted) this.log(wanted ? `${capital(subject)} krijgt ${this.delayMs} ms vertraging per richting.` : `${capital(subject)} heeft geen vertraging meer.`);
      state.delay = wanted;
    } else if (kind === 'double') {
      state.double = wanted;
      state.doubled = null;
    } else if (kind === 'leave') {
      this.log(`${capital(subject)} vertrekt${presence.status === 'running' ? ' midden in het spel' : ''}.`);
      this.forget(token);
      this.engine.leave(credential.code, token);
    } else {
      this.watchReturn(state, 'refresh');
      this.log(`${capital(subject)} ververst het tabblad.`);
    }
    this.notify();
  }

  forget(token) {
    const seat = this.seats.get(token);
    if (!seat) return;
    seat.delay = false;
    this.unlock(token);
    this.speak(token, { quiet: true });
    clearTimeout(seat.returnTimer);
    this.seats.delete(token);
  }

  /** A room is gone: forget its seats and budget. Held connections go on, and the engine refuses them. */
  forgetRoom(code) {
    for (const [token, seat] of [...this.seats]) if (seat.code === code) this.forget(token);
    this.rooms.delete(code);
  }

  close() {
    this.closing = true;
    clearInterval(this.ticker);
    this.ticker = null;
    for (const seat of this.seats.values()) {
      clearTimeout(seat.lockTimer);
      clearTimeout(seat.silenceTimer);
      clearTimeout(seat.returnTimer);
    }
    for (const link of [...this.links]) link.finishClose();
  }
}
