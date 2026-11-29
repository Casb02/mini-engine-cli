import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { gameFiles } from '../vendor/sdk/bin/templates.mjs';
import { ApiClient, MiniEngine } from '../vendor/sdk/dist/mini-engine.js';
import { DevEngine, MAX_TIMER_DATA_BYTES, MAX_TIMER_MS, MAX_TIMERS, MIN_TIMER_MS } from '../src/dev/engine.mjs';
import { jsonDepth, MAX_JSON_DEPTH } from '../src/dev/json.mjs';
import { BIN, tempHome } from './helpers/run.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, what, timeout = 5000) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${what}`);
    await sleep(10);
  }
}

const metadata = {
  id: 'klok', title: 'Klok', description: 'Test', version: '1.0.0', min_players: 1, max_players: 8, has_display: true,
  default_settings: {}, settings_schema: { type: 'object', properties: {}, additionalProperties: false },
  runtime: 'host', host_modes: ['moderator', 'playing', 'tv'], default_host_mode: 'moderator', supports_late_join: false, achievements: [], set_kinds: [],
};
function room() {
  const engine = new DevEngine({ game: { metadata, data: {} } });
  const host = engine.createRoom({ game_id: 'klok' });
  const player = engine.join(host.code, 'Dani');
  return { engine, host, player };
}
const subscriber = () => ({ events: [], push(event) { this.events.push(event); } });
const fired = sub => sub.events.filter(event => event.type === 'action').map(event => JSON.parse(event.text));
const code = error => error.code;
/** `depth` arrays in one another around a 1: `nested(2)` is `[[1]]`. */
const nested = depth => Array.from({ length: depth }).reduce(inner => [inner], 1);
const nestedObjects = depth => Array.from({ length: depth }).reduce(inner => ({ k: inner }), true);
const tooDeep = what => error => code(error) === 'invalid_request' && error.message.includes('64 niveaus') && error.message.startsWith(what);

