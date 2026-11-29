import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { performance } from 'node:perf_hooks';
import { gameFiles } from '../vendor/sdk/bin/templates.mjs';
import { ApiClient } from '../vendor/sdk/dist/mini-engine.js';
import { DevEngine } from '../src/dev/engine.mjs';
import { createPeer, Realtime } from '../src/dev/realtime.mjs';
import { BIN, tempHome } from './helpers/run.mjs';

// Like the presence tests: set ME_DEV_PARITY_URL (and _GAME, a browser-host game with moderator and a display, and
// _HOST_TOKEN) to run the socket tests against a real Mini Engine instead of `me dev`.
const PARITY_URL = process.env.ME_DEV_PARITY_URL;
const PARITY_GAME = process.env.ME_DEV_PARITY_GAME;
const HOST_ACCOUNT = process.env.ME_DEV_PARITY_HOST_TOKEN;
const FEATURES = ['presence', 'dedupe'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function until(check, what, timeout = 5000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${what}`);
    await sleep(10);
  }
}

describe('a resting peer, as in the engine', () => {
  const peer = (role, playerId, inbox) => createPeer({ role, player_id: playerId }, `${role}-${playerId}`, text => inbox.push(JSON.parse(text)));

  test('gets only what is addressed to it and achievements; the host never rests', () => {
    const realtime = new Realtime();
    const got = { a: [], b: [], display: [], host: [] };
    const a = peer('player', 'a', got.a);
    const b = peer('player', 'b', got.b);
    const display = peer('display', null, got.display);
    const host = peer('host', 'h', got.host);
    for (const each of [a, b, display, host]) realtime.subscribe(each);
    assert.equal(realtime.rest(b, true), false, 'awake is the default');
    assert.equal(realtime.rest(b, false), true);
    assert.equal(realtime.rest(b, false), false);
    assert.equal(realtime.rest(display, false), true);
    assert.equal(realtime.rest(host, false), false, 'the referee keeps every frame');
    for (const to of ['all', 'players', ['b'], ['c'], 'display', 'host']) realtime.handle(a, { type: 'rt.emit', channel: String(to), to }, 1);
    realtime.handle(a, { type: 'rt.set', key: 'kart', value: 1 }, 2);
    realtime.achievement('b', { id: 'first', title: 'Eerste', description: 'Voor het eerst.' });
    const names = frames => frames.map(frame => frame.channel ?? frame.type);
    assert.deepEqual(names(got.b), ['b', 'achievement']);
    assert.deepEqual(names(got.display), ['display', 'achievement']);
    assert.deepEqual(names(got.host), ['all', 'players', 'host', 'rt.value', 'achievement']);
    assert.equal(realtime.rest(b, true), true);
    realtime.handle(a, { type: 'rt.set', key: 'kart', value: 3 }, 3);
    assert.deepEqual(got.b.at(-1), { type: 'rt.value', key: 'kart', value: 3, from: { role: 'player', player_id: 'a' }, ts: 3 });
  });

  test('a rest right after waking begins 250 ms later; its own echo reaches a resting peer', () => {
    const realtime = new Realtime();
    const got = [];
    const a = peer('player', 'a', []);
    const b = peer('player', 'b', got);
    for (const each of [a, b]) realtime.subscribe(each);
    assert.equal(realtime.rest(b, false, 0), true);
    realtime.handle(b, { type: 'rt.emit', channel: 'mine', echo: true }, 1);
    realtime.handle(a, { type: 'rt.emit', channel: 'theirs' }, 1);
    assert.deepEqual(got.map(frame => frame.channel), ['mine']);
    assert.equal(realtime.rest(b, true, 1000), true);
    assert.equal(realtime.rest(b, false, 1100), false, 'not yet');
    assert.equal(b.restAt, 1250);
    assert.equal(realtime.rest(b, true, 1150), false, 'it never rested: no rt.values');
    assert.equal(b.restAt, null);
    assert.equal(realtime.rest(b, false, 1300), true);
    // A rest that is due begins with the next frame.
    realtime.rest(b, true, 2000);
    realtime.rest(b, false, 2100);
    b.restAt = performance.now() - 1;
    got.length = 0;
    realtime.handle(a, { type: 'rt.emit', channel: 'due' }, 3);
    assert.deepEqual(got, []);
    assert.equal(b.resting, true);
  });

  test('a rest that begins 250 ms after waking tells the overview, also without a frame', async () => {
    const rested = [];
    const realtime = new Realtime({ onRest: peer => rested.push(peer.playerId) });
    const b = peer('player', 'b', []);
    realtime.subscribe(b);
    realtime.rest(b, false);
    realtime.rest(b, true);
    assert.equal(realtime.rest(b, false), false, 'too soon: later');
    assert.deepEqual(rested, []);
    await sleep(300);
    assert.equal(b.resting, true);
    assert.deepEqual(rested, ['b']);
    // A wake-up before then cancels it, and leaving clears the timer.
    realtime.rest(b, true);
    realtime.rest(b, false);
    realtime.rest(b, true);
    realtime.rest(b, false);
    realtime.unsubscribe(b);
    await sleep(300);
    assert.deepEqual(rested, ['b']);
  });

  test('the dev engine wakes a connection with the current values and shows who rests', () => {
    const engine = new DevEngine({ game: { metadata: { id: 'demo', runtime: 'host', host_modes: ['moderator'], default_host_mode: 'moderator', has_display: true, min_players: 1, max_players: 4, default_settings: {}, settings_schema: { type: 'object', properties: {}, additionalProperties: false }, supports_late_join: true, achievements: [] } } });
    const room = engine.createRoom({ game_id: 'demo' });
    const seat = engine.join(room.code, 'A');
    const other = engine.join(room.code, 'B');
    const a = engine.attach(room.code, seat.token, { push() {} }, () => {});
    const b = engine.attach(room.code, other.token, { push() {} }, () => {});
    b.realtime.handle(b.peer, { type: 'rt.set', key: 'kart', value: 7 }, 1);
    assert.equal(engine.attention(room.code, a, false), null);
    assert.deepEqual(engine.presence(room.code).resting, { host: false, display: false, [seat.player_id]: true, [other.player_id]: false });
    const values = JSON.parse(engine.attention(room.code, a, true));
    assert.equal(values.type, 'rt.values');
    assert.equal(values.values[0].value, 7);
    assert.equal(engine.attention(room.code, a, true), null);
    assert.equal(engine.presence(room.code).resting[seat.player_id], false);
  });
});

/** A raw websocket client that keeps every frame. */
function rawClient(base, code, token) {
  const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/api/v1/rooms/${code}/ws`);
  const client = { ws, frames: [], read: 0, acks: new Set() };
  ws.addEventListener('message', event => {
    const frame = JSON.parse(event.data);
    client.frames.push(frame);
    if (frame.type === 'ack' || frame.type === 'error') client.acks.add(frame.request_id);
  });
  client.ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token, features: FEATURES })));
    ws.addEventListener('error', reject);
    ws.addEventListener('message', () => client.frames.some(frame => frame.type === 'rt.values') && resolve(client));
  });
  const take = (end = client.frames.length) => {
    const frames = client.frames.slice(client.read, end);
    client.read = end;
    return frames;
  };
  client.settle = async () => {
    let seen = -1;
    while (seen !== client.frames.length) {
      seen = client.frames.length;
      await sleep(120);
    }
    return take();
  };
  client.send = value => ws.send(JSON.stringify(value));
  client.request = async (value, id) => {
    client.send({ ...value, request_id: id });
    await until(() => client.acks.has(id), `answer ${id}`);
    return take(client.frames.findIndex(frame => (frame.type === 'ack' || frame.type === 'error') && frame.request_id === id) + 1);
  };
  return client;
}
const kinds = frames => frames.map(frame => (frame.channel ? `${frame.type}:${frame.channel}` : frame.type));

