import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { gameFiles } from '../vendor/sdk/bin/templates.mjs';
import { ApiClient, MiniEngine } from '../vendor/sdk/dist/mini-engine.js';
import { DevEngine } from '../src/dev/engine.mjs';
import { MAX_JSON_DEPTH } from '../src/dev/json.mjs';
import { MAX_SEALED, MAX_SEALED_BYTES, MAX_SUBMISSION_BYTES, MAX_SUBMITS } from '../src/dev/sealed.mjs';
import { parseCommand } from '../src/dev/socket.mjs';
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
  id: 'bluf', title: 'Bluf', description: 'Test', version: '1.0.0', min_players: 1, max_players: 20, has_display: true,
  default_settings: {}, settings_schema: { type: 'object', properties: {}, additionalProperties: false },
  runtime: 'host', host_modes: ['moderator', 'playing', 'tv'], default_host_mode: 'moderator', supports_late_join: false, achievements: [], set_kinds: [],
};
function room(config = {}) {
  const engine = new DevEngine({ game: { metadata, data: {} } });
  const host = engine.createRoom({ game_id: 'bluf', config });
  return { engine, host };
}
const subscriber = () => ({ events: [], push(event) { this.events.push(event); } });
const messages = sub => sub.events.filter(event => event.type === 'action').map(event => JSON.parse(event.text));
const code = expected => error => error.code === expected;
const nested = depth => Array.from({ length: depth }).reduce(inner => [inner], 1);

