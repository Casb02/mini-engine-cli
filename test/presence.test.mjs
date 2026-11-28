import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { gameFiles } from '../vendor/sdk/bin/templates.mjs';
import { ApiClient, MiniEngine } from '../vendor/sdk/dist/mini-engine.js';
import { Delivery, parseFeatures, presenceEvent, REFRESH } from '../src/dev/delivery.mjs';
import { DevEngine } from '../src/dev/engine.mjs';
import { BIN, tempHome } from './helpers/run.mjs';

// Like the dev tests: set ME_DEV_PARITY_URL (and _GAME, with moderator and a display) to run the
// socket tests against a real Mini Engine instead of `me dev`.
const PARITY_URL = process.env.ME_DEV_PARITY_URL;
const PARITY_GAME = process.env.ME_DEV_PARITY_GAME;
const HOST_ACCOUNT = process.env.ME_DEV_PARITY_HOST_TOKEN;
const FEATURES = ['presence', 'dedupe'];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const json = text => JSON.parse(text);

const room = (version, host, players, secret = 'x') => ({
  code: 'ABCDEF',
  version,
  host_connected: host,
  players: players.map(([id, connected, ready]) => ({ id, name: id, connected, ready, account_id: null })),
  public_state: {},
  private_state: secret,
  you: { role: 'player', player_id: 'a' },
});

describe('delivery, as in the engine', () => {
  test('features name what the client handles; none means the old way', () => {
    assert.equal(parseFeatures([]), null);
    assert.equal(parseFeatures(['timers', 'PRESENCE']), null);
    assert.deepEqual(parseFeatures(['dedupe', 'presence', 'later']), { presence: true, dedupe: true });
  });

  test('the first projection is a full snapshot; unchanged ones are skipped', () => {
    const delivery = new Delivery({ presence: true, dedupe: true });
    const first = room(0, true, [['a', true, false], ['b', false, true]]);
    assert.deepEqual(json(delivery.snapshot(structuredClone(first), 1)), { type: 'snapshot', room: first });
    assert.equal(delivery.snapshot(structuredClone(first), 2), null);
  });

  test('presence or version alone becomes a small frame, both together a snapshot', () => {
    const delivery = new Delivery({ presence: true, dedupe: true });
    delivery.snapshot(room(3, true, [['a', true, false], ['b', true, false]]), 1);
    assert.deepEqual(json(delivery.snapshot(room(3, false, [['a', true, false], ['b', false, true]]), 2)), {
      type: 'presence',
      host_connected: false,
      players: [{ id: 'b', connected: false, ready: true }],
    });
    assert.deepEqual(json(delivery.snapshot(room(4, false, [['a', true, false], ['b', false, true]]), 3)), { type: 'version', version: 4 });
    const both = json(delivery.snapshot(room(5, true, [['a', true, false], ['b', false, true]]), 4));
    assert.equal(both.type, 'snapshot');
    assert.equal(both.room.version, 5);
    assert.equal(json(delivery.snapshot(room(5, true, [['a', true, false], ['b', false, true]], 'y'), 5)).type, 'snapshot');
  });

  test('presence events are forwarded once, in order, never when stale', () => {
    const delivery = new Delivery({ presence: true, dedupe: true });
    delivery.snapshot(room(0, true, [['a', true, false], ['b', true, false]]), 5);
    const offline = presenceEvent(0, true, ['b', false, false]);
    const online = presenceEvent(0, true, ['b', true, false]);
    assert.equal(delivery.presence(4, offline), null);
    assert.equal(delivery.presence(5, online), null);
    assert.deepEqual(json(delivery.presence(6, offline)), { type: 'presence', host_connected: true, players: [{ id: 'b', connected: false, ready: false }] });
    assert.equal(delivery.presence(7, presenceEvent(0, true, null)), null, 'a display reconnecting changes nothing');
    assert.equal(typeof delivery.presence(8, online), 'string');
    assert.equal(delivery.snapshot(room(0, true, [['a', true, false], ['b', true, false]]), 8), null);
    assert.equal(delivery.changed(8), false);
    assert.equal(delivery.changed(9), true);
  });

  test('without dedupe every projection is a snapshot; without presence a presence change is one too', () => {
    const plain = new Delivery({ presence: true, dedupe: false });
    plain.snapshot(room(0, true, [['a', true, false]]), 1);
    assert.equal(plain.changed(1), true);
    assert.equal(json(plain.snapshot(room(0, true, [['a', true, false]]), 1)).type, 'snapshot');
    const noPresence = new Delivery({ presence: false, dedupe: true });
    noPresence.snapshot(room(0, true, [['a', true, false]]), 1);
    assert.equal(noPresence.presence(1, presenceEvent(0, true, ['a', false, false])), null);
    assert.equal(noPresence.presence(2, presenceEvent(0, true, ['a', false, false])), REFRESH);
    assert.equal(json(noPresence.snapshot(room(0, true, [['a', false, false]]), 2)).type, 'snapshot');
  });
});

