# SDK API for game pages

Game pages import the bundle the engine serves: `import { … } from '/sdk/mini-engine.js'`. The full typed surface is the single file `types/mini-engine.d.ts` (copied into every scaffolded game). When in doubt, read that file — it is the contract. Mini Engine and `me dev` also serve it at `/sdk/mini-engine.d.ts`. The routes and WebSocket messages underneath are documented at https://docs.miniengine.nl/api/overzicht.html and in the public API reference PDF (https://docs.miniengine.nl/downloads/MiniEngine-API-v0.6.pdf).

## Session → client

```js
import { MiniEngine, loadSession } from '/sdk/mini-engine.js';
const role = /** @type {import('/sdk/mini-engine.js').Role} */ (document.body.dataset.role); // 'host' | 'player' | 'display'
const code = new URLSearchParams(location.search).get('room') || '';
const session = loadSession(code, role);          // null when the page was not opened through the room launcher
const client = new MiniEngine(session).connect(); // after the null check
```

`/home` and the room shell save credentials as `sessionStorage['mini-engine:CODE:ROLE']` (`{code, token, role, player_id?, display_token?}`); the game iframe gets only `?room=CODE`. Never put tokens in query strings or logs.

## `MiniEngine<PublicState, Settings, PrivateState>`

| Member | Who | Notes |
| --- | --- | --- |
| `connect()` / `resume()` | all | Returns the client. Reconnects with backoff (also after `auth_timeout` from a slow page), at once when the page comes back into view; `connected` turns true only after the first snapshot. |
| `room` | all | Latest snapshot (`null` before the first one). |
| `on(event, fn)` / `once(event, fn)` | all | Returns an unsubscribe function. Events: `snapshot` (room), `action` (host only: `{player_id, name, data}`), `status` (`connecting/connected/reconnecting/disconnected`), `error` (`MiniEngineError`), `closed` (terminal reason), `throttled` (`{dropped}`: realtime messages the engine dropped), `achievement` (`{player_id, achievement: {id, title, description}}`, first time only, to everyone), `timer` (0.10+, host only: `{id, deadline, data}`; at least once, once per client, confirmed by the SDK itself), `sealed` (0.11+, host only: `{id, started_at, reason, data, entries, players, missing}` when an envelope opened; the same at-least-once rules), `attention` (0.11+: `{awake, by: 'game' \| 'player'}` when this screen woke up or went to rest). |
| `waitForSnapshot(predicate?, {timeout?, signal?})` | all | Resolves with a matching current/future snapshot. |
| `ready(ready = true)` | players | Lobby only (`room_started` otherwise). A host without a seat (`moderator`, `tv`) has no readiness. A host who plays along does not need it: its seat counts as ready (`ready()` from it only changes the flag). |
| `action(name, data = {}, {actionId?})` | **players only** in custom games | The host gets `forbidden`, also when it plays along: it applies its own moves with `setState`. Name: 1–64 of `A-Za-z0-9_.-`; data: JSON ≤ 8 KiB. Fails with `host_offline` if the host tab is not connected. Ack = queued at host. |
| `setState({expected_version, public_state, host_state?, player_states?})` | host | Replaces all state. Omitted `host_state` → `null`, omitted `player_states` → `{}`. ≤ 64 KiB total. Unknown player ids are rejected. |
| `lifecycle('running' / 'finished' / 'lobby')` | host | Only `lobby→running→finished→lobby`; `running` needs every player ready except the host's own seat (`players_not_ready`); `lobby` wipes state. |
| `setSettings(settings)` | host | Whole object, schema-validated, uses the current version. |
| `configure({display_enabled?, allow_late_join?})` | host, lobby | Host mode cannot change. |
| `award(playerId, achievementId)` | host | 0.5+. Grants a declared achievement; see "Achievements" below. Ack also when the player already had it. |
| `realtime.emit(channel, data = null, {to?, echo?})` | all | 0.5+. Fire-and-forget event; returns `false` when not connected (dropped, never queued). `to`: `'all'` (default), `'host'`, `'players'`, `'display'` or ≤ 16 player ids. The sender does not get its own event unless `echo: true`. |
| `realtime.on(channel \| '*', fn)` | all | `fn(data, from, ts, channel)`; `from` = `{role, player_id}` and `ts` (server receive time, ms) are set by the engine. Returns unsubscribe. |
| `realtime.set(key, value)` | all | This connection's latest-wins value; `null` deletes. Coalesced per key, sent at most every 33 ms (`new MiniEngine({..., realtime: {setInterval}})`). Does nothing while not connected. |
| `realtime.value(from, key)` | all | Current value from `'host'`, `'display'`, a player id or a `from` object; `undefined` if none. |
| `realtime.onValue(key \| '*', fn)` | all | `fn(value, from, ts, key)`; `value` is `null` when deleted, when its player left, or after a reset. Fires for current values after (re)connecting. Your own `set()` also fires your own handlers immediately (local echo, `ts` = this device's clock): skip `from.player_id === myId` when you only draw others, or a render that calls `set()` loops. |
| `realtime.reset()` | host | Clears every value in the room; values the host sets afterwards are kept. |
| `timers.set(id, ms, data = null)` | host | 0.10+. (Re)arms a room timer that runs out `ms` after the engine gets it (1 s – 7 days); the same id replaces it. Never bumps the version. See "Timers" below. |
| `timers.clear(id)` | host | 0.10+. Removes a timer, running or fired; unknown ids still ack. |
| `timers.get(id)` / `timers.remaining(id)` | all | 0.10+. The timer from `room.timers`; ms left on the server clock (0 once it ran out, `undefined` without that timer). |
| `sealed.start(id, {players?, ms?, data?, reveal?, once?, key?, max_bytes?})` | host | 0.11+. Starts sealed envelope `id` (again: empties it). Never bumps the version. See "Sealed envelopes" below. |
| `sealed.submit(id, value)` | seats it names | 0.11+. Hands in any JSON but `null`, ≤ `max_bytes` (the seat's own share) and 64 levels deep, straight to the server (the host's own seat too); replace it until it opens, unless `once`. The last one opens it. |
| `sealed.reveal(id)` / `sealed.clear(id)` | host | 0.11+. Open now with what is in it / remove it. Both ack again for an open or unknown envelope. The engine never drops an open envelope by itself: clear what the game handled. |
| `sealed.get(id)` / `sealed.mine(id)` / `sealed.remaining(id)` | all | 0.11+. The envelope from `room.sealed`; your own submission; ms to its deadline on the server clock. |
| `attention(awake = true)` / `awake` | all | 0.11+. Let this screen rest while it waits (`false`) or wake it; see "Resting screens" below. Acts only on a change, so call it on every snapshot. `awake` is false while it rests and the player is not looking along. |
| `clock.now()` / `clock.remaining(deadline)` | all | 0.10+. Server time on this device (ms since the epoch); `Date.now()` until measured. `clock.offset`, `clock.rtt` (error ≤ `rtt / 2`), `clock.synced`. Measuring starts on first use or when a snapshot carries a timer. Kept on the monotonic clock; a jump over a second between the device's clocks (sleep) follows the wall clock and measures again at once. |
| `close()` | all | Stops reconnecting; call on `pagehide`, `resume()` on `pageshow` (scaffold does this). |

Outstanding requests reject on disconnect or timeout (`request_timeout`, `disconnected`). The SDK **never replays** a command; after an uncertain failure, look at the latest snapshot (`client.room`) before acting again.

## Rules as a definition: `defineGame`, `runGame`, `testGame` (SDK 0.8+, served by Mini Engine 0.10+)

Pure rules in one object, the host loop from the SDK. Full guide: `references/define-game.md`; worked example: the `quiz-regels` template.

| Export | Notes |
| --- | --- |
| `defineGame(def)` | Checks `{gameData?, setup, actions?, commands?, view, on?}` (`view.public` required) and returns it. `runGame` and `testGame` call it themselves, so `assets/logic.js` can export the plain object (typed `@type {GameDefinition<State, Settings, Data>}`) without importing the SDK. |
| `runGame(client, def, {onError?, loadGameData?, now?})` | On the host page the referee: queue, rules, `setState` with `expected_version` (retried on `version_conflict`), `public_state`/`host_state`/`player_states` from `view`, timers, `award`/`finish` after the write (again after a reload while running), resume after reload. A write that landed after an unsure failure is recognised by its token and never repeated. Returns `{act(name, data), command(name, data), submit(id, value), onReject(fn), state (a frozen copy), privateState(), stop()}` on every page. |
| `testGame(def, {players?, hostPlayerId?, settings?, gameData?, set?, seed?, now?, strict?})` | Tests only: from the test entry (`@casb02/mini-engine-sdk/test`, in a scaffold `../types/mini-engine-test.js`), never from `/sdk/mini-engine.js` (SDK 0.9+). The same steps without network: `start()`, `act(seat, name, data)`, `command(name, data)`, `submit(seat, id, value)`, `reveal(id)`, `advance(ms, {away?})`, `join`, `leave`, `changeSettings`, `view(seat \| null)`, `update()`, `sealed`; refusals throw a `GameRejection`, envelope refusals a `MiniEngineError` with the engine's code. |
| `GameRejection` | `{reason, action, details}`; from `ctx.reject(reason, details?)`. Players hear it on the realtime channel `me:reject`, sent by the host to that seat only. |

A rule is `(state, data, ctx) => void | nextState` on a JSON draft. `ctx`: `actor`, `players`, `hostPlayerId`, `settings`, `gameData`, `set`, `now`, `random()`, `shuffle(list)`, `reject(reason, details?)`, `timer(id, ms, data?)`, `clearTimer(id)`, `seal(id, options?)`, `reveal(id)` (0.11+: envelopes, settled in `on.sealed`), `award(playerId, achievementId)`, `finish()`. Never `Math.random()`, `Date.now()` or `new Date()` in rules, and never `try`/`catch` around `ctx.reject`. Rule and hook exceptions go to `onError`; the player hears `error`.

## Realtime (0.5+)

Events and values are never stored, versioned or put in a snapshot, and they can be lost under load (a slow receiver skips them; since 0.11 it then gets all current values again, lost events stay lost). They have no order relative to snapshots and acks: sort by `ts` when order matters. Names (`channel`, `key`): 1–64 of `A-Za-z0-9_.:-`; `data`/`value`: JSON ≤ 2 KiB. An invalid message gives an `error` event (`invalid_request`); the socket stays open. Per connection 60 realtime messages/s, bursts of 120, apart from the command budget; over it messages are dropped and `throttled` reports the count at most once per 5 s. Values: ≤ 64 keys per sender, ≤ 256 KiB per room. A player's values vanish when they leave; all values vanish when the room closes or the server restarts.

## Resting screens (0.11+)

`client.attention(false)` lets a screen rest while there is nothing to do, such as someone else's turn; `client.attention()` wakes it. The room page dims the game and lets a player's phone lock (it releases its wake lock); a tap looks along (`attention` event with `by: 'player'`) until the page goes out of view; the game waking it lights the page and vibrates briefly when it is in view. The server sends a resting connection no `rt.value`, `rt.reset` or `rt.event` to `'all'`/`'players'`; snapshots, presence, `timer.fired`, achievements, its own `echo: true` events and events addressed to it (`to: [id]`, `'host'`, `'display'`) keep coming. On waking the SDK flushes waiting `realtime.set()` values and the engine sends the current `rt.values` before its ack: `onValue` hears every key again, no older value follows, and addressed events that were underway still arrive. A rest within 250 ms of waking begins when that time is up. The SDK repeats it on every new connection. The host never rests on the server (it referees); host pages and the display only dim and keep the screen on. Nobody else sees that a screen rests. Only call it from a seat (`room.you.player_id`): never rest the TV or the display. A page with its own wake lock releases it while `client.awake` is false and asks again on `attention`. The `attention` event says `awake: false` only once the engine confirmed the rest; an older engine never does, and nothing rests there.

## Timers (0.10+)

The server keeps the deadline, so every screen counts down to the same moment and time runs out even when the host tab stalls or reloads. `room.timers` (every role) is `{[id]: {deadline, data, fired}}`, absent when the room has none; `deadline` is server time, so compare it with `client.clock.now()`, never `Date.now()`. When it runs out the server sets `fired: true` (the timer stays until the host clears or replaces it, or a new lobby) and then sends the host `timer.fired`, again after the first snapshot of every new host connection until the host confirms it (also after a frozen tab or an engine restart). The SDK confirms it by itself and fires the `timer` event once per client per id and deadline; after a reload it can come again, so make the step idempotent. Ids: 1–64 of `A-Za-z0-9_.:-`; `ms`: 1 s – 7 days; `data`: JSON ≤ 256 bytes, public to every role; ≤ 16 timers per room including fired ones (a new id pushes out the confirmed fired timer that ran out first, never an unconfirmed one, else `timer_limit`). Players, the display and server-runtime rooms get `forbidden`. `lifecycle('lobby')` clears all timers; `realtime.reset()` does not. A running timer keeps the room alive until 12 h after its deadline, but at most 72 h after the room's last activity (a command or a connected page). Recipe: `host-runtime-patterns.md` §8.

## Sealed envelopes (0.11+)

For answers nobody may see before everyone handed in (bluffs, votes, guesses), also not a host who plays along: an action goes to the host, an envelope does not. The host starts it, the seats it names hand in straight to the server, and until it opens every role sees only who handed in. `room.sealed` (every role, absent when the room has none) is `{[id]: {status, players, submitted, max_bytes, deadline, reveal, once, data, key, started_at, revealed_at, reason, mine?, entries?}}`: `status` is `sealed` or `revealed`, `mine` your own submission, `entries` every submission by seat once it is open: for the host, and for every role with `reveal: 'all'`. It opens when the last named seat hands in (`reason: 'complete'`), at its deadline (`'deadline'`, server clock) or with `sealed.reveal` (`'host'`). Then the host gets `sealed.revealed` after that snapshot, at least once until confirmed, like `timer.fired`; the SDK confirms it and fires `sealed` once per client with the entries. A seat that leaves while it is sealed drops out (and may complete it); a late joiner is not in it. `key` makes a start safe to repeat: the same id and key again changes nothing.

Limits: ids 1–64 of `A-Za-z0-9_.:-`; `data` ≤ 256 bytes and 64 levels deep, public. All submissions of a room share 64 KiB, but every seat gets its own share at the start: `max_bytes` = 8192 (or the `max_bytes` asked for), or what is left divided over the seats when that is less; an envelope holds all its shares, sealed or open, until it is cleared (never only what was handed in: the `max_bytes` every role sees of a next envelope would tell how long the submissions in an open one are). With the default 8192 and 8 or more seats, one sealed envelope holds the whole room: for two at once ask less, such as `max_bytes: 2048` for the bluffs and `max_bytes: 64` for the votes. A start with less than 64 bytes per seat left fails with `sealed_too_large`; a submission over the seat's share too, whatever the others wrote. Submissions are ≤ 64 levels deep; ≤ 20 attempts per seat per envelope, refused ones included (`rate_limit`). ≤ 8 envelopes per room (`sealed_limit`). **The engine never drops an open envelope by itself**, also not one the SDK confirmed: clear what the game handled with `sealed.clear(id)`, or it keeps its share and its place. Errors: `sealed_not_found`, `sealed_closed` (already open), `sealed_submitted` (`once`), `forbidden` (not the host, not a named seat, the display, or a server runtime, also for `sealed.ack`). `lifecycle('lobby')` clears them; they survive an engine restart. A client that names no `features` gets a snapshot for every change, so it sees *that* someone replaced a submission (not what); the SDK names `dedupe`, so it gets nothing then. Show on every screen when a host who plays along opened an envelope early (`reason: 'host'`), started it again (a new `started_at`) or removed players. Recipe: `host-runtime-patterns.md` §8b; with `runGame`: `ctx.seal` in `define-game.md`.

## Snapshot (`room`)

`code`, `game_id`, `status` (`lobby`/`running`/`finished`), `version`, `round_id`, `max_players`, `host_connected`, `players[]` (`{id, name, connected, ready, account_id?}` — a moderator is not in this list, a host who plays along is; `account_id` is `null` for guests), `host_player_id` (0.5.1+: the creator's seat when they play along, otherwise `null`; every role receives it), `settings`, `config` (`{host_mode, display_enabled, allow_late_join}`), `runtime`, `set` (0.5+: `{id, kind, title}` of the player-made set the room plays with, or `null`), `public_state`, `timers` (0.10+, only when the room has timers: see above), `sealed` (0.11+, only when the room has envelopes: see above), `you` (`{role, player_id}`; `player_id` is `null` for a moderator and the display, and equals `host_player_id` for a host who plays along). Host only: `host_state`, `player_states`. Player: `private_state` (own entry of `player_states`, or `null`).

Presence, joins, readiness, timers and envelopes produce snapshots **without** a version bump: never drop a snapshot because its version is unchanged. Since Mini Engine 0.10 presence and readiness arrive as a small `presence` frame, and a change your role only sees as a new `version` (the host updated another player's private state) as a `version` frame; the SDK merges both into `client.room` and fires `snapshot` as usual. A snapshot identical to `client.room` is not sent at all, also not before the ack of your own command (a player action in a browser-host game, `ready(true)` when already ready): wait for a state with `waitForSnapshot(predicate)`, never for "the next snapshot".

Treat `client.room` and the room a `snapshot` handler receives as read-only. After a small frame the SDK shares the unchanged parts (`public_state`, `private_state`, `settings`, `config`, `you`, unchanged `players` entries) with the previous room, so two events can hold the same objects and an in-place change leaks into the next room. Copy before you sort, reverse or splice: `[...room.players].sort(…)`, never `room.players.sort(…)`.

## HTTP helpers useful in games

```js
import { ApiClient, saveSession, removeSession, http } from '/sdk/mini-engine.js';
const api = new ApiClient();                       // same origin
await api.gameData(code, hostToken);               // private data.json, or the room's set (host token)
await api.displayToken(code, hostToken);           // rotate → { token } for /room/CODE/display#TOKEN
await api.roomInfo(code);                          // public: status, counts, config
await api.getRoom(code, roomToken);                // the snapshot for that token's role
```

Seat management has no `ApiClient` method; use `http` (it adds the bearer and throws `MiniEngineError`):

| Route | Token | Effect |
| --- | --- | --- |
| `POST /api/v1/rooms/CODE/leave` | player | Gives up the seat; 204, empty body. |
| `DELETE /api/v1/rooms/CODE/players/PLAYER_ID` | host | Kicks a player and revokes their token; 204. |
| `DELETE /api/v1/rooms/CODE` | host | Deletes the room for everyone; 204. |
| `GET /api/v1/rooms/CODE/game-data` | host (others get 403) | `data.json`, or the room's set when it has one — what `api.gameData` calls. |
| `POST /api/v1/rooms/CODE/achievements` | host | 0.5+. Body `{player_id, achievement_id}`; answers `{player_id, achievement, already_earned}`. Same rules as `client.award`. |

```js
await http(`/api/v1/rooms/${code}/leave`, { method: 'POST', token: session.token }); // resolves to null on 204
```

`gameData` returns whatever JSON is in `data.json`, untyped: validate its shape once after loading. When the room was created with a set (`room.set` is not `null`), it returns that set's content instead, in the shape of the set kind's schema.

## Achievements (0.5+)

`client.award(playerId, achievementId)` (host) is refused unless: the room is a browser-host room (`forbidden` otherwise) that is `running` or `finished` (`game_not_running`); the player is in `room.players` (`player_not_found`) and has an account (`not_eligible`); the id is declared in the release the room is pinned to (`achievement_unknown`); the room was created by a logged-in host and the player's account is not that host's account (`not_eligible`), except on the host's own seat when it plays along (0.5.1+) and in `tv` rooms, where the TV is a device (0.5.2+); and the room has awarded fewer than 30 in the last minute (`rate_limit`). The engine takes the account from its own seat record. Awarding twice changes nothing and still acks; the `achievement` event goes out only the first time. These awards are stored as `source: "game"` and shown apart from server-verified ones.

## Account routes (0.5+)

These need the account token (`new ApiClient({accountToken})`), which game pages normally do not have; players manage sets at `/home/sets`. `api.achievements(token?)` → `{achievements: [{game_id, game_title, id, title, description, source, awarded_at}]}`, newest first. Sets: `listSets({game_id?, kind?})` (without content), `getSet(id)`, `createSet({game_id, kind, title, data})`, `updateSet(id, {title, data})`, `deleteSet(id)`; title 1–80 characters, data ≤ 64 KiB, ≤ 50 sets per account. `createRoom({game_id, set_id})` plays a room with one of the account's sets.

Images for image fields (engine 0.8+, same account token):

| Method | Route | Result |
| --- | --- | --- |
| `uploadMedia(file, {contentType?})` | `POST /api/v1/accounts/media` | `file`: `Blob`, `ArrayBuffer` or `Uint8Array`, sent as the raw body (no multipart, no JSON) with `contentType` or the Blob's type. → `{media, used_bytes, limit_bytes}`. |
| `listMedia()` | `GET /api/v1/accounts/media` | `{media: MediaItem[], used_bytes, limit_bytes, request}`, newest first. `request`: the latest `MediaRequest` or `null` (engine 0.8.1+). |
| `requestMediaSpace({message?})` | `POST /api/v1/accounts/media/requests` | Engine 0.8.1+ (older: 404). Asks the admins for space; `message` ≤ 500 characters (else 400 `invalid_request`). → `{request}`. Once per 7 days, sooner 429 `media_request_wait`. |
| `deleteMedia(id)` | `DELETE /api/v1/accounts/media/{id}` | `null`. 409 `media_in_use` while a set of the account uses it. |

`MediaItem` = `{id, url, content_type, width, height, size, created_at}`. `url` (`/media/<id>`) is the value for the image field and a public, same-origin `<img src>`. `limit_bytes` is this account's space and may be 0 (engine 0.8.1+: admins 1 GiB, accounts with a working dev key 250 MiB, others nothing, unless an admin chose an amount). `MediaRequest` = `{id, status: 'pending' | 'granted' | 'rejected', message, requested_at, next_request_at, decided_at, granted_mb}` (seconds since 1970; `decided_at`, `granted_mb` `null` until decided). Limits: `manifest-and-settings.md`, "Image fields".

## Errors

Every failure is a `MiniEngineError` with `.code` (and `.status` for HTTP). Codes you will meet: `host_offline`, `version_conflict`, `players_not_ready`, `invalid_transition`, `room_started`, `state_too_large`, `rate_limit` (60 commands/s for players and displays, 240 for the host; realtime has its own budget), `not_connected`, `request_timeout`, `disconnected`, `forbidden`, `invalid_request`. Since 0.5 also `not_eligible`, `achievement_unknown`, `game_not_running`, `player_not_found` (awards) and `set_not_found`, `quota_sets`, `set_too_large`, `release_changed` (sets). Since 0.8 `media_too_large`, `media_unsupported`, `media_invalid`, `quota_media`, `media_in_use`, `media_not_found` (images) and `quota_set_media` (a set with too many or too large images); since 0.8.1 `media_request_wait` (asked for space within 7 days). Terminal `closed` reasons: `session_revoked`, `room_deleted`, `room_expired` (12 h idle), `session_replaced` (same seat opened elsewhere).

## Types in plain JavaScript

```js
/** @import { Snapshot } from '/sdk/mini-engine.js' */
/** @typedef {{ rounds: number }} Settings */
/** @typedef {{ phase?: 'choosing' | 'revealed', scores?: Record<string, number> }} PublicState */
/** @type {MiniEngine<PublicState, Settings, { pick?: number } | null>} */
const client = new MiniEngine(session);
```

The scaffold's `jsconfig.json` maps `/sdk/mini-engine.js` to the declarations with `checkJs` and `strict`; `npx -p typescript tsc -p jsconfig.json` checks the game. Keep these typedefs equal to what the host publishes.
