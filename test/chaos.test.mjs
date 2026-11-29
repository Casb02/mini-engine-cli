import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { gameFiles } from '../vendor/sdk/bin/templates.mjs';
import { MiniEngine } from '../vendor/sdk/dist/mini-engine.js';
import { Chaos, DELAY_MS, LOCK_MS, stateBytes } from '../src/dev/chaos.mjs';
import { DevEngine, MAX_STATE_BYTES } from '../src/dev/engine.mjs';
import { loadPackage } from '../src/dev/package.mjs';
import { RATE_PER_SECOND } from '../src/dev/realtime.mjs';
import { startDev as startDevServer } from '../src/dev/server.mjs';
import { serveRoomSocket } from '../src/dev/socket.mjs';
import { BIN, tempHome } from './helpers/run.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, what, timeout = 8000) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${what}`);
    await sleep(10);
  }
}

async function writeGame(root, slug) {
  const dir = join(root, slug);
  for (const [name, content] of Object.entries(gameFiles(slug))) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), content);
  }
  return dir;
}

/** The side of a WebSocketConnection that socket.mjs and the chaos layer use, with the client in say(). */
class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
    this.pings = 0;
    this.open = true;
    this.finished = false;
    this.closedWith = undefined;
  }

  sendText(text) {
    if (!this.open) return false;
    this.sent.push(text);
    return true;
  }

  ping() {
    this.pings += 1;
  }

  close(code) {
    this.open = false;
    this.closedWith = code ?? null;
  }

  finish() {
    if (this.finished) return;
    this.finished = true;
    this.open = false;
    this.emit('close');
  }

  say(value) {
    this.emit('text', typeof value === 'string' ? value : JSON.stringify(value));
  }
}

const HOST = 'h'.repeat(64);
const DANI = 'd'.repeat(64);
const NORMAL = { offline_ms: null, silent_ms: null, returning: null, delay: false, double: false, doubled: null };

/** A chaos layer over a stub engine with one running room, a host and Dani; connect() returns what socket.mjs would see. */
function layer({ delayMs = 60, lockMs = 150, authMs = 5000 } = {}) {
  const logs = [];
  const left = [];
  const counts = { notify: 0 };
  const engine = {
    rooms: new Map([['ABCDEF', { data: { code: 'ABCDEF', public_state: {}, host_state: null, player_states: {} } }]]),
    presence: code => (code === 'ABCDEF' ? { status: 'running', players: { dani: true } } : null),
    snapshot: (code, token) => ({ you: token === HOST ? { role: 'host', player_id: null } : { role: 'player', player_id: 'dani' }, players: [{ id: 'dani', name: 'Dani' }] }),
    leave: (code, token) => left.push(token),
  };
  const seats = {
    host: { role: 'host', label: 'Spelleider', credential: { code: 'ABCDEF', token: HOST, player_id: null } },
    'player-1': { role: 'player', label: 'Dani', credential: { code: 'ABCDEF', token: DANI, player_id: 'dani' } },
  };
  const session = { code: 'ABCDEF', seatById: id => seats[id] ?? null };
  const chaos = new Chaos({ engine, session: () => session, log: text => logs.push(text), warn: text => logs.push(`! ${text}`), notify: () => (counts.notify += 1), delayMs, lockMs, authMs });
  const connect = token => {
    const ws = new FakeSocket();
    const seen = { ws, frames: [], pongs: 0, started: false, socket: null };
    chaos.serve(ws, 'ABCDEF', socket => {
      seen.started = true;
      seen.socket = socket;
      socket.on('text', text => {
        try {
          seen.frames.push(JSON.parse(text));
        } catch {
          seen.frames.push(text);
        }
      });
      socket.on('pong', () => (seen.pongs += 1));
      socket.on('close', () => seen.frames.push('closed'));
    });
    if (token) ws.say({ type: 'auth', token });
    return seen;
  };
  return { chaos, logs, left, counts, connect };
}