describe('the dev engine keeps room timers like the engine', () => {
  test('a timer is in every snapshot, never changes the version and fires for the host until it confirms', () => {
    const { engine, host, player } = room();
    const sub = subscriber();
    const attachment = engine.attach(host.code, host.token, sub, () => {});
    const before = Date.now();
    const view = engine.setTimer(host.code, host.token, 'answer', 20_000, { question: 3 });
    const deadline = view.timers.answer.deadline;
    assert.ok(deadline >= before + 20_000 && deadline < before + 21_000);
    assert.deepEqual(view.timers.answer, { deadline, data: { question: 3 }, fired: false });
    assert.equal(view.version, 0);
    assert.deepEqual(engine.snapshot(host.code, player.token).timers, view.timers);
    sub.events.length = 0;
    engine.fireTimers(deadline - 1);
    assert.deepEqual(sub.events, []);
    engine.fireTimers(deadline);
    assert.deepEqual(sub.events.map(event => event.type), ['changed', 'action'], 'the snapshot with fired:true comes first');
    assert.deepEqual(fired(sub), [{ type: 'timer.fired', id: 'answer', deadline, data: { question: 3 } }]);
    assert.equal(engine.snapshot(host.code, player.token).timers.answer.fired, true);
    engine.fireTimers(deadline + 1000);
    assert.equal(fired(sub).length, 1, 'a round fires it once');
    const again = subscriber();
    engine.attach(host.code, host.token, again, () => {});
    assert.deepEqual(fired(again).map(message => message.id), ['answer'], 'not confirmed: every connection gets it again');
    assert.throws(() => engine.ackTimer(host.code, player.token, 'answer', deadline), error => code(error) === 'forbidden');
    engine.ackTimer(host.code, host.token, 'answer', deadline - 1);
    const still = subscriber();
    engine.attach(host.code, host.token, still, () => {});
    assert.equal(fired(still).length, 1, 'an ack for another deadline confirms nothing');
    engine.ackTimer(host.code, host.token, 'answer', deadline);
    const later = subscriber();
    engine.attach(host.code, host.token, later, () => {});
    assert.deepEqual(fired(later), [], 'confirmed: never again');
    engine.detach(host.code, attachment, sub);
    engine.close('server_shutdown');
  });

  test('a host that was away gets timer.fired when it connects, until it confirms', () => {
    const { engine, host } = room();
    const { timers } = engine.setTimer(host.code, host.token, 'turn', 2000, 'Dani');
    const first = engine.setTimer(host.code, host.token, 'first', 1000).timers.first;
    engine.fireTimers(timers.turn.deadline);
    const back = subscriber();
    engine.attach(host.code, host.token, back, () => {});
    assert.deepEqual(fired(back).map(message => message.id), ['first', 'turn'], 'in the order they ran out');
    assert.equal(fired(back)[1].data, 'Dani');
    engine.ackTimer(host.code, host.token, 'first', first.deadline);
    const later = subscriber();
    engine.attach(host.code, host.token, later, () => {});
    assert.deepEqual(fired(later).map(message => message.id), ['turn'], 'only what it did not confirm');
    engine.close('server_shutdown');
  });

  test('only the host sets timers, within the same limits as the engine', () => {
    const { engine, host, player } = room();
    for (const token of [player.token, host.display_token]) {
      assert.throws(() => engine.setTimer(host.code, token, 't', 1000), error => code(error) === 'forbidden');
      assert.throws(() => engine.clearTimer(host.code, token, 't'), error => code(error) === 'forbidden');
    }
    for (const id of ['', 'a b', 'vraag/1', 'é', 'x'.repeat(65)]) {
      assert.throws(() => engine.setTimer(host.code, host.token, id, 1000), error => code(error) === 'invalid_request', id);
    }
    assert.equal(MIN_TIMER_MS, 1000);
    for (const ms of [0, 100, MIN_TIMER_MS - 1, MAX_TIMER_MS + 1, 1500.5]) {
      assert.throws(() => engine.setTimer(host.code, host.token, 't', ms), error => code(error) === 'invalid_request', String(ms));
    }
    assert.throws(() => engine.setTimer(host.code, host.token, 't', 1000, 'x'.repeat(255)), error => code(error) === 'invalid_request');
    engine.setTimer(host.code, host.token, '__proto__', MIN_TIMER_MS, 'x'.repeat(254));
    engine.setTimer(host.code, host.token, 't', MAX_TIMER_MS);
    for (let i = 2; i < MAX_TIMERS; i += 1) engine.setTimer(host.code, host.token, `t${i}`, 60_000);
    assert.throws(() => engine.setTimer(host.code, host.token, 'one-too-many', 1000), error => code(error) === 'timer_limit');
    engine.fireTimers(Date.now() + 60_000);
    assert.throws(() => engine.setTimer(host.code, host.token, 'one-too-many', 1000), error => code(error) === 'timer_limit', 'an unconfirmed timer never makes room');
    const snapshot = engine.snapshot(host.code, host.token).timers;
    for (const id of ['__proto__', 't2']) engine.ackTimer(host.code, host.token, id, snapshot[id].deadline);
    const view = engine.setTimer(host.code, host.token, 'one-too-many', 1000);
    assert.equal(Object.keys(view.timers).length, MAX_TIMERS);
    assert.equal(Object.hasOwn(view.timers, '__proto__'), false, 'the confirmed timer that ran out first made room');
    assert.equal(Object.hasOwn(view.timers, 't2'), true);
    const sub = subscriber();
    engine.attach(host.code, host.token, sub, () => {});
    sub.events.length = 0;
    engine.clearTimer(host.code, host.token, 'unknown');
    assert.deepEqual(sub.events, [], 'clearing nothing changes nothing');
    assert.equal(Object.hasOwn(engine.clearTimer(host.code, host.token, 't').timers, 't'), false);
    engine.close('server_shutdown');
  });

  test('JSON the engine stores is at most 64 levels deep, like the engine', () => {
    assert.equal(MAX_JSON_DEPTH, 64);
    assert.deepEqual([jsonDepth(1), jsonDepth([]), jsonDepth({ a: [1] }), jsonDepth([[], [[{ a: [] }]], 1])], [0, 1, 2, 5]);
    const { engine, host, player } = room();
    const deepest = nested(MAX_JSON_DEPTH);
    assert.equal(jsonDepth(deepest), MAX_JSON_DEPTH);
    assert.ok(JSON.stringify(deepest).length <= MAX_TIMER_DATA_BYTES, 'the deepest timer data allowed fits the byte limit');
    const id = player.player_id;
    for (const [data, what] of [[nested(MAX_JSON_DEPTH + 1), 'Timerdata'], [nested(126), 'Timerdata']]) {
      assert.throws(() => engine.setTimer(host.code, host.token, 't', 1000, data), tooDeep(what), String(jsonDepth(data)));
    }
    for (const [update, what] of [
      [{ public_state: nested(MAX_JSON_DEPTH + 1), host_state: null, player_states: {} }, 'public_state'],
      [{ public_state: {}, host_state: nestedObjects(MAX_JSON_DEPTH + 1), player_states: {} }, 'host_state'],
      [{ public_state: {}, host_state: null, player_states: { [id]: nested(MAX_JSON_DEPTH + 1) } }, 'De state van een speler'],
    ]) {
      assert.throws(() => engine.setState(host.code, host.token, { expected_version: 0, ...update }), tooDeep(what), what);
    }
    assert.equal(engine.snapshot(host.code, host.token).version, 0, 'nothing changed');
    assert.deepEqual(engine.setTimer(host.code, host.token, 't', 1000, deepest).timers.t.data, deepest);
    const view = engine.setState(host.code, host.token, {
      expected_version: 0, public_state: deepest, host_state: nestedObjects(MAX_JSON_DEPTH), player_states: { [id]: deepest },
    });
    assert.deepEqual([view.public_state, view.host_state, view.player_states[id]], [deepest, nestedObjects(MAX_JSON_DEPTH), deepest]);
    engine.close('server_shutdown');
  });

  test('settings are at most 64 levels deep when a room is made and when they change', () => {
    const schema = { type: 'object', properties: { rounds: { type: 'integer' } }, additionalProperties: false };
    const game = { ...metadata, default_settings: { rounds: 3 }, settings_schema: schema };
    const engine = new DevEngine({ game: { metadata: game, data: {} } });
    const config = { host_mode: 'moderator', display_enabled: true, allow_late_join: false };
    const make = settings => engine.createWithOptions(game, 4, settings, { config, accountId: null, set: null, name: null });
    // The settings object itself is the first level.
    assert.ok(make({ rounds: 3, deep: nested(MAX_JSON_DEPTH - 1) }).code, 'the deepest allowed');
    assert.throws(() => make({ rounds: 3, deep: nested(MAX_JSON_DEPTH) }), tooDeep('settings'));
    // Through the routes the flat settings schema refuses a nested value first, with the same code.
    assert.throws(() => engine.createRoom({ game_id: 'klok', settings: { rounds: nested(MAX_JSON_DEPTH) } }), error => code(error) === 'invalid_request');
    const host = engine.createRoom({ game_id: 'klok' });
    for (const settings of [{ rounds: nested(MAX_JSON_DEPTH) }, { deep: nested(MAX_JSON_DEPTH) }]) {
      assert.throws(() => engine.settings(host.code, host.token, { expected_version: 0, settings }), error => code(error) === 'invalid_request');
    }
    const view = engine.snapshot(host.code, host.token);
    assert.deepEqual([view.version, view.settings], [0, { rounds: 3 }], 'nothing changed');
    engine.close('server_shutdown');
  });

  test('a new lobby clears the timers; a room without timers has no timers field', () => {
    const { engine, host, player } = room();
    assert.equal('timers' in engine.snapshot(host.code, host.token), false);
    engine.setTimer(host.code, host.token, 'countdown', 5000);
    engine.ready(host.code, player.token, true);
    engine.lifecycle(host.code, host.token, 'running');
    engine.lifecycle(host.code, host.token, 'finished');
    assert.equal(engine.snapshot(host.code, host.token).timers.countdown.fired, false);
    assert.equal('timers' in engine.lifecycle(host.code, host.token, 'lobby'), false);
    engine.close('server_shutdown');
  });
});