describe('me dev lets a screen rest like the engine', () => {
  let home;
  let cleanup;
  let child;
  let base;
  let gameId;
  const sockets = [];
  const open = async (code, token) => {
    const client = rawClient(base, code, token);
    sockets.push(client);
    await client.ready;
    return client;
  };
  const quiet = async clients => {
    for (const client of clients) await client.settle();
  };
  const room = async () => {
    const created = await new ApiClient({ baseUrl: base, accountToken: HOST_ACCOUNT }).createRoom({ game_id: gameId, config: { host_mode: 'moderator' } });
    const join = name => new ApiClient({ baseUrl: base }).joinRoom(created.code, name);
    return { ...created, join };
  };

  before(async () => {
    if (PARITY_URL) {
      base = PARITY_URL.replace(/\/+$/, '');
      gameId = PARITY_GAME;
      return;
    }
    ({ home, cleanup } = await tempHome());
    const files = gameFiles('rusttest');
    const manifest = JSON.parse(files['manifest.json']);
    files['manifest.json'] = `${JSON.stringify({ ...manifest, max_players: 8, host_modes: [...manifest.host_modes, 'moderator'] }, null, 2)}\n`;
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(home, 'rusttest', name)), { recursive: true });
      await writeFile(join(home, 'rusttest', name), content);
    }
    // Port 0: the system picks a free port.
    child = spawn(process.execPath, [BIN, 'dev', 'rusttest', '--port', '0', '--no-open'], { cwd: home, env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    child.stdout.on('data', chunk => (stdout += chunk));
    await until(() => /Overzicht: (http:\/\/127\.0\.0\.1:\d+)/.test(stdout), 'me dev to start', 15000);
    base = /Overzicht: (http:\/\/127\.0\.0\.1:\d+)/.exec(stdout)[1];
    gameId = 'rusttest';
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

  test('a resting player keeps the room, loses the realtime of others and wakes with the values', async () => {
    const r = await room();
    const a = await r.join('A');
    const b = await r.join('B');
    const host = await open(r.code, r.token);
    const pa = await open(r.code, a.token);
    const pb = await open(r.code, b.token);
    await quiet([host, pa, pb]);
    assert.deepEqual(kinds(await pa.request({ type: 'attention', awake: false }, 'rest')), ['ack']);
    for (let x = 1; x <= 4; x++) pb.send({ type: 'rt.set', key: 'kart', value: x });
    for (const [channel, to] of [['all', 'all'], ['players', 'players'], ['for-a', [a.player_id]]]) pb.send({ type: 'rt.emit', channel, to });
    const version = host.frames.findLast(frame => frame.type === 'snapshot').room.version;
    await host.request({ type: 'set_state', expected_version: version, public_state: { turn: 'A' } }, 'turn');
    pb.ws.close();
    assert.deepEqual(kinds(await pa.settle()), ['rt.event:for-a', 'snapshot', 'presence']);
    assert.deepEqual(kinds(await pa.request({ type: 'attention', awake: true }, 'wake')), ['rt.values', 'ack']);
    assert.equal(pa.frames.findLast(frame => frame.type === 'rt.values').values.find(value => value.key === 'kart').value, 4);
    assert.deepEqual(kinds(await pa.request({ type: 'attention', awake: true }, 'again')), ['ack']);
    // The host is the referee: it never rests.
    await host.settle();
    assert.deepEqual(kinds(await host.request({ type: 'attention', awake: false }, 'host')), ['ack']);
    pa.send({ type: 'rt.emit', channel: 'hi' });
    assert.ok(kinds(await host.settle()).includes('rt.event:hi'));
    for (const [id, wrong] of [['missing', { type: 'attention' }], ['text', { type: 'attention', awake: 'no' }]]) {
      const [error] = await pa.request(wrong, id);
      assert.equal(error.error.code, 'invalid_request', id);
    }
  });

  test('flipping as fast as a client can gets at most four rt.values a second', async () => {
    const r = await room();
    const a = await r.join('A');
    const pa = await open(r.code, a.token);
    await pa.settle();
    await pa.request({ type: 'attention', awake: false }, 'rest');
    const start = Date.now();
    for (let i = 0; i < 20; i++) {
      await pa.request({ type: 'attention', awake: true }, `w${i}`);
      await pa.request({ type: 'attention', awake: false }, `r${i}`);
    }
    const most = 1 + Math.floor((Date.now() - start) / 250);
    // Minus the one every connection gets after its first snapshot.
    const values = pa.frames.filter(frame => frame.type === 'rt.values').length - 1;
    assert.ok(values >= 1 && values <= most, `${values} rt.values, at most ${most}`);
  });

  test('one turn of a board game: the same numbers as the engine', async () => {
    const turn = async rest => {
      const r = await room();
      const seats = [];
      for (const name of ['A', 'B', 'C', 'D']) seats.push(await r.join(name));
      const host = await open(r.code, r.token);
      const players = [];
      for (const seat of seats) players.push(await open(r.code, seat.token));
      if (rest) for (const i of [0, 2, 3]) await players[i].request({ type: 'attention', awake: false }, 'rest');
      await quiet([host, ...players]);
      let version = host.frames.findLast(frame => frame.type === 'snapshot').room.version;
      for (let step = 0; step < 3; step++) {
        for (let x = 0; x < 30; x++) players[1].send({ type: 'rt.set', key: 'drag', value: { x, y: step } });
        players[1].send({ type: 'rt.emit', channel: 'dice', data: { spin: step } });
        players[2].send({ type: 'rt.emit', channel: 'emoji', data: '🎲' });
        await host.request({ type: 'set_state', expected_version: version, public_state: { turn: 'B', step } }, `move${step}`);
        version += 1;
      }
      players[1].send({ type: 'rt.set', key: 'drag', value: null });
      await host.request({ type: 'set_state', expected_version: version, public_state: { turn: 'A' } }, 'next');
      await quiet(players);
      if (rest) assert.deepEqual(kinds(await players[0].request({ type: 'attention', awake: true }, 'wake')), ['rt.values', 'ack']);
      await quiet(players);
      return players.map(player => player.frames.filter(frame => /^rt\.(event|value|values|reset)$/.test(frame.type) && frame !== player.frames.find(f => f.type === 'rt.values')).length);
    };
    const awake = await turn(false);
    const resting = await turn(true);
    assert.deepEqual(awake, [97, 3, 94, 97]);
    assert.deepEqual(resting, [1, 3, 0, 0]);
  });

  test('the overview shows which seat rests', { skip: Boolean(PARITY_URL) }, async () => {
    const shown = async id => (await (await fetch(`${base}/__me/state`)).json()).seats.find(each => each.id === id);
    const seat = (await (await fetch(`${base}/__me/state`)).json()).seats.find(each => each.role === 'player' && each.hash);
    const credential = JSON.parse(decodeURIComponent(seat.hash));
    const phone = await open(credential.code, credential.token);
    assert.deepEqual([(await shown(seat.id)).connected, (await shown(seat.id)).resting], [true, false]);
    await phone.request({ type: 'attention', awake: false }, 'rest');
    assert.equal((await shown(seat.id)).resting, true);
    await phone.request({ type: 'attention', awake: true }, 'wake');
    assert.equal((await shown(seat.id)).resting, false);
    // Resting again right away begins 250 ms later; the overview hears it then, without a frame.
    const controller = new AbortController();
    const pushed = [];
    const stream = await fetch(`${base}/__me/events`, { signal: controller.signal });
    (async () => {
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        for await (const chunk of stream.body) {
          buffer += decoder.decode(chunk, { stream: true });
          for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
            const block = buffer.slice(0, end);
            buffer = buffer.slice(end + 2);
            const data = /^data: (.*)$/m.exec(block)?.[1];
            if (/^event: state$/m.test(block) && data) pushed.push(JSON.parse(data).seats.find(each => each.id === seat.id).resting);
          }
        }
      } catch {}
    })();
    await until(() => pushed.length > 0, 'the first state');
    await phone.request({ type: 'attention', awake: false }, 'again');
    const asked = pushed.length;
    assert.equal((await shown(seat.id)).resting, false, 'not yet');
    await until(() => pushed.slice(asked).includes(true), 'the ring after 250 ms', 2000);
    controller.abort();
    phone.ws.close();
    await sleep(200);
    assert.deepEqual([(await shown(seat.id)).connected, (await shown(seat.id)).resting], [false, false]);
  });
});