describe('the chaos layer', () => {
  test('without a disturbance every frame passes at once and in order, both ways, and a close once', () => {
    const { connect } = layer();
    const dani = connect(DANI);
    assert.equal(dani.started, true);
    dani.ws.say({ type: 'ping', request_id: '1' });
    dani.ws.say('geen json');
    assert.deepEqual(dani.frames, [{ type: 'auth', token: DANI }, { type: 'ping', request_id: '1' }, 'geen json'], 'text that is no JSON reaches socket.mjs too, which refuses it');
    dani.socket.sendText('{"type":"ack"}');
    assert.deepEqual(dani.ws.sent, ['{"type":"ack"}']);
    dani.socket.ping();
    dani.ws.emit('pong');
    assert.equal(dani.ws.pings, 1);
    assert.equal(dani.pongs, 1);
    dani.socket.close();
    assert.equal(dani.ws.closedWith, null);
    dani.ws.finish();
    dani.ws.finish();
    assert.equal(dani.frames.filter(frame => frame === 'closed').length, 1);
  });

  test('a delay holds every frame of that seat both ways and in order, and switching it off lets them through in order', async () => {
    const { chaos, connect, logs } = layer({ delayMs: 80 });
    const dani = connect(DANI);
    const host = connect(HOST);
    await chaos.command({ kind: 'switch', on: true });
    await chaos.command({ kind: 'delay', seat: 'player-1', on: true });
    assert.equal(chaos.status(DANI).delay, true);
    const start = performance.now();
    dani.ws.say({ type: 'ready', ready: true, request_id: 'a' });
    dani.ws.say({ type: 'ready', ready: false, request_id: 'b' });
    dani.socket.sendText('{"type":"ack","request_id":"a"}');
    host.ws.say({ type: 'ping', request_id: 'h' });
    assert.equal(dani.frames.length, 1, 'only the auth, from before the delay');
    assert.equal(host.frames.length, 2, 'the host has no delay');
    assert.deepEqual(dani.ws.sent, []);
    await until(() => dani.frames.length === 3, 'the delayed frames');
    assert.ok(performance.now() - start >= 75, 'they waited the delay');
    assert.deepEqual(dani.frames.slice(1).map(frame => frame.request_id), ['a', 'b']);
    await until(() => dani.ws.sent.length === 1, 'the delayed answer');
    dani.ws.say({ type: 'ready', ready: true, request_id: 'c' });
    await chaos.command({ kind: 'delay', seat: 'player-1', on: false });
    dani.ws.say({ type: 'ready', ready: true, request_id: 'd' });
    assert.equal(dani.frames.length, 3, 'd waits for c, which is still on its way');
    await until(() => dani.frames.length === 5, 'c and d');
    assert.deepEqual(dani.frames.slice(3).map(frame => frame.request_id), ['c', 'd']);
    dani.ws.say({ type: 'ready', ready: true, request_id: 'e' });
    assert.equal(dani.frames.at(-1).request_id, 'e', 'without the delay at once again');
    assert.deepEqual(logs.slice(1), ['Dani krijgt 80 ms vertraging per richting.', 'Dani heeft geen vertraging meer.']);
  });

  test('a double action arrives as a second tap: its own request_id and action_id; doubled once the copy arrived', async () => {
    const { chaos, connect, logs } = layer({ delayMs: 60 });
    const dani = connect(DANI);
    const actions = () => dani.frames.filter(frame => frame.type === 'action');
    await chaos.command({ kind: 'switch', on: true });
    await chaos.command({ kind: 'double', seat: 'player-1' });
    assert.equal(chaos.status(DANI).double, true);
    dani.ws.say({ type: 'ready', ready: true, request_id: '1' });
    dani.ws.say({ type: 'action', name: 'stem', data: { ja: true }, request_id: '2', action_id: 'x' });
    dani.ws.say({ type: 'action', name: 'stem', data: { ja: false }, request_id: '3', action_id: 'y' });
    const [first, copy, next] = actions();
    assert.deepEqual([first.request_id, first.action_id, first.data], ['2', 'x', { ja: true }]);
    assert.equal(copy.request_id, 'dubbel-1', 'its own request_id: a host must not deduplicate on request_id');
    assert.match(copy.action_id, /^dubbel-[0-9a-f-]{36}$/);
    assert.deepEqual([copy.name, copy.data], ['stem', { ja: true }]);
    assert.deepEqual([next.request_id, actions().length], ['3', 3], 'the next action once');
    assert.deepEqual(chaos.status(DANI), { ...NORMAL, doubled: 'stem' });
    assert.ok(logs.includes('De actie stem van Dani kwam twee keer aan.'));
    // Without an action_id the copy has none either; with a delay, doubled waits for the copy.
    await chaos.command({ kind: 'delay', seat: 'player-1', on: true });
    await chaos.command({ kind: 'double', seat: 'player-1' });
    dani.ws.say({ type: 'action', name: 'klaar', data: {}, request_id: '4' });
    assert.deepEqual(chaos.status(DANI), { ...NORMAL, delay: true }, 'disarmed, but the copy is still on its way');
    await until(() => actions().length === 5, 'the delayed pair');
    assert.equal(actions()[4].request_id, 'dubbel-2');
    assert.equal(Object.hasOwn(actions()[4], 'action_id'), false);
    assert.equal(chaos.status(DANI).doubled, 'klaar');
    chaos.close();
  });

  test('a lock drops the seat at once and holds its new connection until the lock ends; then it is back by itself', async () => {
    const { chaos, connect, logs } = layer({ lockMs: 150 });
    const dani = connect(DANI);
    await chaos.command({ kind: 'switch', on: true });
    await chaos.command({ kind: 'lock', seat: 'player-1' });
    assert.equal(dani.ws.finished, true, 'the network went');
    assert.equal(dani.frames.at(-1), 'closed', 'socket.mjs detaches the seat');
    assert.deepEqual(dani.ws.sent, [], 'no closed message, as on a phone that loses its network');
    assert.ok(chaos.status(DANI).offline_ms > 100);
    assert.equal(logs.at(-1), 'Dani gaat 150 ms offline: telefoon op slot.');
    const again = connect(DANI);
    assert.equal(again.started, false, 'the reconnect is held');
    const host = connect(HOST);
    assert.equal(host.started, true, 'another seat connects as always');
    assert.deepEqual(host.frames, [{ type: 'auth', token: HOST }]);
    await until(() => again.started, 'the end of the lock', 1000);
    assert.deepEqual(again.frames, [{ type: 'auth', token: DANI }], 'the auth that waited goes first');
    assert.deepEqual(chaos.status(DANI), { ...NORMAL, returning: 'lock' });
    again.socket.sendText('{"room":{},"type":"snapshot"}');
    assert.equal(chaos.status(DANI).returning, null);
    assert.match(logs.at(-1), /^Dani is weer verbonden na 1\d\d ms\.$/);
    // Unlocking early lets a held connection through at once.
    await chaos.command({ kind: 'lock', seat: 'player-1', ms: 5000 });
    const held = connect(DANI);
    await chaos.command({ kind: 'lock', seat: 'player-1', on: false });
    assert.equal(held.started, true);
    assert.equal(chaos.status(DANI).offline_ms, null);
  });

  test('what is on its way when the lock comes is lost, both ways', async () => {
    const { chaos, connect } = layer({ delayMs: 100, lockMs: 5000 });
    const dani = connect(DANI);
    await chaos.command({ kind: 'switch', on: true });
    await chaos.command({ kind: 'delay', seat: 'player-1', on: true });
    dani.ws.say({ type: 'action', name: 'stem', data: {}, request_id: '1' });
    dani.socket.sendText('{"type":"ack","request_id":"0"}');
    await chaos.command({ kind: 'lock', seat: 'player-1' });
    await sleep(200);
    assert.deepEqual(dani.frames, [{ type: 'auth', token: DANI }, 'closed'], 'the action never reached the engine');
    assert.deepEqual(dani.ws.sent, [], 'the answer never reached the phone');
    chaos.close();
  });

  test('a connection that names its seat only after the lock is dropped as well', async () => {
    const { chaos, connect } = layer({ lockMs: 5000 });
    const early = connect(null);
    assert.equal(early.started, true);
    await chaos.command({ kind: 'switch', on: true });
    await chaos.command({ kind: 'lock', seat: 'player-1' });
    early.ws.say({ type: 'auth', token: DANI });
    assert.equal(early.ws.finished, true);
    assert.deepEqual(early.frames, ['closed'], 'socket.mjs never saw the auth, only that the connection went');
    chaos.close();
  });

  test('during a lock a connection that says nothing is refused after the same five seconds as always', async () => {
    const { chaos, connect } = layer({ lockMs: 5000, authMs: 100 });
    await chaos.command({ kind: 'switch', on: true });
    await chaos.command({ kind: 'lock', seat: 'player-1' });
    const silent = connect(null);
    assert.equal(silent.started, false);
    await until(() => silent.ws.sent.length, 'the refusal', 1000);
    assert.deepEqual(JSON.parse(silent.ws.sent[0]), { error: { code: 'auth_timeout', message: 'Authenticeer binnen vijf seconden.' }, request_id: null, type: 'error' });
    assert.equal(silent.ws.closedWith, null, 'closed, as socket.mjs closes it');
    assert.equal(silent.started, false, 'socket.mjs never had it, so it never waited five seconds more');
    chaos.close();
  });

  test('Stil keeps the connection open but lets nothing through, pings neither, until it ends; then what waited arrives', async () => {
    const { chaos, connect, logs } = layer({ lockMs: 150 });
    const dani = connect(DANI);
    await chaos.command({ kind: 'switch', on: true });
    await chaos.command({ kind: 'silence', seat: 'player-1' });
    assert.equal(logs.at(-1), 'Dani valt 150 ms stil: de verbinding blijft open, maar er gaat niets heen of terug.');
    assert.equal(dani.ws.finished, false, 'the connection stays');
    assert.ok(chaos.status(DANI).silent_ms > 100);
    dani.ws.say({ type: 'action', name: 'stem', data: {}, request_id: '1' });
    dani.ws.emit('pong');
    dani.socket.sendText('{"type":"snapshot"}');
    dani.socket.ping();
    const again = connect(DANI);
    assert.deepEqual([dani.frames.length, dani.pongs, dani.ws.sent.length, dani.ws.pings], [1, 0, 0, 0], 'nothing goes either way');
    assert.equal(again.started, false, 'a new connection of the seat waits as well');
    await until(() => !chaos.isSilent(DANI), 'the end of the silence', 1000);
    assert.equal(dani.frames.at(-1).request_id, '1', 'the action arrives late');
    assert.deepEqual(dani.ws.sent, ['{"type":"snapshot"}']);
    assert.equal(again.started, true);
    assert.equal(logs.at(-1), 'Dani is niet meer stil; wat bleef hangen, komt nu aan.');
    assert.deepEqual(chaos.status(DANI), NORMAL);
    chaos.close();
  });

  test('a refresh of the host is watched until the host is back', async () => {
    const { chaos, connect, logs } = layer();
    connect(HOST);
    await chaos.command({ kind: 'switch', on: true });
    await chaos.command({ kind: 'refresh', seat: 'host' });
    assert.equal(chaos.status(HOST).returning, 'refresh');
    assert.equal(logs.at(-1), 'De spelleider ververst het tabblad.');
    await sleep(30);
    const page = connect(HOST);
    page.socket.sendText('{"room":{},"type":"snapshot"}');
    assert.equal(chaos.status(HOST).returning, null);
    assert.match(logs.at(-1), /^De spelleider is weer verbonden na \d+ ms\.$/);
    chaos.close();
  });

  test('the default lock and silence are twenty seconds and the delay 800 ms', async () => {
    assert.equal(LOCK_MS, 20_000);
    assert.equal(DELAY_MS, 800);
    const { chaos, logs } = layer({ lockMs: LOCK_MS, delayMs: DELAY_MS });
    await chaos.command({ kind: 'switch', on: true });
    await chaos.command({ kind: 'lock', seat: 'player-1' });
    assert.ok(chaos.status(DANI).offline_ms > 19_000 && chaos.status(DANI).offline_ms <= 20_000);
    assert.equal(logs.at(-1), 'Dani gaat 20 s offline: telefoon op slot.');
    assert.deepEqual(chaos.overview(null), { on: true, lock_ms: 20_000, delay_ms: 800, budget: null });
    chaos.close();
  });

  test('switching off undoes every disturbance; leaving goes through the engine', async () => {
    const { chaos, connect, left, logs } = layer({ lockMs: 5000 });
    const dani = connect(DANI);
    await chaos.command({ kind: 'switch', on: true });
    await chaos.command({ kind: 'silence', seat: 'host' });
    await chaos.command({ kind: 'delay', seat: 'player-1', on: true });
    await chaos.command({ kind: 'double', seat: 'player-1' });
    await chaos.command({ kind: 'lock', seat: 'player-1' });
    assert.equal(dani.ws.finished, true);
    const held = connect(DANI);
    assert.equal(held.started, false);
    await chaos.command({ kind: 'switch', on: false });
    assert.equal(held.started, true, 'the held connection goes on');
    assert.deepEqual(held.frames, [{ type: 'auth', token: DANI }], 'at once, without the delay it had');
    assert.deepEqual(chaos.status(DANI), { ...NORMAL, returning: 'lock' });
    assert.deepEqual(chaos.status(HOST), NORMAL);
    held.ws.say({ type: 'action', name: 'stem', data: {}, request_id: '1' });
    assert.equal(held.frames.filter(frame => frame.type === 'action').length, 1, 'no double any more');
    assert.equal(logs.at(-1), 'Chaos uit: alle stoelen werken weer normaal.');
    await chaos.command({ kind: 'switch', on: true });
    await chaos.command({ kind: 'leave', seat: 'player-1' });
    assert.deepEqual(left, [DANI]);
    assert.equal(logs.at(-1), 'Dani vertrekt midden in het spel.');
    chaos.close();
  });

  test('the overview hears of realtime only with the switch on or after a warning, and only when a value changes', async () => {
    const { chaos, connect, counts } = layer();
    const dani = connect(DANI);
    for (let index = 0; index < 10; index += 1) dani.ws.say({ type: 'rt.emit', channel: 'tik' });
    await sleep(600);
    assert.equal(counts.notify, 0, 'open tabs stay quiet');
    assert.equal(chaos.ticker, null);
    await chaos.command({ kind: 'switch', on: true });
    counts.notify = 0;
    for (let index = 0; index < 5; index += 1) dani.ws.say({ type: 'rt.emit', channel: 'tik' });
    await until(() => chaos.ticker === null, 'the ticker to stop', 3000);
    assert.ok(counts.notify >= 1 && counts.notify <= 3, `${counts.notify} updates for one burst`);
  });

  test('refuses what does not fit: chaos off, the wrong seat, an unknown kind or seat, a wrong on or ms', async () => {
    const { chaos } = layer();
    const refused = async (input, code, message) => {
      await assert.rejects(chaos.command(input), error => error.code === code && (!message || message.test(error.message)), JSON.stringify(input));
    };
    await refused({ kind: 'lock', seat: 'player-1' }, 'chaos_off', /Zet eerst Chaos aan/);
    await refused({ kind: 'switch' }, 'invalid_request', /Geef on mee als true of false/);
    await refused({ kind: 'switch', on: 'ja' }, 'invalid_request', /Geef on mee als true of false/);
    await refused({ kind: 'rejoin', seat: 'player-1' }, 'invalid_request', /Kies een van switch, lock, silence/);
    await chaos.command({ kind: 'switch', on: true });
    await refused({ kind: 'lock', seat: 'player-9' }, 'seat_not_found');
    await refused({ kind: 'double', seat: 'host' }, 'invalid_request', /Alleen spelers sturen acties/);
    await refused({ kind: 'leave', seat: 'host' }, 'invalid_request', /Alleen een speler kan vertrekken/);
    await refused({ kind: 'refresh', seat: 'player-1' }, 'invalid_request', /Alleen de spelleider/);
    for (const ms of [50, 200_000, 1500.5, '2000', -1]) await refused({ kind: 'lock', seat: 'player-1', ms }, 'invalid_request', /^Kies voor ms 100 tot 120000\.$/);
  });
});