describe('me dev runs timers on its own clock', () => {
  let home;
  let cleanup;
  let dev;
  const clients = [];

  before(async () => {
    ({ home, cleanup } = await tempHome());
    const files = gameFiles('kloktest');
    const manifest = JSON.parse(files['manifest.json']);
    files['manifest.json'] = JSON.stringify({ ...manifest, host_modes: [...manifest.host_modes, 'moderator'] });
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(home, 'kloktest', name)), { recursive: true });
      await writeFile(join(home, 'kloktest', name), content);
    }
    const child = spawn(process.execPath, [BIN, 'dev', 'kloktest', '--port', '0', '--no-open'], { cwd: home, env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    dev = { child, stdout: '', stderr: '' };
    child.stdout.on('data', chunk => (dev.stdout += chunk));
    child.stderr.on('data', chunk => (dev.stderr += chunk));
    dev.exited = new Promise(resolve => child.on('close', resolve));
    dev.url = (await until(() => /Overzicht: (http:\/\/127\.0\.0\.1:\d+)/.exec(dev.stdout), 'me dev to start'))[1];
  });

  after(async () => {
    for (const client of clients) client.close();
    dev?.child.kill('SIGTERM');
    await dev?.exited;
    await cleanup?.();
  });

  const open = credentials => {
    const client = new MiniEngine({ ...credentials, baseUrl: dev.url, reconnectDelay: 100 });
    client.fired = [];
    client.on('timer', timer => client.fired.push(timer));
    client.on('error', () => {});
    clients.push(client);
    return client.connect();
  };

  /** A raw socket that names the small frames, like the SDK does. */
  const raw = (code, token) => {
    const ws = new WebSocket(`${dev.url.replace(/^http/, 'ws')}/api/v1/rooms/${code}/ws`);
    ws.messages = [];
    ws.addEventListener('message', event => ws.messages.push(JSON.parse(event.data)));
    ws.addEventListener('open', () => ws.send(JSON.stringify({ type: 'auth', token, features: ['presence', 'dedupe'] })));
    ws.until = async (match, from = 0) => {
      await until(() => ws.messages.slice(from).some(match), 'a matching message');
      return ws.messages.slice(from, from + ws.messages.slice(from).findIndex(match) + 1);
    };
    return ws;
  };

  test('with presence and dedupe a timer still gives a full snapshot, and timer.fired and its ack come through', async () => {
    const api = new ApiClient({ baseUrl: dev.url });
    const credentials = await api.createRoom({ game_id: 'kloktest', config: { host_mode: 'moderator' } });
    const seat = await api.joinRoom(credentials.code, 'Sander');
    const host = raw(credentials.code, credentials.token);
    const player = raw(credentials.code, seat.token);
    const first = (await host.until(m => m.type === 'snapshot')).at(-1);
    await player.until(m => m.type === 'snapshot');
    let from = host.messages.length;
    host.send(JSON.stringify({ type: 'timer.set', id: 'round', ms: 1000, data: { round: 1 }, request_id: 't' }));
    let seen = await host.until(m => m.type === 'ack' && m.request_id === 't', from);
    const snapshot = seen.find(m => m.type === 'snapshot' && m.room.timers?.round);
    assert.ok(snapshot, `a full snapshot with the timer before the ack: ${JSON.stringify(seen)}`);
    assert.equal(snapshot.room.version, first.room.version, 'no new version, still a snapshot');
    assert.ok(seen.every(m => m.type !== 'version'));
    const deadline = snapshot.room.timers.round.deadline;
    await player.until(m => m.type === 'snapshot' && m.room.timers?.round?.deadline === deadline);
    seen = await host.until(m => m.type === 'timer.fired', from);
    assert.ok(seen.some(m => m.type === 'snapshot' && m.room.timers?.round?.fired === true), 'the snapshot with fired:true comes first');
    await player.until(m => m.type === 'snapshot' && m.room.timers?.round?.fired === true);
    host.close();
    const again = raw(credentials.code, credentials.token);
    seen = await again.until(m => m.type === 'timer.fired');
    assert.equal(seen[0].type, 'snapshot', 'after its first snapshot');
    from = again.messages.length;
    again.send(JSON.stringify({ type: 'timer.ack', id: 'round', deadline, request_id: 'a' }));
    assert.equal((await again.until(m => m.request_id === 'a', from)).at(-1).type, 'ack');
    again.close();
    const later = raw(credentials.code, credentials.token);
    await later.until(m => m.type === 'rt.values');
    later.send(JSON.stringify({ type: 'ping', request_id: 'p' }));
    await later.until(m => m.request_id === 'p');
    assert.ok(later.messages.every(m => m.type !== 'timer.fired'), 'confirmed');
    later.close();
    player.close();
  });

  test('the host sets a timer, every seat counts down on the server clock, and the host hears it fire', async () => {
    const api = new ApiClient({ baseUrl: dev.url });
    const credentials = await api.createRoom({ game_id: 'kloktest', config: { host_mode: 'moderator' } });
    const seat = await api.joinRoom(credentials.code, 'Dani');
    const host = open(credentials);
    const dani = open(seat);
    await Promise.all([host, dani].map(client => client.waitForSnapshot()));

    await host.timers.set('round', 1000, { round: 1 });
    const seen = await dani.waitForSnapshot(room => Boolean(room.timers?.round));
    const deadline = seen.timers.round.deadline;
    assert.equal(seen.version, 0, 'timers never change the version');
    await until(() => dani.clock.synced, 'the clock to sync from ping acks');
    assert.ok(dani.clock.rtt >= 0 && dani.clock.rtt < 1000);
    assert.ok(Math.abs(dani.clock.offset) <= dani.clock.rtt / 2 + 5, `same machine, so about zero: ${dani.clock.offset}`);
    const left = dani.timers.remaining('round');
    assert.ok(left > 0 && left <= 1000, String(left));

    await until(() => host.fired.length, 'timer.fired at the host');
    assert.deepEqual(host.fired, [{ id: 'round', deadline, data: { round: 1 } }]);
    assert.equal(host.room.timers.round.fired, true, 'the snapshot with fired:true arrived first');
    // The SDK confirmed it by itself, so a new connection of the host does not get it again.
    host.close();
    const again = open(credentials);
    await again.waitForSnapshot();
    await again.request('ready', { ready: true }).catch(() => {});
    await sleep(100);
    assert.deepEqual(again.fired, [], 'confirmed by the SDK');
    await dani.waitForSnapshot(room => room.timers?.round?.fired === true);
    assert.equal(dani.fired.length, 0, 'only the host hears timer.fired');
    assert.equal(dani.timers.remaining('round'), 0);
    await until(() => /Timer round liep af\./.test(dev.stdout), 'the terminal to log the timer');

    await assert.rejects(dani.timers.set('x', 1000), error => error.code === 'forbidden');
    const put = await fetch(`${dev.url}/api/v1/rooms/${credentials.code}/timers/vraag:1`, { method: 'PUT', headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ms: 30_000, data: { q: 1 } }) });
    assert.equal(put.status, 200);
    assert.deepEqual((await put.json()).timers['vraag:1'].data, { q: 1 });
    for (const [data, status] of [[nested(MAX_JSON_DEPTH + 1), 400], [nested(126), 400], [nested(MAX_JSON_DEPTH), 200]]) {
      const deep = await fetch(`${dev.url}/api/v1/rooms/${credentials.code}/timers/diep`, { method: 'PUT', headers: { authorization: `Bearer ${credentials.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ms: 30_000, data }) });
      const body = await deep.json();
      assert.equal(deep.status, status, `${jsonDepth(data)} levels: ${JSON.stringify(body).slice(0, 200)}`);
      if (status === 400) assert.equal(body.error.code, 'invalid_request');
    }
    const ws = raw(credentials.code, credentials.token);
    await ws.until(m => m.type === 'snapshot');
    const from = ws.messages.length;
    ws.send(JSON.stringify({ type: 'timer.set', id: 'diep', ms: 30_000, data: nested(126), request_id: 'deep' }));
    const refused = (await ws.until(m => m.request_id === 'deep', from)).at(-1);
    assert.deepEqual([refused.type, refused.error?.code], ['error', 'invalid_request'], 'over the socket too');
    ws.close();
    const removed = await fetch(`${dev.url}/api/v1/rooms/${credentials.code}/timers/vraag:1`, { method: 'DELETE', headers: { authorization: `Bearer ${credentials.token}` } });
    assert.equal(removed.status, 200);
    assert.equal('vraag:1' in (await removed.json()).timers, false);
  });
});
