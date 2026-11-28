# Rules as one definition: `defineGame`

Since SDK 0.8, which Mini Engine 0.10 serves (game pages load the engine's copy, so the server needs 0.10 or later; `me game upload` and `me doctor` warn), a host-runtime game can write its rules as one object of pure functions, `(state, move) → next state`, and let the SDK run the host loop: `runGame` receives actions, applies the rule, splits the state over `public_state`, `host_state` and `player_states`, publishes with `expected_version`, retries a conflict, keeps timers and resumes after a host reload. `testGame` plays the same rules in a unit test, without engine or network. The `quiz-regels` starter template is a worked example (`me init <dir> --yes --template quiz-regels`). The hand-written loop of `host-runtime-patterns.md` §3 still works; pick one per game.

Use it for turn, vote, quiz and card games whose state is decided by moves and timers. Keep the hand-written loop for games that decide from realtime streams (positions, buzzers: §9 there), or that keep state in the lobby.

## The definition

`assets/logic.js` exports the definition as a plain object, typed with JSDoc. It imports nothing at runtime, so Node tests (and later a server runtime) load it without the `/sdk/mini-engine.js` path:

```js
/** @import { GameContext, GameDefinition } from '/sdk/mini-engine.js' */
/** @typedef {{ rounds: number }} Settings */
/** @typedef {{ phase: 'choosing' | 'revealed', round: number, picks: Record<string, number>, scores: Record<string, number>, last: null | { target: number, winners: string[] }, deadline: number }} State */

/** @param {State} state @param {GameContext<Settings>} ctx */
function reveal(state, ctx) {
  const picks = Object.values(state.picks);
  const target = picks.length ? (2 / 3) * (picks.reduce((sum, value) => sum + value, 0) / picks.length) : 0;
  const best = Math.min(...picks.map(value => Math.abs(value - target)));
  const winners = Object.keys(state.picks).filter(id => Math.abs(state.picks[id] - target) === best);
  for (const id of winners) state.scores[id] = (state.scores[id] ?? 0) + 1;
  Object.assign(state, { phase: 'revealed', last: { target, winners } });
  ctx.clearTimer('reveal');
}

/** @type {GameDefinition<State, Settings>} */
export default {
  setup: ctx => ({ phase: 'choosing', round: 1, picks: {}, last: null, scores: Object.fromEntries(ctx.players.map(player => [player.id, 0])), deadline: ctx.timer('reveal', 60_000) }),
  actions: {
    pick(state, data, ctx) {
      if (state.phase !== 'choosing') return ctx.reject('not_now');
      const { value } = data;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 100) return ctx.reject('bad_pick');
      state.picks[ctx.actor] = value;
      if (ctx.players.every(player => player.id in state.picks)) reveal(state, ctx);
    },
  },
  commands: {
    next(state, _data, ctx) {
      if (state.phase !== 'revealed') return ctx.reject('not_now');
      if (state.round >= ctx.settings.rounds) return ctx.finish();
      Object.assign(state, { phase: 'choosing', round: state.round + 1, picks: {}, last: null, deadline: ctx.timer('reveal', 60_000) });
    },
  },
  on: {
    timer: (state, timer, ctx) => { if (timer.id === 'reveal' && state.phase === 'choosing') reveal(state, ctx); },
    leave: (state, ctx) => { delete state.picks[ctx.actor]; },
  },
  view: {
    public: state => ({ phase: state.phase, round: state.round, deadline: state.deadline, submitted: Object.fromEntries(Object.keys(state.picks).map(id => [id, true])), scores: state.scores, last: state.last }),
    player: (state, playerId) => (playerId in state.picks ? { pick: state.picks[playerId] } : undefined),
  },
};
```

| Part | Called | Notes |
| --- | --- | --- |
| `setup(ctx)` | When the room is `running` without state: after Start, and after "Nieuw spel" + Start. | Returns the first state. `ctx.reject` here ends the game at once (`lifecycle('finished')`) and tells the host page; a `setup` that throws (or returns nothing) does the same, and the bug goes to `onError`. |
| `actions[name](state, data, ctx)` | A player's `client.action(name, data)`, or the host's own move (`game.act`). | `ctx.actor` is the seat. Seats not in the room are refused (`not_a_player`) before the rule runs; unknown names `unknown_action`. |
| `commands[name](state, data, ctx)` | Host buttons (`game.command`). Players can never reach them. | `ctx.actor` is the host's seat or `null`. |
| `on.timer(state, {id, data}, ctx)` | A timer from `ctx.timer` is due. | One timer per step, earliest first. |
| `on.join` / `on.leave(state, ctx)` | A seat appeared (late join) or left while running. | `ctx.actor` is that seat. Runs before the next step, in the same write. |
| `on.settings(state, ctx)` | `room.settings` changed while running. | |
| `view.public(state, ctx)` | Every publish. | Becomes `public_state`. **Required**: `defineGame` refuses a definition without it, so nothing is public by accident. `public: state => state` makes all of it public. |
| `view.player(state, playerId, ctx)` | Every publish, for each seat in `room.players` (the host's own seat included). | Becomes `player_states[playerId]`; `undefined` gives that seat nothing. Departed seats are never named, so `setState` never fails on them. |
| `gameData(raw, {set})` | Once on the host page, before the first step. | Checks data.json or the room's set (`api.gameData`); the result is `ctx.gameData`. Without it nothing is loaded. |

**Views must handle every state**, also right after a seat left: `ctx.players` then no longer has that player, while the state may still name them (whose turn it is, who answered). Look players up with a fallback (`ctx.players.find(…)?.name ?? '…'`). A view that throws does not stop the game: its layer keeps what was published before (nothing new leaks), the state moves on, and `onError` hears it once. `testGame` computes every view after every step, so such a bug fails the unit test first.

A rule gets a **draft**: a JSON copy of the state. Change it and return nothing, or return a new state. Either way the stored state only changes when the step is published, and a refusal (or a bug) leaves everything as it was. A rule that throws refuses the move as `error`; a hook that throws is rolled back; both reach `onError` once and the game goes on (the seat, settings or timer of that hook is settled anyway, so it does not run again). State, views, action data and timer data must be JSON: plain objects, arrays, strings, finite numbers, booleans, `null`. Keys are sorted on every step, so iteration order is the same before and after a reload.

## ctx

| Member | |
| --- | --- |
| `actor` | The seat of this move (`string` in actions, join and leave; `null` in setup, timers, settings). |
| `players`, `hostPlayerId` | `room.players` now (the host's seat included when it plays along) and `room.host_player_id`. |
| `settings`, `gameData`, `set` | The room's settings, the checked game data, `room.set`. |
| `now` | The time of this step in ms: the host's clock when the step runs, so a timer step can be late (the host tab was away). In `testGame` a timer step runs at its own due time. **Never call `Date.now()` in rules.** |
| `random()`, `shuffle(list)` | A seeded generator (sfc32). Its state is stored in `host_state`, so a reloaded host draws the same numbers and a test with the same seed plays the same game. **Never call `Math.random()` in rules.** |
| `reject(reason, details?)` | Throws a `GameRejection`. Write `return ctx.reject('reason')` so the editor narrows after it, and never wrap it in `try`/`catch`: that swallows the refusal. |
| `timer(id, ms, data?)` / `clearTimer(id)` | Starts or restarts timer `id`; returns the due time, to publish as a deadline. Timers live in `host_state`. |
| `award(playerId, achievementId)` | After the step is published; guests are skipped, `not_eligible` and `rate_limit` are ignored. Stored in `host_state`, so it runs again after a lost connection or a host reload while the room runs (the engine ignores a repeat). |
| `finish()` | `lifecycle('finished')` after the step is published; stored like `award`, so a reloaded host still finishes a room that kept running. |

## The pages

```js
// assets/app.js, loaded by host.html, player.html and display.html
import { runGame } from '/sdk/mini-engine.js';
import { openRoom, run, showError } from './room.js';
import rules from './logic.js';
import { t } from './texts.js';

const client = openRoom();
if (client) {
  const game = runGame(client, rules, { onError: showError });          // the referee on the host page
  game.onReject(({ reason }) => showError(new Error(t.rejected[reason] ?? reason)));
  const pick = value => run(() => game.act('pick', { value }));          // the same on every seat, the host's own included
  const next = () => run(() => game.command('next'));                    // host buttons
  const mine = () => game.privateState()?.pick;                          // own secret: private_state, or the host's own entry
  client.connect();
}
```

- `game.act(name, data)`: on a player page it is `client.action` (resolves when queued at the host); on the host page it applies the move for `room.you.player_id` inside the same queue (resolves when published). No `role === 'host'` branches.
- **Refusals reach the player.** The host sends `{action, reason, details}` on the realtime channel `me:reject` to that one player; `game.onReject` on that page hears it (only from the host). On the host page it hears its own refusals and a refused `setup`. Realtime can be lost: the state stays the truth.
- `game.state` is the whole state on the host page. Read it, do not change it.
- `onError` gets what cannot be a refusal: a bug in a rule (the player hears `error`), a publish that keeps failing (`failed`), a state over 64 KiB.
- Do not also call `client.setState` yourself: `runGame` owns `public_state`, `host_state` and `player_states`. `lifecycle` calls from the scaffold's Start and New game buttons are fine.

## What runGame does

- One queue for actions, the host's own moves, commands, timers and snapshot syncs; each step reads the latest snapshot.
- `host_state` holds `{me: 1, state, rng, seq, token, seats, settings, timers, effects}`: the whole state plus what the runtime needs. The public part therefore counts about twice against the 64 KiB limit; keep large fixed content in data.json (`ctx.gameData`), which is not stored.
- On `version_conflict`, `invalid_request` (a seat left between reading and writing) or an unsure write (`disconnected`, `not_connected`, `request_timeout`, `closed`) it waits for a newer snapshot and runs the step again on it, up to three times. Each write carries its own `token`: if an earlier write of the step landed after all, that one counts (its refusal, its effects) and nothing is applied twice. The scaffold's `room.js` still shows the client's `error` event for these codes; the `quiz-regels` template clears them on the host page.
- A reloaded host page continues from `host_state`: same state, generator, timers and unfinished effects; overdue timers fire at once. That also holds when `runGame` starts after the first snapshot.
- Timers run on the host's clock with `setTimeout`, re-armed after each write. While the host tab is closed, reloading or in the background they wait (countdowns on the phones keep going) and fire late. Actions queued in a host tab that reloads are lost; the player sends them again.

## Tests

The scaffold of `quiz-regels` writes a copy of the SDK to `types/mini-engine.js` (ignored by `me game upload`), so tests import `testGame` from there:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { testGame } from '../types/mini-engine.js';
import rules from '../assets/logic.js';

test('closest to 2/3 of the mean wins the round', () => {
  const game = testGame(rules, { players: ['dani', 'sander'], settings: { rounds: 3 }, seed: 1 });
  game.start();
  game.act('dani', 'pick', { value: 20 });
  assert.throws(() => game.act('dani', 'pick', { value: 0 }), { reason: 'bad_pick' });
  assert.deepEqual(game.view('sander'), { public_state: { phase: 'choosing', round: 1, deadline: 60_000, submitted: { dani: true }, scores: { dani: 0, sander: 0 }, last: null }, private_state: null });
  game.act('sander', 'pick', { value: 40 });
  assert.deepEqual(game.state?.last?.winners, ['dani']);
  game.command('next');
  game.advance(60_000);   // nobody picks: the timer reveals on a fake clock
  assert.equal(game.state?.phase, 'revealed');
});
```

`testGame(def, {players, hostPlayerId, settings, gameData, set, seed, now, strict})` returns `{status, state, now, players, timers, awards, start(), act(seat, name, data), command(name, data), advance(ms, {away?}), join(player), leave(seat), changeSettings(settings), view(seat | null), update()}`. `act` and `command` throw the `GameRejection` (or the rule's own exception, so a test shows the bug); a hook's exception is thrown by the call that ran it, after its seat or timer was settled. `view(seat)` is `{public_state, private_state}` as that seat receives it, `view(null)` the shared screen. `advance(ms)` fires each timer at its own due time; `advance(ms, {away: true})` plays a host that was away: the clock jumps first, then overdue timers fire with `ctx.now` at the end time, as with `runGame`. With `strict` (the default) `Math.random()`, `Date.now()`, `Date()`, `new Date()` without arguments and `performance.now()` throw inside rules and views, and every published state must be JSON within 64 KiB.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| `Math.random()`, `Date.now()`, `fetch`, DOM in a rule | `ctx.random()`, `ctx.now`, `ctx.gameData`; DOM belongs in app.js. `testGame` throws on the first two. |
| `try { … ctx.reject(…) … } catch {}` in a rule | The catch swallows the refusal and the move counts. Check, then reject; never catch around it. |
| A game with `runGame` on a server older than Mini Engine 0.10 | That server serves an older SDK without `runGame`; the pages fail to load. `me game upload` and `me doctor` warn. |
| `ctx.reject(…)` without `return`, then using the narrowed value | Write `return ctx.reject(…)`. |
| `import { defineGame } from '/sdk/mini-engine.js'` in logic.js | Node tests cannot load that path. Export the plain object with a `@type {GameDefinition<…>}`; `runGame` and `testGame` check it. |
| Calling `client.setState` next to `runGame` | `runGame` overwrites it on its next write. Put the change in a rule or a command. |