describe('the budget of a room', () => {
  let home;
  let cleanup;
  before(async () => ({ home, cleanup } = await tempHome()));
  after(() => cleanup());

  /** A real dev engine and socket.mjs behind the chaos layer; the host of a template room is connected. */
  async function room() {
    const pkg = await loadPackage(await writeGame(home, `budget${Math.random().toString(36).slice(2, 8)}`));
    const engine = new DevEngine({ game: { metadata: pkg.metadata, data: null, leakVersion: 0 } });
    const host = engine.createRoom({ game_id: pkg.metadata.id });
    const warnings = [];
    const chaos = new Chaos({ engine, warn: text => warnings.push(text) });
    const open = async token => {
      const ws = new FakeSocket();
      chaos.serve(ws, host.code, socket => serveRoomSocket(socket, engine, host.code));
      ws.say({ type: 'auth', token });
      await until(() => ws.sent.length >= 2, 'the snapshot and the values');
      return { ws, answers: () => ws.sent.map(text => JSON.parse(text)) };
    };
    return { engine, host, chaos, warnings, open, ...(await open(host.token)) };
  }

  const sized = bytes => {
    const state = { public_state: { s: '' }, host_state: null, player_states: {} };
    state.public_state.s = 'x'.repeat(bytes - stateBytes(state));
    return state;
  };

  test('counts the state as the engine does, and warns once, only when the engine refused it as too large', async () => {
    const { engine, host, chaos, ws, warnings, answers, open } = await room();
    const answer = async (socket, id) => (await until(() => socket.answers().find(item => item.request_id === id), id)).error?.code ?? 'ack';
    assert.equal(stateBytes(sized(MAX_STATE_BYTES)), MAX_STATE_BYTES);
    // Refused for another reason first: an old version, and a player who may not publish.
    ws.say({ type: 'set_state', expected_version: 7, request_id: 'oud', ...sized(MAX_STATE_BYTES + 1) });
    assert.equal(await answer({ answers }, 'oud'), 'version_conflict');
    const dani = await open(engine.join(host.code, 'Dani').token);
    dani.ws.say({ type: 'set_state', expected_version: 1, request_id: 'speler', ...sized(MAX_STATE_BYTES + 500) });
    assert.equal(await answer(dani, 'speler'), 'forbidden');
    assert.deepEqual(warnings, [], 'no state_too_large, so no warning');
    assert.equal(chaos.budget(host.code).state.refused, null);
    const version = engine.snapshot(host.code, host.token).version;
    ws.say({ type: 'set_state', expected_version: version, request_id: 'vol', ...sized(MAX_STATE_BYTES) });
    assert.equal(await answer({ answers }, 'vol'), 'ack', 'the engine takes exactly 64 KiB');
    assert.equal(chaos.budget(host.code).state.bytes, MAX_STATE_BYTES, 'the meter shows what the engine stored');
    for (const id of ['te-groot', 'nog-eens']) ws.say({ type: 'set_state', expected_version: version + 1, request_id: id, ...sized(MAX_STATE_BYTES + 1) });
    assert.equal(await answer({ answers }, 'nog-eens'), 'state_too_large');
    assert.equal(answers().find(item => item.request_id === 'te-groot').error.code, 'state_too_large');
    assert.deepEqual(warnings, [
      `Kamer ${host.code}: de spelleider stuurde een set_state van 65537 bytes. De engine staat voor public_state, host_state en player_states samen 65536 bytes toe en weigerde hem met state_too_large; de vorige state blijft staan.`,
    ]);
    assert.deepEqual(chaos.budget(host.code).state, { bytes: MAX_STATE_BYTES, limit: MAX_STATE_BYTES, refused: MAX_STATE_BYTES + 1 });
    assert.equal(engine.snapshot(host.code, host.token).version, version + 1, 'the state stays as it was');
    chaos.close();
  });

  test('counts realtime messages per connection in the last second and warns once above 60', async () => {
    const { host, chaos, ws, warnings } = await room();
    for (let index = 0; index < RATE_PER_SECOND; index += 1) ws.say({ type: 'rt.emit', channel: 'tik', data: index });
    assert.deepEqual(warnings, [], '60 in one second is allowed');
    assert.deepEqual(chaos.budget(host.code).realtime, { rate: 60, limit: 60, peak: 60, busiest: 'de spelleider' });
    ws.say({ type: 'rt.set', key: 'x', value: 1 });
    ws.say({ type: 'rt.emit', channel: 'tik' });
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /de spelleider stuurde meer dan 60 realtime-berichten in één seconde\. De engine staat 60 per seconde per verbinding toe; bij aanhoudend verkeer daarboven raakt de buffer van 120 leeg/);
    assert.deepEqual(chaos.budget(host.code).warned, ['realtime']);
    await sleep(1050);
    assert.equal(chaos.budget(host.code).realtime.rate, 0, 'a second later the meter is back at zero');
    assert.equal(chaos.budget(host.code).realtime.peak, 62, 'the peak stays');
    chaos.close();
  });
});

