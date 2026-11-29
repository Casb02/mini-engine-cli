# Host-runtime patterns

The scaffold's `assets/room.js` holds the queue (`enqueue`), `run`, the ready/start flow and the player list; `assets/app.js` holds the game. The starter templates are worked examples of these recipes: `quiz` (secrets in `host_state` and `player_states`, a timer on the host tab (§8 shows the server timers of engine 0.10), own sets with an optional picture per question (§13), an achievement), `buzzer` (§9) and `beurten` (turns, players leaving, §12). These recipes extend them. Code is plain JavaScript with JSDoc types, checked by the game's `jsconfig.json`.

**Or let the SDK run the loop (SDK 0.8+, served by Mini Engine 0.10+).** Instead of the hand-written host reducer of §2–§3, a game can write its rules as one definition (`setup`, `actions`, `view`, `on.timer`, …) and call `runGame(client, rules)`: the SDK then does the queue, `expected_version` and retries, the split over the three layers, timers, refusals back to the player and the resume after a host reload, and `testGame` plays the rules in a unit test. See `references/define-game.md` and the `quiz-regels` template. The layers (§1), validation, players leaving (§5) and the role pages stay the same; §9 (realtime buzzers and positions) still needs a hand-written loop.

## 1. Model state in three layers plus a phase

| Layer | Who receives it | Put here |
| --- | --- | --- |
| `public_state` | host, players, display | phase, round counter, who has submitted (booleans), scores, revealed results |
| `host_state` | host only | secret choices of everyone, answers from `data.json`, internal bookkeeping |
| `player_states[playerId]` | host + that player (as `room.private_state`) | the player's own secret: their pick, hand, role card |

The engine starts every lobby with `public_state = {}`, `host_state = null`, `player_states = {}`. `lifecycle('running')` does **not** initialise anything: the host must publish the first game state after the room starts. All of it must fit in 64 KiB together.

## 2. Pure rules in `assets/logic.js`

A complete example for a "pick a secret number, closest to 2/3 of the mean wins" game:

```js
/** @typedef {{ phase: 'choosing' | 'revealed', round: number, rounds: number, submitted: Record<string, boolean>, scores: Record<string, number>, last: null | { picks: Record<string, number>, target: number, winners: string[] } }} GameState */
/** @typedef {{ picks: Record<string, number> }} Secrets */

/** @param {string[]} playerIds @param {number} rounds @returns {{ game: GameState, secrets: Secrets }} */
export function newGame(playerIds, rounds) {
  return {
    game: { phase: 'choosing', round: 1, rounds, submitted: {}, last: null, scores: Object.fromEntries(playerIds.map(id => [id, 0])) },
    secrets: { picks: {} },
  };
}

/** Returns null when the move is not allowed, so the caller can ignore it. @param {GameState} game @param {Secrets} secrets @param {string} playerId @param {unknown} value */
export function pick(game, secrets, playerId, value) {
  if (game.phase !== 'choosing' || typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100) return null;
  return { game: { ...game, submitted: { ...game.submitted, [playerId]: true } }, secrets: { picks: { ...secrets.picks, [playerId]: value } } };
}

/** Moves the secrets into public view and scores the round. @param {GameState} game @param {Secrets} secrets */
export function reveal(game, secrets) {
  const entries = Object.entries(secrets.picks);
  const target = entries.length ? (2 / 3) * (entries.reduce((sum, [, value]) => sum + value, 0) / entries.length) : 0;
  const best = Math.min(...entries.map(([, value]) => Math.abs(value - target)));
  const winners = entries.filter(([, value]) => Math.abs(value - target) === best).map(([id]) => id);
  const scores = { ...game.scores };
  for (const id of winners) scores[id] = (scores[id] ?? 0) + 1;
  return { game: { ...game, phase: /** @type {const} */ ('revealed'), scores, last: { picks: secrets.picks, target, winners } }, secrets };
}

/** @param {GameState} game @returns {{ game: GameState, secrets: Secrets }} */
export function nextRound(game) {
  return { game: { ...game, phase: 'choosing', round: game.round + 1, submitted: {}, last: null }, secrets: { picks: {} } };
}
```

Test it with Node's built-in runner from the game directory (`node --test tests/*.test.mjs`, Node 22+; `.js` files with `import`/`export` load as ES modules):

```js
// tests/logic.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, pick, reveal, nextRound } from '../assets/logic.js';

test('a round scores the pick closest to 2/3 of the mean', () => {
  let { game, secrets } = newGame(['a', 'b'], 3);
  assert.equal(pick(game, secrets, 'a', 0), null);
  ({ game, secrets } = pick(game, secrets, 'a', 20));
  ({ game, secrets } = pick(game, secrets, 'b', 40));
  const result = reveal(game, secrets);
  assert.deepEqual(result.game.last?.winners, ['a']);
  assert.equal(result.game.scores.a, 1);
  assert.equal(nextRound(result.game).game.round, 2);
});
```