test('the dev engine announces presence and readiness as presence events, every event counting up', async () => {
  const engine = new DevEngine({ game: { metadata: { id: 'demo', runtime: 'host', host_modes: ['moderator'], default_host_mode: 'moderator', has_display: true, min_players: 1, max_players: 4, default_settings: {}, settings_schema: { type: 'object', properties: {}, additionalProperties: false }, supports_late_join: true, achievements: [] } } });
  const host = engine.createRoom({ game_id: 'demo' });
  const events = [];
  const subscriber = { push: event => events.push(event) };
  const attachment = engine.attach(host.code, host.token, subscriber, () => {});
  const seat = engine.join(host.code, 'A');
  const player = engine.attach(seat.code, seat.token, { push() {} }, () => {});
  engine.ready(seat.code, seat.token, true);
  engine.detach(seat.code, player, { push() {} });
  engine.setState(host.code, host.token, { expected_version: 0, public_state: { turn: 1 }, host_state: null, player_states: {} });
  assert.deepEqual(events.map(event => [event.type, event.seq]), [['presence', 1], ['changed', 2], ['presence', 3], ['presence', 4], ['presence', 5], ['changed', 6]]);
  assert.deepEqual(json(events[4].text), { type: 'presence', host_connected: true, players: [{ id: seat.player_id, connected: false, ready: true }] });
  const view = engine.view(host.code, attachment.identity, attachment.connection);
  assert.equal(view.seq, 6);
  assert.deepEqual(view.room, engine.snapshot(host.code, host.token));
  engine.attach(host.code, host.token, { push() {} }, () => {});
  assert.equal(engine.view(host.code, attachment.identity, attachment.connection), null, 'a replaced connection gets no projection');
});

/** A raw client that keeps the room the way the SDK does: the last snapshot with small frames merged in. */
function rawClient(base, code, token, features) {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/v1/rooms/${code}/ws`);
  // `read` is where the last settle or request stopped reading.
  const client = { ws, token, room: null, frames: [], read: 0, count: { snapshots: 0, small: 0, bytes: 0 }, acks: new Set(), actions: 0, closed: null };
  ws.addEventListener('message', event => {
    const frame = JSON.parse(event.data);
    client.frames.push(frame);
    if (['snapshot', 'presence', 'version'].includes(frame.type)) client.count.bytes += Buffer.byteLength(event.data);
    if (frame.type === 'snapshot') {
      client.count.snapshots += 1;
      client.room = frame.room;
    } else if (frame.type === 'version') {
      assert.ok(client.room, 'version before the first snapshot');
      client.count.small += 1;
      client.room = { ...client.room, version: frame.version };
    } else if (frame.type === 'presence') {
      assert.ok(client.room, 'presence before the first snapshot');
      client.count.small += 1;
      const updates = new Map(frame.players.map(player => [player.id, player]));
      client.room = {
        ...client.room,
        host_connected: frame.host_connected,
        players: client.room.players.map(player => (updates.has(player.id) ? { ...player, connected: updates.get(player.id).connected, ready: updates.get(player.id).ready } : player)),
      };
    } else if (frame.type === 'ack') client.acks.add(frame.request_id);
    else if (frame.type === 'action') client.actions += 1;
    else if (frame.type === 'closed') client.closed = frame.reason;
  });
  client.opened = new Promise((resolve, reject) => {
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify(features ? { type: 'auth', token, features } : { type: 'auth', token }));
      resolve();
    });
    ws.addEventListener('error', reject);
  });
  client.ready = async () => {
    await client.opened;
    await until(() => client.frames.some(frame => frame.type === 'rt.values'), 'rt.values');
    client.read = client.frames.findIndex(frame => frame.type === 'rt.values') + 1;
    return client;
  };
  const take = (end = client.frames.length) => {
    const frames = client.frames.slice(client.read, end);
    client.read = end;
    return frames;
  };
  /** Wait until no frame arrived for a moment and return what came since the last read. */
  client.settle = async () => {
    let seen = -1;
    while (seen !== client.frames.length) {
      seen = client.frames.length;
      await sleep(120);
    }
    return take();
  };
  /** Send a command and return what came since the last read, up to its ack. */
  client.request = async (value, id) => {
    ws.send(JSON.stringify({ ...value, request_id: id }));
    await until(() => client.acks.has(id), `ack ${id}`);
    return take(client.frames.findIndex(frame => frame.type === 'ack' && frame.request_id === id) + 1);
  };
  client.close = async () => {
    const done = new Promise(resolve => ws.addEventListener('close', resolve));
    ws.close();
    await done;
  };
  return client;
}

async function until(check, what, timeout = 5000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${what}`);
    await sleep(10);
  }
}