describe('the dev engine keeps sealed envelopes like the engine', () => {
  test('nobody sees a submission before everyone handed in, the host who plays along neither', () => {
    const { engine, host } = room({ host_mode: 'playing' });
    const dani = engine.join(host.code, 'Dani');
    const display = host.display_token;
    const sub = subscriber();
    engine.attach(host.code, host.token, sub, () => {});
    const started = engine.startSealed(host.code, host.token, 'bluf', { data: { vraag: 3 } });
    assert.deepEqual(started.sealed.bluf.players, [host.player_id, dani.player_id], 'every seat, the host\'s own included');
    assert.equal(started.sealed.bluf.status, 'sealed');
    assert.equal(started.version, 0, 'envelopes never change the version');
    engine.submitSealed(host.code, dani.token, 'bluf', 'Een giraf');
    assert.equal(engine.snapshot(host.code, dani.token).sealed.bluf.mine, 'Een giraf');
    for (const token of [host.token, display]) {
      const seen = engine.snapshot(host.code, token);
      assert.deepEqual(seen.sealed.bluf.submitted, [dani.player_id]);
      assert.ok(!JSON.stringify(seen).includes('giraf'), JSON.stringify(seen));
    }
    sub.events.length = 0;
    const last = engine.submitSealed(host.code, host.token, 'bluf', 'Een walrus');
    assert.equal(last.sealed.bluf.status, 'revealed');
    assert.deepEqual(last.sealed.bluf.entries, { [host.player_id]: 'Een walrus', [dani.player_id]: 'Een giraf' });
    assert.equal(engine.snapshot(host.code, dani.token).sealed.bluf.entries, undefined, 'with reveal host only the host gets them');
    const startedAt = last.sealed.bluf.started_at;
    assert.deepEqual(sub.events.map(event => event.type), ['changed', 'action'], 'the open snapshot comes first');
    assert.deepEqual(messages(sub), [{ type: 'sealed.revealed', id: 'bluf', started_at: startedAt, reason: 'complete', data: { vraag: 3 } }]);
    const again = subscriber();
    engine.attach(host.code, host.token, again, () => {});
    assert.equal(messages(again).length, 1, 'not confirmed: every host connection gets it again');
    engine.ackSealed(host.code, host.token, 'bluf', startedAt - 1);
    const old = subscriber();
    engine.attach(host.code, host.token, old, () => {});
    assert.equal(messages(old).length, 1, 'an ack for another start confirms nothing');
    engine.ackSealed(host.code, host.token, 'bluf', startedAt);
    const later = subscriber();
    engine.attach(host.code, host.token, later, () => {});
    assert.deepEqual(messages(later), [], 'confirmed');
    assert.throws(() => engine.submitSealed(host.code, dani.token, 'bluf', 'Later'), code('sealed_closed'));
  });

  test('reveal all, deadlines on the dev clock, a host button and a seat that leaves', () => {
    const { engine, host } = room();
    const dani = engine.join(host.code, 'Dani');
    const ilse = engine.join(host.code, 'Ilse');
    const kim = engine.join(host.code, 'Kim');
    const { sealed } = engine.startSealed(host.code, host.token, 'stem', { ms: 2000, reveal: 'all' });
    const deadline = sealed.stem.deadline;
    engine.submitSealed(host.code, dani.token, 'stem', 1);
    engine.fireTimers(deadline - 1);
    assert.equal(engine.snapshot(host.code, dani.token).sealed.stem.status, 'sealed');
    engine.fireTimers(deadline);
    const open = engine.snapshot(host.code, ilse.token).sealed.stem;
    assert.equal(open.reason, 'deadline');
    assert.deepEqual(open.entries, { [dani.player_id]: 1 }, 'with what is in it, for every role with reveal all');

    engine.startSealed(host.code, host.token, 'bluf', {});
    engine.submitSealed(host.code, ilse.token, 'bluf', 'Een mol');
    engine.leave(host.code, ilse.token);
    let envelope = engine.snapshot(host.code, host.token).sealed.bluf;
    assert.deepEqual(envelope.players, [dani.player_id, kim.player_id]);
    assert.deepEqual(envelope.submitted, []);
    engine.submitSealed(host.code, dani.token, 'bluf', 'Een giraf');
    engine.kick(host.code, host.token, kim.player_id);
    envelope = engine.snapshot(host.code, host.token).sealed.bluf;
    assert.equal(envelope.reason, 'complete', 'everyone left handed in');

    engine.startSealed(host.code, host.token, 'vroeg', {});
    assert.equal(engine.revealSealed(host.code, host.token, 'vroeg').sealed.vroeg.reason, 'host');
    assert.equal(engine.revealSealed(host.code, host.token, 'vroeg').sealed.vroeg.reason, 'host', 'again changes nothing');
    assert.throws(() => engine.revealSealed(host.code, host.token, 'onbekend'), code('sealed_not_found'));
  });

  test('the same limits and refusals as the engine', () => {
    const { engine, host } = room();
    assert.throws(() => engine.startSealed(host.code, host.token, 'bluf', {}), code('invalid_request'), 'nobody at the table');
    const dani = engine.join(host.code, 'Dani');
    const ilse = engine.join(host.code, 'Ilse');
    for (const [id, options] of [
      ['a b', {}], ['x', { ms: 999 }], ['x', { data: 'x'.repeat(300) }], ['x', { data: nested(MAX_JSON_DEPTH + 1) }], ['x', { key: '' }],
      ['x', { max_bytes: 0 }], ['x', { max_bytes: MAX_SUBMISSION_BYTES + 1 }],
      ['x', { players: [] }], ['x', { players: ['onbekend'] }], ['x', { players: [dani.player_id, dani.player_id] }],
    ]) assert.throws(() => engine.startSealed(host.code, host.token, id, options), code('invalid_request'), `${id} ${JSON.stringify(options)}`);
    assert.throws(() => engine.startSealed(host.code, dani.token, 'x', {}), code('forbidden'));
    engine.startSealed(host.code, host.token, 'stem', { players: [dani.player_id], once: true, key: 'k1' });
    assert.throws(() => engine.submitSealed(host.code, ilse.token, 'stem', 1), code('forbidden'), 'Ilse is not named');
    assert.throws(() => engine.submitSealed(host.code, host.token, 'stem', 1), code('forbidden'), 'a moderator has no seat');
    assert.throws(() => engine.submitSealed(host.code, dani.token, 'stem', null), code('invalid_request'));
    assert.throws(() => engine.submitSealed(host.code, dani.token, 'stem', 'x'.repeat(MAX_SUBMISSION_BYTES - 1)), code('sealed_too_large'), 'over the share of this seat');
    assert.throws(() => engine.submitSealed(host.code, dani.token, 'stem', nested(MAX_JSON_DEPTH + 1)), code('invalid_request'), 'too deep');
    engine.submitSealed(host.code, dani.token, 'stem', [nested(MAX_JSON_DEPTH - 1)]);
    engine.startSealed(host.code, host.token, 'bluf', { max_bytes: 100 });
    for (let i = 0; i < MAX_SUBMITS - 1; i++) engine.submitSealed(host.code, dani.token, 'bluf', i);
    assert.throws(() => engine.submitSealed(host.code, dani.token, 'bluf', null), code('invalid_request'), 'the 20th attempt, refused, still counts');
    assert.throws(() => engine.submitSealed(host.code, dani.token, 'bluf', 'nog een'), code('rate_limit'));
    const sub = subscriber();
    engine.attach(host.code, host.token, sub, () => {});
    sub.events.length = 0;
    engine.startSealed(host.code, host.token, 'stem', { players: [ilse.player_id], key: 'k1' });
    assert.deepEqual(sub.events, [], 'the same key again changes nothing');
    assert.deepEqual(engine.snapshot(host.code, host.token).sealed.stem.players, [dani.player_id]);
    for (let i = 3; i <= MAX_SEALED; i++) engine.startSealed(host.code, host.token, `e${i}`, { max_bytes: 100 });
    assert.throws(() => engine.startSealed(host.code, host.token, 'vol', {}), code('sealed_limit'));
    const open = engine.revealSealed(host.code, host.token, 'e3').sealed.e3;
    engine.ackSealed(host.code, host.token, 'e3', open.started_at);
    assert.throws(() => engine.startSealed(host.code, host.token, 'vol', {}), code('sealed_limit'), 'an open envelope is never dropped by itself');
    engine.clearSealed(host.code, host.token, 'e3');
    assert.equal(engine.startSealed(host.code, host.token, 'vol', { max_bytes: 100 }).sealed.vol.status, 'sealed', 'clearing makes room');
  });

  test('every seat has its own share of the room, so nobody fills it for the others', () => {
    const { engine, host } = room();
    const seats = Array.from({ length: 10 }, (_, i) => engine.join(host.code, `Speler ${i}`));
    const share = Math.floor(MAX_SEALED_BYTES / seats.length);
    assert.equal(engine.startSealed(host.code, host.token, 'teken', {}).sealed.teken.max_bytes, share);
    const text = length => 'x'.repeat(length - 2);
    for (const seat of seats.slice(0, 9)) engine.submitSealed(host.code, seat.token, 'teken', text(share));
    assert.throws(() => engine.submitSealed(host.code, seats[9].token, 'teken', text(share + 1)), code('sealed_too_large'));
    engine.submitSealed(host.code, seats[9].token, 'teken', text(share));
    assert.throws(() => engine.startSealed(host.code, host.token, 'stem', {}), code('sealed_too_large'), 'open, it still holds every share until it is cleared');
    engine.clearSealed(host.code, host.token, 'teken');
    assert.equal(engine.startSealed(host.code, host.token, 'stem', {}).sealed.stem.max_bytes, share, 'clearing gives it back');
  });

  test('the share of a next envelope says nothing about what an open one holds', () => {
    const shares = [1, 500, 3000].map(secret => {
      const { engine, host } = room();
      const seats = Array.from({ length: 10 }, (_, i) => engine.join(host.code, `Speler ${i}`));
      engine.startSealed(host.code, host.token, 'bluf', { max_bytes: 4000 });
      engine.submitSealed(host.code, seats[0].token, 'bluf', 'x'.repeat(secret));
      engine.revealSealed(host.code, host.token, 'bluf');
      engine.startSealed(host.code, host.token, 'stem', {});
      return engine.snapshot(host.code, seats[1].token).sealed.stem.max_bytes;
    });
    assert.deepEqual(shares, Array(3).fill(Math.floor((MAX_SEALED_BYTES - 10 * 4000) / 10)));
  });

  test('the role is checked before the id, as the contract says', () => {
    const { engine, host } = room();
    const dani = engine.join(host.code, 'Dani');
    for (const token of [dani.token, host.display_token]) {
      for (const call of [
        () => engine.startSealed(host.code, token, 'a b', {}),
        () => engine.revealSealed(host.code, token, 'a b'),
        () => engine.clearSealed(host.code, token, 'a b'),
        () => engine.ackSealed(host.code, token, 'a b', 1),
      ]) assert.throws(call, code('forbidden'));
    }
    assert.throws(() => engine.startSealed(host.code, host.token, 'a b', {}), code('invalid_request'));
    assert.throws(() => engine.submitSealed(host.code, dani.token, 'a b', 1), code('invalid_request'));
  });

  test('a server runtime has no envelopes, also no ack; a returning host hears everything in the order it happened', () => {
    const server = new DevEngine({ game: { metadata: { ...metadata, runtime: 'server' }, data: {} } });
    const dice = server.createRoom({ game_id: 'bluf' });
    for (const call of [
      () => server.startSealed(dice.code, dice.token, 'x', {}),
      () => server.ackSealed(dice.code, dice.token, 'x', 1),
    ]) assert.throws(call, code('forbidden'));

    const { engine, host } = room();
    engine.join(host.code, 'Dani');
    engine.startSealed(host.code, host.token, 'bluf', {});
    engine.revealSealed(host.code, host.token, 'bluf');
    const { timers } = engine.setTimer(host.code, host.token, 'later', 1000);
    engine.fireTimers(timers.later.deadline);
    const back = subscriber();
    engine.attach(host.code, host.token, back, () => {});
    assert.deepEqual(messages(back).map(message => message.type), ['sealed.revealed', 'timer.fired'], 'the envelope opened first');
  });

  test('a new lobby clears the envelopes; a room without envelopes has no sealed field', () => {
    const { engine, host } = room();
    const dani = engine.join(host.code, 'Dani');
    assert.equal('sealed' in engine.snapshot(host.code, host.token), false);
    engine.ready(host.code, dani.token, true);
    engine.lifecycle(host.code, host.token, 'running');
    engine.startSealed(host.code, host.token, 'bluf', {});
    engine.lifecycle(host.code, host.token, 'finished');
    assert.equal(engine.snapshot(host.code, host.token).sealed.bluf.status, 'sealed', 'finishing keeps them');
    assert.equal('sealed' in engine.lifecycle(host.code, host.token, 'lobby'), false);
    engine.startSealed(host.code, host.token, 'x', {});
    assert.equal('sealed' in engine.clearSealed(host.code, host.token, 'x'), false);
  });

  test('the socket reads sealed commands as the engine does', () => {
    assert.deepEqual(parseCommand({ type: 'sealed.start', id: 'bluf' }), { type: 'sealed.start', id: 'bluf', players: null, ms: null, data: null, reveal: null, once: null, key: null, max_bytes: null, request_id: null });
    assert.deepEqual(parseCommand({ type: 'sealed.start', id: 'bluf', players: null, reveal: 'all' }).reveal, 'all');
    for (const raw of [
      { type: 'sealed.start', id: 'bluf', reveal: 'later' },
      { type: 'sealed.start', id: 'bluf', players: [1] },
      { type: 'sealed.start', id: 'bluf', once: null },
      { type: 'sealed.start', id: 'bluf', ms: 1.5 },
      { type: 'sealed.submit', id: 'bluf' },
      { type: 'sealed.ack', id: 'bluf', started_at: -1 },
    ]) assert.throws(() => parseCommand(raw), Error, JSON.stringify(raw));
    assert.equal(parseCommand({ type: 'sealed.submit', id: 'bluf', value: null }).value, null, 'null reaches the engine, which refuses it');
  });
});