Keep `logic.js` free of DOM and SDK imports so the tests run in Node. Remember `assets/` is public: rules may be public, secrets may not.

## 3. Host reducer

`run`, `showError`, `button`, `role` and `enqueue` are exported by the scaffold's `assets/room.js`; `openRoom()` gives the client.

Snapshots arrive with object keys sorted (the engine and `me dev` serialize JSON that way), so never decide "has it changed?" with `JSON.stringify(a) === JSON.stringify(b)` against what you published: that is always different and republishes on every snapshot, forever. Compare the fields that matter, or use a key-order-independent compare.

```js
import { MiniEngine, loadSession } from '/sdk/mini-engine.js';
import { newGame, pick, reveal, nextRound } from './logic.js';
/** @import { Snapshot } from '/sdk/mini-engine.js' */
/** @import { GameState, Secrets } from './logic.js' */
/** @typedef {{ rounds: number }} Settings */
/** @typedef {Snapshot<Partial<GameState>, Settings>} Room */

/** @type {MiniEngine<Partial<GameState>, Settings>} */
const client = new MiniEngine(session);
/** @type {Promise<unknown>} */
let queue = Promise.resolve();
/** Every host write goes through here, so each one reads the version the previous one produced. @param {() => Promise<unknown>} task */
const enqueue = task => (queue = queue.then(task).catch(showError));

/** Publish the complete next state; player_states is rebuilt from current players so departed seats never block setState. @param {Room} room @param {GameState} game @param {Secrets} secrets */
function publish(room, game, secrets) {
  const player_states = Object.fromEntries(room.players
    .filter(player => secrets.picks[player.id] !== undefined)
    .map(player => [player.id, { pick: secrets.picks[player.id] }]));
  return client.setState({ expected_version: room.version, public_state: game, host_state: secrets, player_states });
}
/** host_state is untyped JSON in the SDK; narrow it once. @param {Room} room @returns {Secrets} */
const secretsOf = room => /** @type {Secrets} */ (room.host_state ?? { picks: {} });

if (role === 'host') {
  // Snapshot-driven steps must be idempotent: decide from the snapshot whether a write is needed.
  client.on('snapshot', () => enqueue(async () => {
    const room = client.room;
    if (!room || room.status !== 'running' || room.public_state.phase) return;
    const { game, secrets } = newGame(room.players.map(player => player.id), room.settings.rounds);
    await publish(room, game, secrets);
  }));
  client.on('action', action => enqueue(async () => {
    const room = client.room;   // read inside the queue: the latest snapshot
    if (!room || room.status !== 'running' || !room.public_state.phase) return;
    if (!room.players.some(player => player.id === action.player_id)) return;
    const data = action.data && typeof action.data === 'object' && !Array.isArray(action.data) ? action.data : {};
    if (action.name !== 'pick') return;
    const next = pick(/** @type {GameState} */ (room.public_state), secretsOf(room), action.player_id, data.value);
    if (!next) return;                       // invalid or out of phase: ignore silently
    const everyone = room.players.every(player => next.game.submitted[player.id]);
    const result = everyone ? reveal(next.game, next.secrets) : next;
    await publish(room, result.game, result.secrets);
  }));
  button('next').onclick = () => run(() => enqueue(async () => {
    const room = client.room;
    if (!room || room.public_state.phase !== 'revealed') return;
    const { game, secrets } = nextRound(/** @type {GameState} */ (room.public_state));
    await publish(room, game, secrets);
  }));
}
```

Rules that keep this correct:

- When the host plays along, its own moves go through the same rules and queue: see §11.
- **Validate everything** in the action: name, payload shape and range, `room.status`, your `phase`, sender is in `room.players`. `action.player_id` is set by the server and can be trusted; anything in `action.data` cannot.
- **Read `client.room` inside the queued task**, never from a closure captured earlier.
- Host buttons (`Reveal now`, `Next round`, `Finish`) also go through `enqueue` and call `publish` or `client.lifecycle(...)`.
- After a rejected write (`version_conflict`, `state_too_large`, …) do not blindly retry: the next snapshot or action re-evaluates from fresh state.
- Reloading the host tab is safe when all game state lives in the snapshot (the host receives `host_state` and `player_states` back). Do not keep game state only in variables or the DOM.
- The SDK never replays actions. Host-runtime actions carry no `action_id` to the host, so make each move idempotent by state (e.g. `pick` overwrites or rejects a second pick).

## 4. Rounds, scores and game end