describe('a player who left takes the seat again', () => {
  let home;
  let cleanup;
  const running = [];
  before(async () => ({ home, cleanup } = await tempHome()));
  after(async () => {
    for (const dev of running) await dev.close();
    await cleanup();
  });

  async function serve(slug) {
    const logs = [];
    const dev = await startDevServer({ dir: await writeGame(home, slug), port: 0, players: 2, log: text => logs.push(text), warn: text => logs.push(text) });
    running.push(dev);
    const { session, engine } = dev;
    const rejoin = async seat => {
      const response = await fetch(`${dev.url}/__me/rejoin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seat }) });
      return { status: response.status, json: await response.json() };
    };
    const seat = id => session.state().seats.find(item => item.id === id);
    const leave = index => engine.leave(session.code, session.players[index].credential.token);
    const start = () => {
      for (const player of session.players) {
        if (player.credential.player_id in engine.presence(session.code).players) engine.ready(session.code, player.credential.token, true);
      }
      engine.lifecycle(session.code, session.host.credential.token, 'running');
    };
    return { dev, session, engine, logs, rejoin, seat, leave, start };
  }

  test('in the lobby, or with late joining, but not while seated, during a game without late joining, or on a phone', async () => {
    const { session, engine, logs, rejoin, seat, leave, start } = await serve('terugkomen');
    assert.equal((await rejoin('player-9')).json.error.code, 'seat_not_found');
    assert.equal((await rejoin('host')).json.error.code, 'invalid_request');
    assert.deepEqual([(await rejoin('player-1')).status, (await rejoin('player-1')).json.error.code], [409, 'still_seated']);

    // A player who left through the game comes back in the lobby, with a new credential.
    const before = session.players[0].credential;
    leave(0);
    assert.deepEqual([seat('player-1').left, seat('player-1').rejoin, seat('player-1').path], [true, true, null]);
    const back = await rejoin('player-1');
    assert.equal(back.status, 200);
    assert.notEqual(session.players[0].credential.token, before.token);
    assert.ok(back.json.seats.find(item => item.id === 'player-1').path);
    assert.ok(logs.includes('Dani doet weer mee.'));

    // During a game without late joining: not until the lobby.
    start();
    leave(1);
    assert.deepEqual([seat('player-2').left, seat('player-2').rejoin], [true, false]);
    assert.deepEqual([(await rejoin('player-2')).status, (await rejoin('player-2')).json.error.code], [409, 'room_started']);

    // With late joining: during the game as well.
    await session.newRoom();
    const host = session.host.credential;
    engine.configurePatch(session.code, host.token, engine.snapshot(session.code, host.token).version, { allow_late_join: true });
    start();
    leave(0);
    assert.equal(seat('player-1').rejoin, true);
    assert.equal((await rejoin('player-1')).status, 200);
    assert.equal(seat('player-1').left, undefined);

    // A phone comes back through the join page, not from the overview.
    session.players[1].remote = true;
    leave(1);
    assert.deepEqual([seat('player-2').left, seat('player-2').rejoin], [true, false]);
    const phone = await rejoin('player-2');
    assert.deepEqual([phone.status, phone.json.error.code], [409, 'remote_seat']);
    assert.match(phone.json.error.message, /aanmeldpagina/);
  });
});

describe('me dev with the chaos switch', () => {
  let home;
  let cleanup;
  let run;
  const clients = [];
  before(async () => ({ home, cleanup } = await tempHome()));
  after(async () => {
    for (const client of clients) client.close();
    if (run?.code === null) run.child.kill('SIGTERM');
    await run?.exited;
    await cleanup();
  });

  test('a seat on lock is offline and comes back by itself; a double action reaches the host twice; the budget warns once per kind', async () => {
    await writeGame(home, 'chaosspel');
    const child = spawn(process.execPath, [BIN, 'dev', 'chaosspel', '--port', '0', '--no-open'], { cwd: home, env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    run = { child, stdout: '', stderr: '', code: null };
    child.stdout.on('data', chunk => (run.stdout += chunk));
    child.stderr.on('data', chunk => (run.stderr += chunk));
    run.exited = new Promise(resolve => child.on('close', code => resolve((run.code = code))));
    const url = (await until(() => /Overzicht: (http:\/\/127\.0\.0\.1:\d+)/.exec(run.stdout) || (run.code !== null && ['', null]), 'me dev to start'))[1];
    assert.ok(url, run.stderr);
    const chaos = async body => {
      const response = await fetch(`${url}/__me/chaos`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: response.status, json: await response.json() };
    };
    const overview = async () => (await fetch(`${url}/__me/state`)).json();
    const state = await overview();
    const seat = id => state.seats.find(item => item.id === id);
    const credential = id => JSON.parse(decodeURIComponent(seat(id).hash));
    const open = id => {
      const client = new MiniEngine({ ...credential(id), baseUrl: `http://127.0.0.1:${seat(id).port}`, reconnectDelay: 100 });
      client.actions = [];
      client.on('action', action => client.actions.push(action));
      client.on('error', () => {});
      clients.push(client);
      return client.connect();
    };
    const host = open('host');
    const dani = open('player-1');
    await host.waitForSnapshot();
    await dani.waitForSnapshot();
    const daniId = credential('player-1').player_id;
    const daniOnline = () => host.room.players.find(player => player.id === daniId).connected;

    assert.equal((await chaos({ kind: 'lock', seat: 'player-1' })).json.error.code, 'chaos_off');
    const on = await chaos({ kind: 'switch', on: true });
    assert.equal(on.status, 200);
    assert.equal(on.json.chaos.on, true);
    assert.equal(on.json.chaos.budget.state.limit, 64 * 1024);

    // Op slot: offline at once, for everyone, and back by itself when the lock ends.
    const locked = Date.now();
    const lock = await chaos({ kind: 'lock', seat: 'player-1', ms: 1500 });
    assert.ok(lock.json.seats.find(item => item.id === 'player-1').chaos.offline_ms > 1000);
    await until(() => !dani.connected && !daniOnline(), 'Dani offline');
    await sleep(400);
    assert.equal(dani.connected, false, 'the reconnect waits for the lock');
    await until(() => dani.connected && daniOnline(), 'Dani back', 6000);
    assert.ok(Date.now() - locked >= 1400, `back after ${Date.now() - locked} ms`);
    await until(() => run.stdout.includes('Dani is weer verbonden na'), 'the return in the terminal');
    assert.match(run.stdout, /Dani gaat 1,5 s offline: telefoon op slot\./);
    const back = (await overview()).seats.find(item => item.id === 'player-1');
    assert.equal(back.connected, true);
    assert.deepEqual(back.chaos, NORMAL);

    // Dubbele actie: one tap of Dani, twice at the host, the second with its own request_id; then normal again.
    await chaos({ kind: 'double', seat: 'player-1' });
    await dani.action('stem', { ja: true });
    await until(() => host.actions.length === 2, 'the action twice');
    assert.deepEqual(host.actions.map(action => [action.name, action.player_id, action.data.ja]), [['stem', daniId, true], ['stem', daniId, true]]);
    assert.notEqual(host.actions[0].request_id, host.actions[1].request_id);
    assert.match(host.actions[1].request_id, /^dubbel-\d+$/);
    await dani.action('stem', { ja: false });
    await until(() => host.actions.length === 3, 'the next action');
    await sleep(100);
    assert.equal(host.actions.length, 3, 'the next action once');
    assert.match(run.stdout, /De actie stem van Dani kwam twee keer aan\./);

    // The budget: over 60 realtime messages in a second and a state over 64 KiB, each told once.
    for (let round = 0; round < 2; round += 1) {
      for (let index = 0; index < 70; index += 1) dani.realtime.emit('tik', { index });
      const refused = await host.setState({ expected_version: host.room.version, public_state: { groot: 'x'.repeat(65 * 1024) } }).catch(error => error);
      assert.equal(refused.code, 'state_too_large');
      await sleep(1100);
    }
    await until(() => run.stderr.includes('set_state van'), 'the state warning');
    assert.equal(run.stderr.match(/realtime-berichten in één seconde/g)?.length, 1, run.stderr);
    assert.equal(run.stderr.match(/stuurde een set_state van 65 KiB\. De engine staat voor public_state, host_state en player_states samen 64 KiB toe en weigerde hem/g)?.length, 1, run.stderr);
    const budget = (await overview()).chaos.budget;
    assert.deepEqual(budget.warned, ['realtime', 'state']);
    assert.ok(budget.state.refused > 64 * 1024);
    assert.equal(budget.realtime.peak, 70);

    // Off: everything back, without restarting me dev.
    await chaos({ kind: 'delay', seat: 'player-1', on: true });
    const off = await chaos({ kind: 'switch', on: false });
    assert.equal(off.json.chaos.on, false);
    assert.ok(off.json.seats.every(item => !item.chaos || (!item.chaos.delay && !item.chaos.double && item.chaos.offline_ms === null && item.chaos.silent_ms === null)));
    const started = Date.now();
    await dani.action('stem', { ja: true });
    assert.ok(Date.now() - started < 500, 'no delay any more');
    assert.equal(run.code, null, 'me dev still runs');
  });
});