describe('me dev keeps envelopes on its own clock', () => {
  let home;
  let cleanup;
  let dev;
  const clients = [];

  before(async () => {
    ({ home, cleanup } = await tempHome());
    const files = gameFiles('bluftest');
    for (const [name, content] of Object.entries(files)) {
      await mkdir(dirname(join(home, 'bluftest', name)), { recursive: true });
      await writeFile(join(home, 'bluftest', name), content);
    }
    // Port 0: any free port.
    const child = spawn(process.execPath, [BIN, 'dev', 'bluftest', '--port', '0', '--no-open'], { cwd: home, env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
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
    client.opened = [];
    client.on('sealed', envelope => client.opened.push(envelope));
    client.on('error', () => {});
    clients.push(client);
    return client.connect();
  };

  test('the host who plays along starts an envelope, hands in from its own seat and hears it open', async () => {
    const api = new ApiClient({ baseUrl: dev.url });
    const credentials = await api.createRoom({ game_id: 'bluftest', config: { host_mode: 'playing' } });
    const seat = await api.joinRoom(credentials.code, 'Dani');
    const host = open(credentials);
    const dani = open(seat);
    await Promise.all([host, dani].map(client => client.waitForSnapshot()));

    await host.sealed.start('bluf', { data: { vraag: 1 } });
    await dani.waitForSnapshot(room => Boolean(room.sealed?.bluf));
    await dani.sealed.submit('bluf', 'Een giraf');
    assert.equal(dani.sealed.mine('bluf'), 'Een giraf');
    await host.waitForSnapshot(room => room.sealed?.bluf?.submitted.length === 1);
    assert.ok(!JSON.stringify(host.room).includes('giraf'), 'the host sees only who handed in');
    await host.sealed.submit('bluf', 'Een walrus');
    await until(() => host.opened.length, 'the sealed event at the host');
    assert.deepEqual(host.opened[0].entries, { [credentials.player_id]: 'Een walrus', [seat.player_id]: 'Een giraf' });
    assert.equal(host.opened[0].reason, 'complete');
    assert.deepEqual(host.opened[0].missing, []);
    await dani.waitForSnapshot(room => room.sealed?.bluf?.status === 'revealed');
    assert.equal(dani.room.sealed.bluf.entries, undefined);
    assert.equal(dani.opened.length, 0, 'only the host hears it');
    await until(() => /Envelop bluf ging open \(iedereen leverde in\)\./.test(dev.stdout), 'the terminal to log it');
    // The SDK confirmed it by itself, so a new connection of the host does not get it again.
    host.close();
    const again = open(credentials);
    await again.waitForSnapshot();
    await again.request('ping');
    await sleep(100);
    assert.deepEqual(again.opened, [], 'confirmed by the SDK');
  });

  test('the HTTP routes and a deadline on the dev clock', async () => {
    const api = new ApiClient({ baseUrl: dev.url });
    const credentials = await api.createRoom({ game_id: 'bluftest', config: { host_mode: 'playing' } });
    const seat = await api.joinRoom(credentials.code, 'Ilse');
    const route = `${dev.url}/api/v1/rooms/${credentials.code}/sealed/stem`;
    const call = (method, path, token, body) => fetch(path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    let response = await call('PUT', route, credentials.token, { ms: 1000, reveal: 'all' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).sealed.stem.reveal, 'all');
    response = await call('PUT', route, credentials.token, { at: 1 });
    assert.equal(response.status, 422, 'unknown fields are refused');
    response = await call('POST', `${route}/submit`, seat.token, { value: { op: 'Sam' } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).sealed.stem.mine, { op: 'Sam' });
    response = await call('POST', `${route}/reveal`, seat.token);
    assert.equal(response.status, 403);
    const dani = open(seat);
    const opened = await dani.waitForSnapshot(room => room.sealed?.stem?.status === 'revealed', { timeout: 4000 });
    assert.equal(opened.sealed.stem.reason, 'deadline');
    assert.deepEqual(opened.sealed.stem.entries, { [seat.player_id]: { op: 'Sam' } });
    response = await call('DELETE', route, credentials.token);
    assert.equal('sealed' in (await response.json()), false);

    // A full room: the terminal says what to do.
    for (let i = 0; i < 8; i++) assert.equal((await call('PUT', `${route}${i}`, credentials.token, { max_bytes: 100 })).status, 200);
    response = await call('PUT', `${route}-te-veel`, credentials.token, {});
    assert.equal(response.status, 409);
    await until(() => /Envelop stem-te-veel kon niet beginnen: de kamer heeft al 8 enveloppen\. Wis verwerkte enveloppen met sealed\.clear\./.test(dev.stdout + dev.stderr), 'the hint in the terminal');
  });
});