- Rounds inside one game: keep `round`, `rounds`, `scores` in `public_state`; `Next round` clears `submitted`/secrets and increments `round`.
- Final standings: publish the result, then `client.lifecycle('finished')`. `finished` keeps the state visible.
- New game: `client.lifecycle('lobby')` wipes all state and readiness; players press ready again; the host starts; the snapshot handler publishes `newGame`.
- Host-runtime scores are not written to account statistics (only built-in server games feed `/accounts/stats`).

## 5. Players joining and leaving

- Without late join (`supports_late_join: false`) the player list is fixed once running, except for departures (leave or kick).
- Departed players disappear from `room.players`. Compute "everyone has submitted" over current `room.players`, and rebuild `player_states` from them (recipe above) — the engine rejects `player_states` keys of unknown players.
- With late join enabled, new players appear while `running`: give them a neutral state (score 0, not submitted) instead of assuming they were there from the start.
- If the departed player held a key secret (the spy, the dealer, the one who knows the answer), the round cannot finish fairly: detect it in the snapshot handler and offer the host a clear "re-deal / skip round" action, or resolve it automatically.
- `room.players[].connected` is presence. Offer the host a manual "reveal now / skip" for players whose phone went to sleep instead of waiting forever.

## 6. Player side

```js
/** @param {number} value */
const sendPick = value => run(() => client.action('pick', { value }));
```

- Disable the control while the request is pending and once `room.public_state.submitted?.[room.you.player_id ?? '']` is true.
- The ack means "queued at the host". Show "Sent — waiting for the host" until a snapshot confirms it.
- Read your own secret from `room.private_state` (typed as the third `MiniEngine` generic, e.g. `MiniEngine<Partial<GameState>, Settings, { pick?: number } | null>`).
- `host_offline` errors: show "The host is away; try again shortly". Nothing was queued.
- Action names: 1–64 of `A–Z a–z 0–9 _ . -`; action data ≤ 8 KiB.

## 7. Opening the shared display from the host page

The room creator's session (saved by `/home`) usually contains `display_token`. Open the display in a new tab from a click handler (open the window synchronously, or the popup is blocked):