const types = frames => frames.map(frame => frame.type);

describe('me dev sends only what changed to clients that ask for it', () => {
  let home;
  let cleanup;
  let child;
  let base;
  let gameId;
  const sockets = [];
  const api = () => new ApiClient({ baseUrl: base, accountToken: HOST_ACCOUNT });
  const open = async (code, token, features) => {
    const client = rawClient(base, code, token, features);
    sockets.push(client);
    return client.ready();
  };
  const http = async (method, path, token, body) => {
    const headers = { authorization: `Bearer ${token}` };
    if (body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const current = async (client, code) => {
    const response = await fetch(`${base}/api/v1/rooms/${code}`, { headers: { authorization: `Bearer ${client.token}` } });
    assert.deepEqual(client.room, await response.json());
  };

  before(async () => {
    if (PARITY_URL) {
      base = PARITY_URL.replace(/\/+$/, '');
      gameId = PARITY_GAME;
      return;
    }
    ({ home, cleanup } = await tempHome());
    const files = gameFiles('presencetest');
    const manifest = JSON.parse(files['manifest.json']);
    files['manifest.json'] = `${JSON.stringify({ ...manifest, host_modes: [...manifest.host_modes, 'moderator'] }, null, 2)}\n`;
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(home, 'presencetest', name)), { recursive: true });
      await writeFile(join(home, 'presencetest', name), content);
    }
    // Port 0: the system picks a free port.
    child = spawn(process.execPath, [BIN, 'dev', 'presencetest', '--port', '0', '--no-open'], { cwd: home, env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    await until(() => /Overzicht: (http:\/\/127\.0\.0\.1:\d+)/.test(stdout), 'me dev to start', 15000);
    base = /Overzicht: (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout)[1];
    gameId = 'presencetest';
  });

  after(async () => {
    for (const client of sockets) client.ws.close();
    if (child && child.exitCode === null) {
      const exited = new Promise(resolve => child.on('close', resolve));
      child.kill('SIGTERM');
      await exited;
    }
    await cleanup?.();
  });

  test('presence and readiness are small frames; old clients still get full snapshots', async () => {
    const room = await api().createRoom({ game_id: gameId, config: { host_mode: 'moderator' } });
    const a = await new ApiClient({ baseUrl: base }).joinRoom(room.code, 'A');
    const b = await new ApiClient({ baseUrl: base }).joinRoom(room.code, 'B');
    const host = await open(room.code, room.token, FEATURES);
    const old = await open(room.code, b.token);
    await host.settle();
    await old.settle();
    const pa = await open(room.code, a.token, FEATURES);
    assert.deepEqual(await host.settle(), [{ type: 'presence', host_connected: true, players: [{ id: a.player_id, connected: true, ready: false }] }]);
    assert.deepEqual(types(await old.settle()), ['snapshot']);
    assert.deepEqual(await pa.settle(), [], 'its own connection is already in its first snapshot');
    assert.deepEqual(types(await pa.request({ type: 'ready', ready: true }, 'r')), ['presence', 'ack']);
    assert.deepEqual(types(await pa.request({ type: 'ready', ready: true }, 'again')), ['ack']);
    assert.deepEqual(types(await host.settle()), ['presence']);
    assert.deepEqual(types(await old.settle()), ['snapshot', 'snapshot'], 'old clients hear every change, also one that changed nothing');
    await pa.close();
    assert.deepEqual(types(await host.settle()), ['presence']);
    // A player action in a browser-host game changes nobody's projection.
    const pb = await open(room.code, b.token, FEATURES);
    await pb.settle();
    assert.deepEqual(types(await pb.request({ type: 'action', name: 'vote', data: {} }, 'v')), ['ack']);
    await host.settle();
    assert.equal(host.actions, 1);
    await current(host, room.code);
    await current(pb, room.code);
  });

  test('a feature client is still closed with the right reason', async () => {
    const room = await api().createRoom({ game_id: gameId, config: { host_mode: 'moderator' } });
    const a = await new ApiClient({ baseUrl: base }).joinRoom(room.code, 'A');
    const first = await open(room.code, a.token, FEATURES);
    await open(room.code, a.token, FEATURES);
    await until(() => first.closed, 'a closed frame');
    assert.equal(first.closed, 'session_replaced');
    const host = await open(room.code, room.token, FEATURES);
    await fetch(`${base}/api/v1/rooms/${room.code}`, { method: 'DELETE', headers: { authorization: `Bearer ${room.token}` } });
    await until(() => host.closed, 'a closed frame');
    assert.equal(host.closed, 'room_deleted');
  });

  test('the SDK keeps room.players current from presence frames and fires snapshot', async () => {
    const room = await api().createRoom({ game_id: gameId, config: { host_mode: 'moderator' } });
    const a = await new ApiClient({ baseUrl: base }).joinRoom(room.code, 'A');
    const host = new MiniEngine({ ...room, baseUrl: base, reconnectDelay: 100 }).connect();
    host.on('error', () => {});
    await host.waitForSnapshot();
    const snapshots = [];
    host.on('snapshot', current => snapshots.push(current));
    const player = new MiniEngine({ ...a, baseUrl: base, reconnectDelay: 100 }).connect();
    player.on('error', () => {});
    await host.waitForSnapshot(current => current.players.some(p => p.id === a.player_id && p.connected));
    await player.waitForSnapshot();
    await player.ready(true);
    await host.waitForSnapshot(current => current.players.find(p => p.id === a.player_id).ready);
    assert.ok(snapshots.length >= 2);
    assert.ok(snapshots.every(current => current.version === 0), 'presence never changes the version');
    player.close();
    await host.waitForSnapshot(current => !current.players.find(p => p.id === a.player_id).connected);
    const response = await fetch(`${base}/api/v1/rooms/${room.code}`, { headers: { authorization: `Bearer ${room.token}` } });
    assert.deepEqual(host.room, await response.json());
    host.close();
  });

  /** Snapshots, small frames and bytes per role while a room waits, gets ready and plays, as in the engine's test. */
  async function scenario(features) {
    const credentials = await api().createRoom({ game_id: gameId, max_players: 8, config: { host_mode: 'moderator', display_enabled: true } });
    const guest = new ApiClient({ baseUrl: base });
    const seats = [await guest.joinRoom(credentials.code, 'A'), await guest.joinRoom(credentials.code, 'B'), await guest.joinRoom(credentials.code, 'C')];
    const ids = seats.map(seat => seat.player_id);
    const code = credentials.code;
    const host = await open(code, credentials.token, features);
    const display = await open(code, credentials.display_token, features);
    let pa = await open(code, seats[0].token, features);
    const pb = await open(code, seats[1].token, features);
    const pc = await open(code, seats[2].token, features);
    const all = () => [host, display, pa, pb, pc];
    const settle = async (clients = all()) => {
      for (const client of clients) await client.settle();
    };
    await settle();
    for (const client of all()) client.count = { snapshots: 0, small: 0, bytes: 0 };
    const before = { snapshots: 0, small: 0, bytes: 0 };
    for (let i = 0; i < 3; i += 1) {
      await pa.close();
      await settle([host, display, pb, pc]);
      for (const key of Object.keys(before)) before[key] += pa.count[key];
      pa = await open(code, seats[0].token, features);
      await settle();
    }
    for (const [i, player] of [pa, pb, pc].entries()) await player.request({ type: 'ready', ready: true }, `ready${i}`);
    await pb.request({ type: 'ready', ready: true }, 'again');
    await settle();
    await host.request({ type: 'lifecycle', status: 'running' }, 'start');
    await settle();
    const board = { turn: 1, pile: Array.from({ length: 40 }, (_, i) => `card-${i}`) };
    const hands = a => ({ [ids[0]]: { hand: a }, [ids[1]]: { hand: 'b1' }, [ids[2]]: { hand: 'c1' } });
    let version = host.room.version;
    await host.request({ type: 'set_state', expected_version: version++, public_state: board, player_states: hands('a1') }, 'deal');
    await settle();
    for (const [i, hand] of ['a2', 'a3', 'a4'].entries()) {
      await host.request({ type: 'set_state', expected_version: version++, public_state: board, player_states: hands(hand) }, `draw${i}`);
      await settle();
    }
    await pb.request({ type: 'action', name: 'play', data: {} }, 'play');
    await settle();
    await host.request({ type: 'set_state', expected_version: version, public_state: { ...board, turn: 2 }, player_states: hands('a4') }, 'turn');
    await settle();
    for (const client of all()) await current(client, code);
    assert.equal(host.actions, 1);
    for (const key of Object.keys(before)) pa.count[key] += before[key];
    return { display: display.count, host: host.count, 'player A (locks 3x)': pa.count, 'player B': pb.count, 'player C': pc.count };
  }

  test('features must be a list of names: null or a string is refused like a bad token', async () => {
    const room = await api().createRoom({ game_id: gameId, config: { host_mode: 'moderator' } });
    for (const features of [null, 'presence', [1]]) {
      const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/v1/rooms/${room.code}/ws`);
      const frames = [];
      ws.addEventListener('message', event => frames.push(JSON.parse(event.data)));
      const closed = new Promise(resolve => ws.addEventListener('close', resolve));
      ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token: room.token, features })));
      await closed;
      assert.deepEqual(frames.map(frame => frame.error?.code ?? frame.type), ['unauthorized'], JSON.stringify(features));
    }
  });

  test('kicking or leaving costs everyone else one snapshot', async () => {
    const room = await api().createRoom({ game_id: gameId, config: { host_mode: 'moderator', display_enabled: true } });
    const guest = new ApiClient({ baseUrl: base });
    const [a, b, c] = [await guest.joinRoom(room.code, 'A'), await guest.joinRoom(room.code, 'B'), await guest.joinRoom(room.code, 'C')];
    await http('PUT', `/api/v1/rooms/${room.code}/state`, room.token, { expected_version: 0, public_state: { turn: 1 }, player_states: { [a.player_id]: 1, [b.player_id]: 2, [c.player_id]: 3 } });
    const host = await open(room.code, room.token, FEATURES);
    const display = await open(room.code, room.display_token, FEATURES);
    const pa = await open(room.code, a.token, FEATURES);
    const pb = await open(room.code, b.token, FEATURES);
    const pc = await open(room.code, c.token, FEATURES);
    for (const client of [host, display, pa, pb, pc]) await client.settle();
    assert.equal((await http('DELETE', `/api/v1/rooms/${room.code}/players/${b.player_id}`, room.token)).status, 204);
    await until(() => pb.closed, 'B to be closed');
    assert.equal(pb.closed, 'session_revoked');
    for (const client of [host, display, pa, pc]) {
      assert.deepEqual(types(await client.settle()), ['snapshot']);
      await current(client, room.code);
    }
    assert.equal(host.room.player_states[b.player_id], undefined, 'the host no longer sees the private state of who was removed');
    assert.equal((await http('POST', `/api/v1/rooms/${room.code}/leave`, c.token)).status, 204);
    await until(() => pc.closed, 'C to be closed');
    for (const client of [host, display, pa]) {
      assert.deepEqual(types(await client.settle()), ['snapshot']);
      await current(client, room.code);
    }
    assert.equal(pa.room.players.length, 1);
  });

  test('ready over HTTP is a presence frame for feature clients and a snapshot for old ones', async () => {
    const room = await api().createRoom({ game_id: gameId, config: { host_mode: 'moderator' } });
    const guest = new ApiClient({ baseUrl: base });
    const a = await guest.joinRoom(room.code, 'A');
    const b = await guest.joinRoom(room.code, 'B');
    const host = await open(room.code, room.token, FEATURES);
    const pa = await open(room.code, a.token, FEATURES);
    const old = await open(room.code, b.token);
    for (const client of [host, pa, old]) await client.settle();
    const answer = await http('POST', `/api/v1/rooms/${room.code}/ready`, a.token, { ready: true });
    assert.equal(answer.status, 200);
    assert.equal(answer.body.players.find(player => player.id === a.player_id).ready, true, 'the HTTP answer is the snapshot it always was');
    const expected = { type: 'presence', host_connected: true, players: [{ id: a.player_id, connected: true, ready: true }] };
    assert.deepEqual(await host.settle(), [expected]);
    assert.deepEqual(await pa.settle(), [expected]);
    assert.deepEqual(types(await old.settle()), ['snapshot']);
    for (const client of [host, pa, old]) await current(client, room.code);
  });

  test('every host mode keeps feature clients current', async () => {
    for (const mode of ['playing', 'tv', 'moderator']) {
      const room = await api().createRoom({ game_id: gameId, config: { host_mode: mode, display_enabled: true } });
      const guest = new ApiClient({ baseUrl: base });
      const a = await guest.joinRoom(room.code, 'A');
      const b = await guest.joinRoom(room.code, 'B');
      let host = await open(room.code, room.token, FEATURES);
      const display = await open(room.code, room.display_token, FEATURES);
      const pa = await open(room.code, a.token, FEATURES);
      const old = await open(room.code, b.token);
      for (const client of [host, display, pa, old]) await client.settle();
      await host.close();
      // With a seat, the host's seat goes offline in the same frame.
      const gone = { type: 'presence', host_connected: false, players: room.player_id ? [{ id: room.player_id, connected: false, ready: true }] : [] };
      assert.deepEqual(await pa.settle(), [gone], mode);
      assert.deepEqual(await display.settle(), [gone], mode);
      assert.deepEqual(types(await old.settle()), ['snapshot'], mode);
      host = await open(room.code, room.token, FEATURES);
      await pa.request({ type: 'ready', ready: true }, 'ready');
      await http('POST', `/api/v1/rooms/${room.code}/ready`, b.token, { ready: true });
      for (const client of [host, display, pa, old]) await client.settle();
      await host.request({ type: 'lifecycle', status: 'running' }, 'start');
      // Only A's private state changes: B and the display see the version only.
      for (const [version, hand] of [[1, 'a1'], [2, 'a2']]) {
        await host.request({ type: 'set_state', expected_version: version, public_state: { turn: 1 }, player_states: { [a.player_id]: { hand } } }, hand);
        for (const client of [host, display, pa, old]) await client.settle();
      }
      assert.equal(display.room.version, 3, mode);
      for (const client of [host, display, pa, old]) await current(client, room.code);
      assert.equal(old.count.small, 0, mode);
    }
  });

  test('random traffic leaves every client holding its projection', async () => {
    for (const seed of [3, 11]) {
      let state = seed;
      const below = n => {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0;
        return (state >>> 8) % n;
      };
      const room = await api().createRoom({ game_id: gameId, max_players: 12, config: { host_mode: seed === 3 ? 'moderator' : 'playing', display_enabled: true } });
      const guest = new ApiClient({ baseUrl: base });
      const sdk = credentials => {
        const client = new MiniEngine({ code: room.code, token: credentials.token, baseUrl: base, reconnectDelay: 50 });
        client.on('error', () => {});
        return client.connect();
      };
      // Feature clients through the SDK, old clients as raw sockets without features.
      const make = async (credentials, features) => (features ? sdk(credentials) : rawClient(base, room.code, credentials.token).ready());
      const peers = [
        { role: 'host', credentials: room, features: true, client: sdk(room) },
        { role: 'display', credentials: { token: room.display_token }, features: true, client: sdk({ token: room.display_token }) },
      ];
      let names = 0;
      for (let i = 0; i < 6; i += 1) {
        const credentials = await guest.joinRoom(room.code, `P${names++}`);
        peers.push({ role: 'player', credentials, features: i < 4, client: await make(credentials, i < 4) });
      }
      const seenOps = new Set();
      const stop = peer => (peer.features ? peer.client.close() : peer.client.ws.close());
      for (let step = 0; step < 40; step += 1) {
        const seatIndex = 2 + below(peers.length - 2);
        const seat = peers[seatIndex];
        const anyone = peers[1 + below(peers.length - 1)];
        const op = below(8);
        seenOps.add(op);
        const now = (await http('GET', `/api/v1/rooms/${room.code}`, room.token)).body;
        if (op === 0) await http('POST', `/api/v1/rooms/${room.code}/ready`, seat.credentials.token, { ready: below(2) === 0 });
        else if (op === 1 && seat.features && seat.client.connected) await seat.client.ready(below(2) === 0).catch(() => {});
        else if (op === 2) {
          stop(anyone);
          await sleep(below(30));
          anyone.client = await make(anyone.credentials, anyone.features);
        } else if (op === 3) {
          // A phone comes back while its old socket still looks alive.
          const before = anyone.client;
          anyone.client = await make(anyone.credentials, anyone.features);
          setTimeout(() => (anyone.features ? before.close() : before.ws.close()), 20);
        } else if (op === 4 || op === 5) {
          const states = { ...now.player_states };
          if (op === 4) for (const player of now.players) states[player.id] = below(3);
          else states[seat.credentials.player_id] = below(1000);
          await http('PUT', `/api/v1/rooms/${room.code}/state`, room.token, { expected_version: now.version, public_state: op === 4 ? { turn: below(3) } : now.public_state, host_state: now.host_state, player_states: states });
        } else if (op === 6) {
          await http('DELETE', `/api/v1/rooms/${room.code}/players/${seat.credentials.player_id}`, room.token);
          stop(seat);
          peers.splice(seatIndex, 1);
          const credentials = await guest.joinRoom(room.code, `P${names++}`);
          peers.push({ role: 'player', credentials, features: seat.features, client: await make(credentials, seat.features) });
        } else if (seat.features && seat.client.connected) await seat.client.action('vote', {}).catch(() => {});
      }
      await until(() => peers.every(peer => (peer.features ? peer.client.connected : peer.client.room)), 'every client connected', 5000);
      await sleep(400);
      for (const peer of peers) {
        if (peer.features) {
          const response = await http('GET', `/api/v1/rooms/${room.code}`, peer.credentials.token);
          assert.deepEqual(peer.client.room, response.body, `seed ${seed}: ${peer.role} ${peer.credentials.player_id ?? ''}`);
        } else {
          await peer.client.settle();
          await current(peer.client, room.code);
          assert.equal(peer.client.count.small, 0, 'old clients never get small frames');
        }
      }
      assert.equal(seenOps.size, 8, `every kind of event happened: ${[...seenOps]}`);
      for (const peer of peers) stop(peer);
    }
  });

  test('a lobby that waits and plays costs feature clients far fewer snapshots, the same numbers as the engine', async () => {
    const without = await scenario(null);
    const withFeatures = await scenario(FEATURES);
    const frames = counts => Object.fromEntries(Object.entries(counts).map(([role, count]) => [role, [count.snapshots, count.small]]));
    // The numbers the engine's own test (tests/presence.rs) measures for the same scenario.
    assert.deepEqual(frames(without), { display: [16, 0], host: [22, 0], 'player A (locks 3x)': [17, 0], 'player B': [19, 0], 'player C': [17, 0] });
    assert.deepEqual(frames(withFeatures), { display: [3, 12], host: [6, 9], 'player A (locks 3x)': [9, 3], 'player B': [3, 12], 'player C': [3, 12] });
    for (const role of Object.keys(without)) assert.ok(withFeatures[role].bytes < without[role].bytes, role);
  });
});
