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
| `on.sealed(state, envelope, ctx)` | An envelope from `ctx.seal` opened (engine 0.11+). | `envelope` is `{id, data, reason, entries, players, missing}`; `reason: 'failed'` (with `error`, the engine's code) when the engine refused the start for good. Once per envelope, also after a host reload; see "Sealed envelopes" below. |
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
| `timer(id, ms, data?)` / `clearTimer(id)` | Starts or restarts timer `id`; returns the due time, to publish as a deadline. Timers live in `host_state`, so `data` nests at most 61 levels. |
| `award(playerId, achievementId)` | After the step is published; guests are skipped, `not_eligible` and `rate_limit` are ignored. Stored in `host_state`, so it runs again after a lost connection or a host reload while the room runs (the engine ignores a repeat). |
| `finish()` | `lifecycle('finished')` after the step is published; stored like `award`, so a reloaded host still finishes a room that kept running. |
| `seal(id, {players?, ms?, data?, reveal?, once?, max_bytes?})` / `reveal(id)` | Engine 0.11+. Starts sealed envelope `id` after the step is published (sealing an id again starts it over, empty), or opens it early. The game waits for it in `host_state` until `on.sealed` ran. Bad options throw a `TypeError` in the rule, also `players` naming a seat that is not in `ctx.players`. |

## Sealed envelopes (engine 0.11+)

An action goes to the host, and with `playing` the host is a player: a bluff, a vote or a guess sent with `game.act` can be read by the host before the others answered. An envelope does not pass the host. The rule asks for it with `ctx.seal`, every seat hands in with `game.submit` (straight to the server, the host's own seat too), the server shows everyone only who handed in, and when the last seat handed in, the deadline passed or a rule called `ctx.reveal`, `on.sealed` gets every submission at once.

```js
/** @type {GameDefinition<State, Settings>} */
export default {
  setup: ctx => { ctx.seal('bluf', { ms: 90_000 }); return { phase: 'write', answers: [], scores: {} }; },
  commands: { stop: (state, _data, ctx) => ctx.reveal(state.phase === 'write' ? 'bluf' : 'vote') },
  on: {
    sealed(state, envelope, ctx) {
      if (envelope.id === 'bluf') {
        // Shuffled and without names: the seats see only the texts.
        state.answers = ctx.shuffle(Object.entries(envelope.entries).map(([by, text]) => ({ by, text: String(text).slice(0, 120) })));
        state.phase = 'vote';
        if (state.answers.length) ctx.seal('vote', { reveal: 'all', once: true, players: Object.keys(envelope.entries) });
        else ctx.finish();
      } else {
        for (const [voter, index] of Object.entries(envelope.entries)) {
          const answer = state.answers[Number(index)];
          if (answer && answer.by !== voter) state.scores[answer.by] = (state.scores[answer.by] ?? 0) + 1;
        }
        ctx.finish();
      }
    },
  },
  view: { public: state => ({ phase: state.phase, answers: state.answers.map(answer => answer.text), scores: state.scores }) },
};
// app.js, every page with a seat: game.submit('bluf', text), game.submit('vote', index)
// Who handed in, on every page: client.sealed.get('bluf')?.submitted; your own: client.sealed.mine('bluf')
```

- **Options**: `players` (seat ids; default every seat at the start), `ms` (opens by itself on the server clock, 1 s – 7 days), `data` (≤ 256 bytes and 60 levels deep, since it waits in `host_state`; public), `reveal` (`'host'`, the default: only the host gets the submissions and the views decide what the seats see; `'all'`: every role gets them at the same moment, for votes everyone may see), `once` (a seat cannot replace its submission), `max_bytes` (a smaller share per seat, 1–8192, which leaves room for other envelopes). Every seat gets its own share of the room's 64 KiB at the start: `room.sealed[id].max_bytes`. With 8 seats or more and the default share of 8192 bytes, one sealed envelope holds the whole room: a second can only start once the first opened and was cleared. Need two at once? Ask for less with `max_bytes`, such as `{ max_bytes: 2048 }` and `{ max_bytes: 64 }`. A seat that leaves no longer counts; a late joiner is not in an envelope that already runs.
- **Validate submissions in `on.sealed`** like action data: any JSON up to `max_bytes` and 64 levels deep arrives (`null` never). Cut texts, check numbers, ignore what does not fit.
- **It never waits forever.** A seat that leaves drops out; when every seat it named left before it even started, it opens with nothing (`reason: 'complete'`, no entries). When the engine refuses the start for good (`sealed_limit`: 8 envelopes already; `sealed_too_large`: no share left; a server before Mini Engine 0.11), `onError` hears it and `on.sealed` gets `reason: 'failed'` with `error`, nobody handed in and `missing` lists the seats. `testGame` does the same.
- **The runtime clears what it handled.** The engine keeps an open envelope, with its submissions, until it is cleared: it never drops one by itself. `runGame` clears an envelope it started as soon as `on.sealed` handled it and that write landed, so publish in your views what the seats should keep seeing (with `reveal: 'all'` the entries are in the snapshot only until then). Keys starting with `me:` are the runtime's.
- **Nobody sees early, the host page neither.** Until it opens, every page sees only `submitted` (and its own `mine`). After it opens the host page has every submission with its author: a host who plays along and opens the devtools can still see who wrote what. For a game where that matters, also offer `tv`.
- `on.sealed` runs from the snapshot, not from the event: a host page that reloads between the opening and its write still runs it, once. Seats get the submissions through your views (with `reveal: 'all'` also in `client.room.sealed[id].entries`).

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
- `game.submit(id, value)` hands in for an envelope from `ctx.seal`, on any page with a seat (the host's own too); it resolves when the server has it and rejects with the engine's code (`sealed_closed`, `sealed_submitted`, …). Never send a secret answer with `game.act` when the host may play along.
- `game.state` is the whole state on the host page. Read it, do not change it.
- `onError` gets what cannot be a refusal: a bug in a rule (the player hears `error`), a publish that keeps failing (`failed`), a state over 64 KiB., or a state, view or timer data nested deeper than the engine takes it (a state 63 levels, a view 64, timer data 61: `host_state` holds them one and three levels down).
- Do not also call `client.setState` yourself: `runGame` owns `public_state`, `host_state` and `player_states`. `lifecycle` calls from the scaffold's Start and New game buttons are fine.

## What runGame does

- One queue for actions, the host's own moves, commands, timers and snapshot syncs; each step reads the latest snapshot.
- `host_state` holds `{me: 1, state, rng, seq, token, seats, settings, timers, effects}`, plus `sealed` while the game waits for an envelope: the whole state plus what the runtime needs. The public part therefore counts about twice against the 64 KiB limit; keep large fixed content in data.json (`ctx.gameData`), which is not stored.
- On `version_conflict`, `invalid_request` (a seat left between reading and writing) or an unsure write (`disconnected`, `not_connected`, `request_timeout`, `closed`) it waits for a newer snapshot and runs the step again on it, up to three times. Each write carries its own `token`: if an earlier write of the step landed after all, that one counts (its refusal, its effects) and nothing is applied twice. The scaffold's `room.js` still shows the client's `error` event for these codes; the `quiz-regels` template clears them on the host page.
- A reloaded host page continues from `host_state`: same state, generator, timers and unfinished effects; overdue timers fire at once. That also holds when `runGame` starts after the first snapshot.
- Envelopes: after each write the runtime starts what `host_state.sealed` asks for with `client.sealed.start` and a `key`, so a repeat after a reload changes nothing on the server, and opens what `ctx.reveal` asked for once the start landed. When the snapshot shows the envelope open, the next step runs `on.sealed` and stops waiting for it; once that write landed, the runtime clears the envelope with `client.sealed.clear`. A start refused for good is settled as `failed`. The SDK confirms `sealed.revealed` by itself. On a server older than Mini Engine 0.11 the start fails and `onError` hears it.
- Timers run on the host's clock with `setTimeout`, re-armed after each write. While the host tab is closed, reloading or in the background they wait (countdowns on the phones keep going) and fire late. Actions queued in a host tab that reloads are lost; the player sends them again.

## Tests

`testGame` is not in the bundle the engine serves (`/sdk/mini-engine.js`); it is in the SDK's test entry (`@casb02/mini-engine-sdk/test`, since SDK 0.9). The scaffold of `quiz-regels` writes a copy of both to `types/` (`mini-engine.js`, and `mini-engine-test.js`, which imports it; ignored by `me game upload`), so tests import `testGame` from the test entry:

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { testGame } from '../types/mini-engine-test.js';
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

`testGame(def, {players, hostPlayerId, settings, gameData, set, seed, now, strict})` returns `{status, state, now, players, timers, awards, sealed, start(), act(seat, name, data), command(name, data), submit(seat, id, value), reveal(id), advance(ms, {away?}), join(player), leave(seat), changeSettings(settings), view(seat | null), update()}`. Envelopes behave as on the engine: `submit` throws a `MiniEngineError` with the engine's code (`sealed_not_found`, `forbidden`, `sealed_closed`, `sealed_submitted`, `invalid_request`, `rate_limit`, `sealed_too_large`; every attempt counts against the 20, refused ones too), the last seat to hand in opens it and `on.sealed` runs, after which the envelope is cleared as runGame does, a start the engine would refuse settles as `failed`, `advance` opens an envelope at its deadline (in time order with the timers), `leave` drops the seat from a sealed envelope, `sealed` is what the host page sees and `view(seat).sealed` what that seat sees (for `hostPlayerId` the host page's side). `act` and `command` throw the `GameRejection` (or the rule's own exception, so a test shows the bug); a hook's exception is thrown by the call that ran it, after its seat or timer was settled. `view(seat)` is `{public_state, private_state}` as that seat receives it, `view(null)` the shared screen. `advance(ms)` fires each timer at its own due time; `advance(ms, {away: true})` plays a host that was away: the clock jumps first, then overdue timers fire with `ctx.now` at the end time, as with `runGame`. With `strict` (the default) `Math.random()`, `Date.now()`, `Date()`, `new Date()` without arguments and `performance.now()` throw inside rules and views, and every published state must be JSON within 64 KiB.

## Common mistakes

| Mistake | Fix |
| --- | --- |
| `Math.random()`, `Date.now()`, `fetch`, DOM in a rule | `ctx.random()`, `ctx.now`, `ctx.gameData`; DOM belongs in app.js. `testGame` throws on the first two. |
| `try { … ctx.reject(…) … } catch {}` in a rule | The catch swallows the refusal and the move counts. Check, then reject; never catch around it. |
| A game with `runGame` on a server older than Mini Engine 0.10 | That server serves an older SDK without `runGame`; the pages fail to load. `me game upload` and `me doctor` warn. |
| `ctx.reject(…)` without `return`, then using the narrowed value | Write `return ctx.reject(…)`. |
| `import { defineGame } from '/sdk/mini-engine.js'` in logic.js | Node tests cannot load that path. Export the plain object with a `@type {GameDefinition<…>}`; `runGame` and `testGame` check it. |
| Calling `client.setState` next to `runGame` | `runGame` overwrites it on its next write. Put the change in a rule or a command. |
| Bluffs, votes or guesses as actions (`game.act`) in a game the host may play along | `ctx.seal` in the rule, `game.submit` on the pages, the result in `on.sealed`: nobody, the host included, sees a submission early. |
| Showing `envelope.entries` as is in `view.public` | That names the authors. Publish what the game needs: shuffled texts, a tally. |