```js
import { ApiClient, saveSession } from '/sdk/mini-engine.js';

button('open-display').onclick = () => {
  const target = window.open('about:blank', '_blank');
  if (!target) return showError(new Error('Allow pop-ups to open the shared screen.'));
  target.opener = null;
  run(async () => {
    if (!session.display_token) {
      // Rotates the display credential: an already open display is signed out.
      session.display_token = (await new ApiClient().displayToken(session.code, session.token)).token;
      saveSession(session);
    }
    target.location.href = `/room/${session.code}/display#${encodeURIComponent(session.display_token)}`;
  });
};
```

Hide the button when `room.config?.display_enabled === false`. The token travels in the URL fragment; the room shell stores it and strips it before loading the game. For a TV, open that URL on the TV's browser instead (copy it from the host).

## 8. Timers (engine 0.10+)

The server keeps the time. The host sets a timer, the snapshot carries its deadline in server time, and when it runs out the server marks it `fired` and sends the host a `timer` event (at least once: see below). The countdown is the same on every phone and the TV, and time still runs out when the host tab stalls, sleeps or reloads. Do not run game time on `setTimeout` in the host tab or compare `Date.now()` across devices any more.

```js
// assets/logic.js: pure, so it can be tested.
/** @param {unknown} value @returns {value is Record<string, unknown>} */
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
/** Whether this timer belongs to the question that is open now. @param {GameState} game @param {import('/sdk/mini-engine.js').RoomTimer | undefined} timer */
export const timerOf = (game, timer) => game.phase === 'answering' && timer !== undefined && isObject(timer.data) && timer.data.question === game.question;
/** Whether time is up for the open question. @param {GameState} game @param {import('/sdk/mini-engine.js').RoomTimer | undefined} timer */
export const timeIsUp = (game, timer) => timerOf(game, timer) && timer?.fired === true;
```

```js
// Host referee. Put the time on the question first, then open it: a host that drops out in between
// leaves a timer for a question that is not open, which its data makes harmless.
async function ask(room, game, secrets) {
  await client.timers.set('answer', room.settings.seconds * 1000, { question: game.question });
  await publish(room, { ...game, phase: 'answering' }, secrets);
}
/** One step for both paths below; idempotent, because the phase changes when it publishes. */
async function closeIfDue() {
  const room = client.room;
  if (!room || room.status !== 'running') return;
  const game = /** @type {GameState} */ (room.public_state);
  const timer = room.timers?.answer;
  if (game.phase === 'answering' && !timerOf(game, timer)) {
    // A reloaded host with an open question but no timer for it (it was cleared, or lost): set it again.
    await client.timers.set('answer', room.settings.seconds * 1000, { question: game.question });
    return;
  }
  if (!timeIsUp(game, timer)) return;
  const next = reveal(game, secretsOf(room));
  await publish(room, next.game, next.secrets);
}
if (role === 'host') {
  client.on('timer', () => enqueue(closeIfDue));    // right after the snapshot that says fired: true
  client.on('snapshot', () => enqueue(closeIfDue)); // also after a reload, or when the event was lost
}
// Everyone answered early: reveal, and clear the timer so it cannot close the next question.
//   await publish(room, next.game, next.secrets); await client.timers.clear('answer');
```

```js
// Player and display: count down on the server clock. Never Date.now(): phone clocks differ by seconds.
import { timerOf } from './logic.js';
let frame = 0;
function drawCountdown() {
  const room = client.room;
  const timer = room?.timers?.answer;
  const live = room && timer && timerOf(/** @type {GameState} */ (room.public_state), timer) ? timer : null;
  $('countdown').textContent = live ? String(Math.ceil(client.clock.remaining(live.deadline) / 1000)) : '';
  frame = live && !live.fired ? requestAnimationFrame(drawCountdown) : 0;
}
client.on('snapshot', () => { if (!frame) drawCountdown(); });
```

- **The snapshot decides, the event is a nudge.** `room.timers` is `{[id]: {deadline, data, fired}}` for every role, absent when the room has none. A fired timer stays (`fired: true`) until the host clears or replaces it, or a new lobby starts. The `timer` event comes right after that snapshot, **at least once**: the engine sends it again after the first snapshot of every new host connection until the host confirms it, so a frozen tab, a half-open connection or an engine restart cannot lose it. The SDK confirms it by itself and fires the event once per client per id and deadline; after a reload it can fire again. Handling the event and the snapshot with one idempotent step, as above, covers all of it.
- **Tag every timer with `data`** (≤ 256 bytes of JSON, public: no secrets) and check it, on the host and when drawing. Setting the same id again replaces the timer, but a forgotten one from an earlier question must never close the current one.
- **Clear what you no longer need.** When a phase ends early, `client.timers.clear(id)`. At most 16 timers per room, fired ones included; a new id pushes out the confirmed fired timer that ran out first (never one the host has not confirmed), otherwise `timer_limit`. A fixed id per kind of timer (`answer`, `turn`) never runs into it.
- **Long turns work, up to three days.** 1 s to 7 days. A running timer keeps the room alive until 12 h after its deadline, but at most 72 h after the room's last activity (a command, or a connected page), so a turn can take a day or two while every phone is locked. `lifecycle('lobby')` clears all timers; `running` and `finished` keep them (a "back to the lobby in 30 s" timer is fine). `realtime.reset()` does not touch them.
- **Versions do not move.** Setting, clearing and firing never bump `room.version`, so they never conflict with `setState`; never drop a snapshot because its version is unchanged.
- **The clock.** `client.clock.now()` is the server time on this device, off by at most `client.clock.rtt / 2` (typically 5–50 ms). It measures again when the page becomes visible, and after a device clock jump. It starts measuring when you first use it or a snapshot carries a timer, and is `Date.now()` until then (and on engines before 0.10, where `clock.synced` stays `false`).
- Only the host of a browser-host game sets timers; players and the display get `forbidden`. Short reaction windows (who pressed first) still use realtime `ts` (§9); a timer is for "time is up".

## 8b. Sealed envelopes: secret answers everyone hands in (engine 0.11+)

A player's action goes to the host page, and with `playing` that page belongs to a player. A bluff, a vote or a guess sent as an action can therefore be read by the host before the others answered (devtools, or a careless render). An envelope does not pass the host: the host starts it, every seat it names hands in straight to the server, and until it opens every role, the host included, sees only who handed in. It opens when the last seat hands in, when its deadline passes on the server clock, or when the host calls `client.sealed.reveal(id)`.

```js
// Host referee: open the writing phase. Without players every seat takes part, the host's own included.
async function startWriting(room, game) {
  await client.sealed.start('bluf', { ms: room.settings.seconds * 1000, data: { round: game.round } });
  await publish(room, { ...game, phase: 'writing' });
}
/** Idempotent: the phase changes when it publishes, so the event and the snapshot may both run it. */
async function collectIfOpen() {
  const room = client.room;
  const game = /** @type {GameState} */ (room?.public_state);
  const envelope = room?.sealed?.bluf;
  if (!room || game?.phase !== 'writing' || envelope?.status !== 'revealed' || envelope.data?.round !== game.round) return;
  // envelope.entries: {[playerId]: value}. Check every value like action data; publish without names.
  const answers = shuffle(Object.entries(envelope.entries ?? {}).filter(([, text]) => typeof text === 'string').map(([by, text]) => ({ by, text: text.slice(0, 120) })));
  await publish(room, { ...game, phase: 'voting', answers: answers.map(answer => answer.text) }, { authors: answers.map(answer => answer.by) });
  await client.sealed.start('vote', { reveal: 'all', once: true, data: { round: game.round } });
  await client.sealed.clear('bluf'); // handled: the engine never drops an open envelope by itself
}
if (role === 'host') {
  client.on('sealed', () => enqueue(collectIfOpen));   // right after the snapshot that shows it open
  client.on('snapshot', () => enqueue(collectIfOpen)); // also after a reload, or when the event was lost
}
```

```js
// Every page with a seat, the host's own too: hand in, and show who is done.
await client.sealed.submit('bluf', text);            // replace it until it opens, unless the host started it with once: true
const envelope = client.room?.sealed?.bluf;          // { status, players, submitted, deadline, mine?, entries? }
const done = new Set(envelope?.submitted ?? []);     // everyone sees this; nobody sees another's text
const left = envelope?.deadline ? client.clock.remaining(envelope.deadline) : null;
```

- **Who sees what.** `room.sealed[id]` is there for every role: `players`, `submitted`, `deadline`, `status`, `data`. A seat that handed in also sees its own `mine`. `entries` (every submission by seat) appears only once it is open: for the host, and for every role when the host started it with `reveal: 'all'` (votes everyone may see, rock-paper-scissors). With the default `reveal: 'host'` the host publishes what the game shows, such as the answers shuffled and without names.
- **Show what the host did.** When a host who plays along opens an envelope early (`reason: 'host'`), starts it again (a new `started_at`, `submitted` empty again) or removes players, show it on every screen, so it never happens silently.
- **The host still learns the authors.** After opening, the host page has every submission with its author; a host who plays along can see that in the devtools. For a game where even that matters, also offer `tv`, or a `moderator` for a neutral leader.
- **The snapshot decides, the event is a nudge**, as with timers: `sealed` comes after the snapshot that shows the envelope open, at least once (the engine repeats it on every host connection until the SDK confirmed it), once per client. Tag the envelope with `data` (≤ 256 bytes, public) and check it, so an old envelope never closes the current round.
- **Leaving and joining.** A seat that leaves while it is sealed drops out, with its submission; when everyone left has handed in, it opens (`reason: 'complete'`). A late joiner is not in an envelope that already runs. Someone who only lost the connection stays in: use `ms`, or a host button with `client.sealed.reveal(id)`.
- **Clear what you handled.** The engine keeps an open envelope, with its submissions, until the host clears it or starts it again: it never drops one by itself, not even one the SDK already confirmed (your step may not have run yet). So once `collectIfOpen` published, `await client.sealed.clear('bluf')`, or start it again for the next round. Until then it counts against the 8 envelopes per room and holds its submissions of the room's 64 KiB, and with `reveal: 'all'` its `entries` go along with every projection to every phone: clear it as soon as the game has published what it needs from it.
- **Limits.** Any JSON but `null`, 64 levels deep at most. Every seat gets its own share of the room's 64 KiB at the start, `room.sealed[id].max_bytes` (at most 8 KiB, less when other envelopes hold the rest; ask for less with `max_bytes` to leave room). An envelope holds its shares until it is cleared, also once open. With the default 8192 and 8 or more seats one sealed envelope holds the whole room, so for two at once: `client.sealed.start('bluf', { max_bytes: 2048 })` and `client.sealed.start('vote', { max_bytes: 64 })`. A submission over that share is `sealed_too_large`, whatever the others wrote; a start with less than 64 bytes per seat left too. ≤ 20 attempts per seat per envelope, refused ones included; ≤ 8 envelopes per room (`sealed_limit`). A fixed id per phase (`bluf`, `vote`) restarts it each round. `lifecycle('lobby')` clears all envelopes; they never bump the version and survive an engine restart. A host does not need to be connected for seats to hand in.

## 9. Realtime: buzzers and positions (engine 0.5+)

`client.realtime` delivers small messages within milliseconds and never touches `room.version`, so it suits buzzers, reactions and live positions. Messages can be lost under load and have no order relative to snapshots. The rule: **realtime shows, state decides.** Whatever counts is decided by the host and published with `setState` through the queue.

### Buzzer

Every player emits a press. The engine adds `from` (who sent it) and `ts` (when the engine received it, in ms), so presses from different phones are compared on one clock. It is arrival time, not the moment of the tap: a phone on a slow connection loses a few milliseconds.

```js
// player.html side
button('buzz').onclick = () => {
  const room = client.room;
  if (!room || room.public_state.phase !== 'open') return;
  if (!client.realtime.emit('press', { question: room.public_state.question ?? null })) showError(new Error('Not connected. Try again in a moment.'));
};
```

```js
// host.html side
/** @type {{ question: number | null, presses: { player_id: string, ts: number }[], timer?: ReturnType<typeof setTimeout> }} */
const buzz = { question: null, presses: [] };
client.realtime.on('press', (data, from, ts) => {
  const room = client.room;
  const question = data && typeof data === 'object' && !Array.isArray(data) && typeof data.question === 'number' ? data.question : null;
  if (!room || room.public_state.phase !== 'open' || question !== room.public_state.question) return;
  if (!from.player_id || !room.players.some(player => player.id === from.player_id)) return;
  if (buzz.question !== question) Object.assign(buzz, { question, presses: [] });
  if (buzz.presses.some(press => press.player_id === from.player_id)) return;
  buzz.presses.push({ player_id: from.player_id, ts });
  buzz.timer ??= setTimeout(() => enqueue(async () => {
    buzz.timer = undefined;
    const room = client.room;
    if (!room || room.public_state.phase !== 'open' || room.public_state.question !== buzz.question) return;
    const order = [...buzz.presses].sort((a, b) => a.ts - b.ts);
    await publish(room, { ...room.public_state, phase: 'answering', buzzer: order[0]?.player_id, order }, secretsOf(room));
  }), 150);
});
```

- Accept a press only for the open question, from a seated player, once per player. Take the player and time from `from` and `ts`, never from `data`: `data` is client input, like action data.
- Wait a short moment (100–200 ms) after the first press, then sort by `ts`. Two presses can reach the host in a different order than the engine received them.
- The decision goes through `enqueue` and `setState`, so a reloaded host, a late display and the players all see the same winner. The collected presses live only in the host's memory; after a host reload, players simply press again.
- A lost press looks like no press. Keep the buzz button usable while the question is open (the host ignores a second press from the same player) and show "Pressed" next to it.
- The display can listen to the same `press` event to show the order at once, with the gap from the first press ("Sander +14 ms"), and switch to the published result when the snapshot arrives. Jeopardy, a built-in game, works this way.

### Live positions

Values are latest-wins per sender and key, and late joiners get the current ones. Use them for markers, cursors and karts.

```js
// player.html side: the SDK sends each key at most every 33 ms, however often you call set
board.addEventListener('pointermove', event => {
  if (event.buttons) client.realtime.set('pos', { x: event.offsetX / board.clientWidth, y: event.offsetY / board.clientHeight });
});
```

```js
// display.html side
/** @type {Map<string, { x: number, y: number }>} */
const positions = new Map();
let frame = 0;
client.realtime.onValue('pos', (value, from) => {
  if (!from.player_id) return;
  const point = value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  if (point && typeof point.x === 'number' && typeof point.y === 'number') positions.set(from.player_id, { x: point.x, y: point.y });
  else positions.delete(from.player_id);
  frame ||= requestAnimationFrame(() => { frame = 0; draw(positions); });
});
```

- Send fractions of the board (0–1), not pixels: every screen has another size.
- One key sent at full speed uses about 30 of the 60 realtime messages per second a connection may send. Keep it to one moving key per player, or raise the interval with `new MiniEngine({ ...session, realtime: { setInterval: 66 } })`. If the `throttled` event fires, send less.
- `onValue` also fires for the values that were already there when the page connected or reconnected. A player who leaves comes back as `null` for each of their keys.
- At a new round the host calls `client.realtime.reset()` to clear everyone's values.
- When a position decides something (who reached the finish first), the host checks it with `client.realtime.value(playerId, 'pos')` or the player sends an action, and the host publishes the outcome with `setState`. Validate the value like action data.

## 10. Achievements (engine 0.5+)

Declare them in `manifest.json` (rules in `manifest-and-settings.md`):

```json
"achievements": [
  { "id": "drie-keer-raak", "title": "Drie keer raak", "description": "Win drie rondes in één spel." }
]
```

The host awards them when the rules decide, for example right after publishing the final result:

```js
/** Guests cannot earn achievements; a refusal never stops the game. @param {Room} room @param {GameState} game */
function awardWinners(room, game) {
  for (const player of room.players) {
    if (!player.account_id || (game.scores[player.id] ?? 0) < 3) continue;
    client.award(player.id, 'drie-keer-raak').catch(error => {
      if (!['not_eligible', 'rate_limit'].includes(error.code)) showError(error);
    });
  }
}
```

- Only the host awards, only while the room is `running` or `finished`: award before `lifecycle('lobby')`.
- Skip players whose `account_id` is `null`: guests never earn achievements.
- The engine also answers `not_eligible` when the room was created without logging in, or when another seat uses the host's own account (a moderator who also joined as a player). A host who plays along earns achievements on its own seat (`room.host_player_id`, engine 0.5.1+) like any player. In a `tv` room the TV is a device: a phone seat with the TV's account may earn them too (engine 0.5.2+). The snapshot does not show whether the host was logged in, so treat `not_eligible` as normal and never show it as an error.
- Awarding the same achievement again does nothing and still acks, so awarding at every finish is fine. At most 30 awards per room per minute: award only what was earned.
- Only ids declared in the release the room started with work (`achievement_unknown` otherwise). After adding one, upload and activate the release, then create a new room.
- The account page lists these awards apart from server-verified ones, under "Toegekend door eigen spellen". Make achievements about how someone played, not about anything that needs a referee you cannot trust.

Celebrate on every screen: the first time a player earns an achievement, every connection in the room receives the `achievement` event.

```js
client.on('achievement', ({ player_id, achievement }) => {
  const name = client.room?.players.find(player => player.id === player_id)?.name ?? 'A player';
  showNotice(`${name} earned ${achievement.title}`);
});
```

Like realtime, this event can be lost and is not in the snapshot: keep it a short, calm moment and never the only place where something important appears. With MiniEngineUI, see its achievement note.

## 11. Iedereen doet mee: the host plays along (engine 0.5.1+)

In a `playing` room the creator has a seat: `room.you.player_id` and `room.host_player_id` are that seat, and it is in `room.players`. The host page is still the referee, and the host connection still cannot send `action`s (`forbidden`). So the host's own move runs the same rules function as a player's action, inside the same queue, and is published with `setState`.

```js
/** One move for any seat, the host's own included. Call it only inside enqueue. @param {string} playerId @param {unknown} value */
async function applyPick(playerId, value) {
  const room = client.room;
  if (!room || room.status !== 'running' || !room.public_state.phase) return;
  if (!room.players.some(player => player.id === playerId)) return;
  const next = pick(/** @type {GameState} */ (room.public_state), secretsOf(room), playerId, value);
  if (!next) return;
  const everyone = room.players.every(player => next.game.submitted[player.id]);
  const result = everyone ? reveal(next.game, next.secrets) : next;
  await publish(room, result.game, result.secrets);
}

if (role === 'host') {
  client.on('action', action => enqueue(async () => {
    const data = action.data && typeof action.data === 'object' && !Array.isArray(action.data) ? action.data : {};
    if (action.name === 'pick') await applyPick(action.player_id, data.value);
  }));
}

/** The pick button on the host page and on player pages. @param {number} value */
const sendPick = value => run(async () => {
  if (role !== 'host') return client.action('pick', { value });
  const own = client.room?.you.player_id;
  if (own) await enqueue(() => applyPick(own, value));
});
```

- **Seats come from `room.players`.** It includes the host when `room.host_player_id` is set, so `newGame(room.players.map(player => player.id), …)`, turn order, scores and "everyone has submitted" need no special case.
- **Readiness**: the engine marks the host seat ready, also after `lifecycle('lobby')`. Hide the ready button on the host page, and leave the host seat out of a "can start" check: `room.players.every(player => player.id === room.host_player_id || player.ready)`.
- **In a party game the host page is the player's page.** Same layout, same order, same way to move as a phone. On top of that only what the game needs from the creator: "Start het spel" in the lobby instead of "Ik ben klaar", "Nieuw spel" afterwards, a quiet "Spel stoppen" link at the bottom, and game-specific steps (in a Gartic Phone-like game: walking through the final drawings). No console, no skip button, no cards for rules, players or the shared screen: the creator is a player like everyone else. A quiz master is the exception (`moderator`, a console).
- **One page, two views.** Keep the referee (queue, publish, actions, timers) in its own module and mount a view on the first snapshot by `room.config.host_mode`: the seat view for `playing` (the same module the player page uses), the shared-screen view for `tv` (§12).
- **The host's own secret**: the host receives every `player_states` entry; show only `room.player_states?.[room.you.player_id]` in its player area. The other secrets stay hidden (behind a toggle, or not shown at all).
- **Do not label the host as host** in a party game: the creator is one of the players. Other pages may say who starts: "Hessel start het spel als iedereen klaar is."
- **No kick, no leave** for the host seat: hide those buttons for `room.host_player_id`.
- Awards to the host's own seat work like any other (§10).

## 12. TV, offline players and the screen staying on (engine 0.5.2+)

**TV.** In a `tv` room the device that created the room is the TV: `room.you.player_id` and `room.host_player_id` are `null`, and every seat is a phone. Mount the shared-screen view on the host page: QR and code in the lobby, the game large, the scores. Add only "Start het spel" (enabled when `room.players.length >= min_players` and every seat is ready) and "Nieuw spel" afterwards. The referee runs exactly as in `playing`. A separate display is not needed: a group that wants a TV picks TV.

**Skip a player who is offline during their turn.** Phones lock while a player waits, so `connected: false` is normal between turns. Count only offline time within the turn: start a clock at the later of "the turn began" and "this player went offline", as the referee sees it. Stop it when they reconnect, and skip after 30 seconds. Never put the host's own seat on the clock. Keep the clock a pure function so it can be tested:

```js
export const OFFLINE_SKIP_MS = 30_000;
/** @typedef {{ turn: string, since: number | null }} OfflineClock */
/** @returns {OfflineClock | null} null when nobody can be skipped now */
export function offlineClock(clock, game, players, hostSeat, now) {
  if (game.phase === 'done' || game.turn === hostSeat) return null;
  const player = players.find(entry => entry.id === game.turn);
  if (!player) return null;
  if (player.connected) return { turn: game.turn, since: null };
  const same = clock?.turn === game.turn && clock.since !== null;
  return { turn: game.turn, since: same ? clock.since : now };
}
export const offlineDue = (clock, now) => clock?.since != null && now - clock.since >= OFFLINE_SKIP_MS;
```

The referee recomputes the clock on every snapshot, sets a timer to `since + OFFLINE_SKIP_MS` and, inside the queue, publishes the skip only if the clock is still due for that same turn.

**Keep the screen on.** Since Mini Engine 0.6.1 the room page around every game holds a screen wake lock itself (and asks again after a tap or when the tab returns), so a game needs nothing for this. On older servers, or under `me dev`, the seat view and the TV view can ask themselves; the TV, which nobody touches and which is the referee, matters most. Ask again when the page becomes visible, and ignore every failure:

```js
let lock = null;
// `client.awake`: a screen the game lets rest (engine 0.11+) lets go too, or the phone never locks.
const wanted = () => client.room?.status === 'running' && client.awake !== false && document.visibilityState === 'visible';
async function keepScreenOn() {
  if (!wanted()) { lock?.release().catch(() => {}); lock = null; return; }
  if (lock || !('wakeLock' in navigator)) return;
  try { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); } catch {}
}
client.on('snapshot', keepScreenOn);
client.on('attention', keepScreenOn);
document.addEventListener('visibilitychange', keepScreenOn);
```

**Let waiting phones rest (engine 0.11+).** Holding every screen on costs battery while a player waits ten minutes. Let each seat rest during someone else's turn and wake on its own; the room page dims the game, lets the phone lock and lights it again with a short buzz when the turn comes:

```js
// In the render of every page (player and host): the same value again does nothing.
const me = room.you.player_id;
if (me) client.attention(game?.phase !== 'turn' || game.turn === me);
client.on('attention', ({ awake }) => (awake ? scene.start() : scene.stop())); // pause your own render loop
```

**Let go of your own wake lock while the screen rests.** A page that holds a wake lock itself (the recipe above, the scaffold's `keepScreenOn`) must release it while `client.awake` is false and ask again on the `attention` event, or the phone never locks. A resting connection gets no realtime meant for the whole room (positions, reactions), but snapshots and events addressed to it keep coming, and the values are current again as soon as it wakes. The host connection never rests, so referee logic that listens to realtime is safe; the TV (`player_id` null) and the display never call it. A phone whose screen went off sees its turn when it is unlocked: back in view the client reconnects at once; the offline skip above still applies to a player who does not come back.

## 13. Own sets with pictures (engine 0.8+)

An image field (`{"type": "string", "format": "image"}`, rules in `manifest-and-settings.md`) arrives in `gameData` as a string: `/media/<id>` from a player's set, `assets/…` from the game's own `data.json`. The host checks it once, like all loaded data, and publishes it in `public_state` when the question is shown; every page draws it with a plain `<img src>`. `/media/…` is on the engine's origin, so the CSP (`img-src 'self'`) allows it.

```js
// assets/logic.js: keep only values the engine can hand out.
/** @param {unknown} value @returns {string | null} */
export const imageOf = value => typeof value === 'string' && /^(?!.*\.\.)(?:\/media\/[\w.-]+|assets\/[\w./-]+)$/.test(value) ? value : null;

// assets/app.js: `assets/…` is a package path; resolve it from this module (which lives in assets/), like your relative imports.
/** @param {string} value */
const imageSrc = value => value.startsWith('assets/') ? new URL(value.slice('assets/'.length), import.meta.url).href : value;
const picture = /** @type {HTMLImageElement} */ ($('picture'));
picture.hidden = !quiz.image;
if (quiz.image && picture.getAttribute('src') !== imageSrc(quiz.image)) picture.src = imageSrc(quiz.image);
```

- Put `<img id="picture" alt="" hidden>` in the pages and give it a box: `max-width: 100%; max-height: 40vh; object-fit: contain;` (larger on the display). Images are up to 1920 px and 1 MiB, so a phone needs a moment: never wait for the load before allowing an answer.
- An optional field may be absent (`imageOf` gives `null`): show the question without a picture, never an empty or broken image.
- Set `src` only when it changes, or every snapshot restarts the load.
- A picture that gives the answer away belongs in `public_state` only once it may be seen. The URL itself is public (unguessable for `/media/…`, a known path for `assets/…`).
- Test locally with `me dev --set sets/test.json` and the images in `sets/media/`, referenced as `/media/<file name>`.

