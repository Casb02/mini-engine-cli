import { bad, conflict, EngineError, forbidden } from './errors.mjs';
import { jsonBytes, stringify } from './json.mjs';
import { hasControl } from './schema.mjs';

// Sealed envelopes, as the engine keeps them since 0.11 (src/sealed.rs): answers the server holds until every seat handed one
// in. The host of a browser-host game starts an envelope; each seat it names submits once (or replaces its submission while it
// is sealed). Until it opens, every role sees only who handed in, and a seat its own submission, so a host who plays along sees
// no answer early. It opens when the last seat hands in, at its deadline or when the host says so. Then the host gets every
// submission in its snapshot (every role with reveal "all") and a `sealed.revealed` that comes again at each host connection
// until it confirms it with `sealed.ack`. An open envelope stays until the host clears it or starts it again, or a new lobby
// starts: nothing drops it by itself. Every seat gets its own share of the room's 64 KiB at the start (`max_bytes`), and every
// attempt of a seat counts against the 20, refused ones too. Envelopes never change the version. These functions only change a
// room (`room.sealed`, a Map so an id such as `__proto__` is a key like any other); the dev engine announces it.

/** Envelopes a room holds at once, opened ones included. */
export const MAX_SEALED = 8;
/** One submission as JSON text at most, the same as the data of an action; each seat gets its own share, at most this. */
export const MAX_SUBMISSION_BYTES = 8 * 1024;
/** All submissions of a room together, the same as the published state. */
export const MAX_SEALED_BYTES = 64 * 1024;
/** The smallest share a new envelope gives a seat (or what the host asked for, when less); with less room left, it is refused. */
export const MIN_SUBMISSION_BYTES = 64;
/** Attempts per seat per envelope, the first and refused ones included. */
export const MAX_SUBMITS = 20;
export const MAX_SEALED_DATA_BYTES = 256;
/** How deeply a submission or data may nest, as in the engine: the saved room nests them four levels down, and serde_json reads 128. */
export const MAX_JSON_DEPTH = 64;
const MIN_MS = 1000;
const MAX_MS = 7 * 24 * 60 * 60 * 1000;

const revealed = sealed => sealed.revealed_at !== null;
const complete = sealed => sealed.players.every(player => sealed.entries.has(player));
/** Every seat's share, sealed or open, until it is cleared: never what was handed in, or the max_bytes of a next envelope would tell. */
const reserved = sealed => sealed.max_bytes * sealed.players.length;
/** Whether a value nests more than `max` arrays and objects deep. */
export function tooDeep(value, max = MAX_JSON_DEPTH) {
  const stack = [[value, 0]];
  while (stack.length) {
    const [item, depth] = stack.pop();
    if (item === null || typeof item !== 'object') continue;
    if (depth + 1 > max) return true;
    for (const child of Array.isArray(item) ? item : Object.values(item)) stack.push([child, depth + 1]);
  }
  return false;
}
const tooLarge = message => new EngineError(413, 'sealed_too_large', message);
const message = (id, sealed) => stringify({ type: 'sealed.revealed', id, started_at: sealed.started_at, reason: sealed.reason, data: sealed.data });
const notFound = () => new EngineError(404, 'sealed_not_found', 'Deze envelop bestaat niet.');

function open(id, sealed, reason, at) {
  sealed.revealed_at = at;
  sealed.reason = reason;
  sealed.acked = false;
  return message(id, sealed);
}

export function validSealedId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(id)) throw bad('Gebruik een envelop-id van 1–64 letters, cijfers, _, ., : of -.');
}

function requireHost(identity) {
  if (identity.role !== 'host') throw forbidden();
}

/** `saved`: keep the envelopes; `announced`: the projection changed; `refusal`: refused after the attempt was counted. */
const unchanged = () => ({ saved: false, announced: false, revealed: [], wake: false, refusal: null });
const changed = (extra = {}) => ({ ...unchanged(), saved: true, announced: true, ...extra });

/** The host starts envelope `id`, or starts it again: that replaces it and everything in it. */
export function startSealed(room, identity, id, options, now) {
  requireHost(identity);
  validSealedId(id);
  // The socket and the HTTP body give null for what is left out.
  const players = options.players ?? null;
  const ms = options.ms ?? null;
  const data = options.data ?? null;
  const reveal = options.reveal ?? 'host';
  const once = options.once ?? false;
  const key = options.key ?? null;
  if (ms !== null && (ms < MIN_MS || ms > MAX_MS)) throw bad('Een deadline ligt 1 seconde tot 7 dagen verder (1000 tot 604800000 ms).');
  if (jsonBytes(data) > MAX_SEALED_DATA_BYTES) throw bad('Envelopdata mag maximaal 256 bytes zijn.');
  if (tooDeep(data)) throw bad('Envelopdata mag hoogstens 64 niveaus diep zijn.');
  if (key !== null && (key.length === 0 || Buffer.byteLength(key) > 64 || hasControl(key))) throw bad('Gebruik een key van 1–64 bytes zonder controletekens.');
  const wanted = options.max_bytes ?? MAX_SUBMISSION_BYTES;
  if (!Number.isInteger(wanted) || wanted < 1 || wanted > MAX_SUBMISSION_BYTES) throw bad('max_bytes is een heel getal van 1 tot 8192.');
  // A repeated start, such as after a reload of the host page, changes nothing.
  const previous = room.sealed.get(id);
  if (key !== null && previous?.key === key) return unchanged();
  if (!previous && room.sealed.size >= MAX_SEALED) throw conflict('sealed_limit', 'Een kamer heeft hoogstens 8 enveloppen. Wis eerst een envelop die je verwerkte.');
  let named;
  if (players === null) named = room.players.map(player => player.id);
  else {
    players.forEach((player, index) => {
      if (!room.players.some(seat => seat.id === player)) throw bad('De envelop noemt een speler die niet in de kamer zit.');
      if (players.slice(0, index).includes(player)) throw bad('Noem elke speler één keer.');
    });
    named = [...players];
  }
  if (!named.length) throw bad('Een envelop heeft minstens één speler die inlevert.');
  // Every seat gets its own share now, so nobody fills up the room for the others, and a refusal says nothing about them.
  const others = [...room.sealed].filter(([other]) => other !== id).reduce((sum, [, sealed]) => sum + reserved(sealed), 0);
  const share = Math.min(wanted, Math.floor(Math.max(0, MAX_SEALED_BYTES - others) / named.length));
  if (share < Math.min(wanted, MIN_SUBMISSION_BYTES)) throw tooLarge('De enveloppen van deze kamer zitten vol. Wis eerst een envelop die je verwerkte.');
  // Strictly later than the envelope it replaces, so an old sealed.ack never confirms it.
  const started_at = previous ? Math.max(now, previous.started_at + 1) : now;
  room.sealed.set(id, {
    players: named, entries: new Map(), submits: new Map(), max_bytes: share, deadline: ms === null ? null : now + ms, data, reveal, once, key,
    started_at, revealed_at: null, reason: null, acked: false,
  });
  return changed({ wake: ms !== null });
}

/** A seat hands in `value` for envelope `id`; the last one to hand in opens it. */
export function submitSealed(room, identity, id, value, now) {
  validSealedId(id);
  const sealed = room.sealed.get(id);
  if (!sealed) throw notFound();
  const seat = identity.player_id;
  if (!seat || !sealed.players.includes(seat)) throw new EngineError(403, 'forbidden', 'Je levert niet in voor deze envelop.');
  if (revealed(sealed)) throw conflict('sealed_closed', 'Deze envelop is al open.');
  if (sealed.entries.has(seat) && value !== null && value !== undefined && stringify(sealed.entries.get(seat)) === stringify(value)) return unchanged();
  const tries = sealed.submits.get(seat) ?? 0;
  if (tries >= MAX_SUBMITS) throw new EngineError(429, 'rate_limit', 'Je hebt te vaak ingeleverd voor deze envelop.');
  // Every attempt counts, also one that is refused.
  sealed.submits.set(seat, tries + 1);
  let refusal = null;
  if (value === null || value === undefined) refusal = bad('Een inzending kan niet null zijn.');
  else if (tooDeep(value)) refusal = bad('Een inzending mag hoogstens 64 niveaus diep zijn.');
  else if (jsonBytes(value) > sealed.max_bytes) refusal = tooLarge(`Een inzending in deze envelop mag hoogstens ${sealed.max_bytes} bytes zijn.`);
  else if (sealed.once && sealed.entries.has(seat)) refusal = conflict('sealed_submitted', 'Je hebt al ingeleverd. Bij deze envelop kun je dat niet meer veranderen.');
  if (refusal) return { ...unchanged(), saved: true, refusal };
  sealed.entries.set(seat, value);
  return changed({ revealed: complete(sealed) ? [open(id, sealed, 'complete', now)] : [] });
}

/** The host opens envelope `id` now, with what is in it. Opening it again changes nothing. */
export function revealSealed(room, identity, id, now) {
  requireHost(identity);
  validSealedId(id);
  const sealed = room.sealed.get(id);
  if (!sealed) throw notFound();
  if (revealed(sealed)) return unchanged();
  return changed({ revealed: [open(id, sealed, 'host', now)] });
}

/** The host removes envelope `id`, sealed or open; an unknown id changes nothing. */
export function clearSealed(room, identity, id) {
  requireHost(identity);
  validSealedId(id);
  return room.sealed.delete(id) ? changed() : unchanged();
}

/** The host confirms the sealed.revealed of envelope `id` started at `startedAt`; returns whether that changed anything. */
export function ackSealed(room, identity, id, startedAt) {
  requireHost(identity);
  validSealedId(id);
  const sealed = room.sealed.get(id);
  if (!sealed || !revealed(sealed) || sealed.acked || sealed.started_at !== startedAt) return false;
  sealed.acked = true;
  return true;
}

/** `player` left or was removed: a sealed envelope no longer waits for that seat, and one that now has everything opens. */
export function leaveSealed(room, player, now) {
  const messages = [];
  for (const [id, sealed] of room.sealed) {
    if (revealed(sealed) || !sealed.players.includes(player)) continue;
    sealed.players = sealed.players.filter(seat => seat !== player);
    sealed.entries.delete(player);
    sealed.submits.delete(player);
    if (complete(sealed)) messages.push(open(id, sealed, 'complete', now));
  }
  return messages;
}

/** Opens every sealed envelope whose deadline passed by `at`, earliest first; returns their messages with that deadline. */
export function openDue(room, at) {
  const due = [...room.sealed].filter(([, sealed]) => !revealed(sealed) && sealed.deadline !== null && sealed.deadline <= at).sort(([, a], [, b]) => a.deadline - b.deadline);
  return due.map(([id, sealed]) => ({ deadline: sealed.deadline, text: open(id, sealed, 'deadline', at) }));
}

/** The deadlines of sealed envelopes still to come; one of an envelope that opened no longer counts. */
export const pendingDeadlines = room => [...room.sealed.values()].filter(sealed => !revealed(sealed) && sealed.deadline !== null).map(sealed => sealed.deadline);

/** Every sealed.revealed the host has not confirmed yet, with the time it opened, in that order. */
export function unconfirmedSealed(room) {
  return [...room.sealed].filter(([, sealed]) => revealed(sealed) && !sealed.acked).sort(([a, x], [b, y]) => x.revealed_at - y.revealed_at || (a < b ? -1 : 1)).map(([id, sealed]) => ({ at: sealed.revealed_at, text: message(id, sealed) }));
}

/** The `sealed` field of a projection, or `undefined` for a room without envelopes, whose snapshot stays as before 0.11. */
export function projectSealed(room, identity) {
  if (!room.sealed.size) return undefined;
  const ids = [...room.sealed.keys()].sort();
  return Object.fromEntries(ids.map(id => {
    const sealed = room.sealed.get(id);
    const view = {
      status: revealed(sealed) ? 'revealed' : 'sealed', players: sealed.players, submitted: sealed.players.filter(player => sealed.entries.has(player)),
      max_bytes: sealed.max_bytes, deadline: sealed.deadline, reveal: sealed.reveal, once: sealed.once, data: sealed.data, key: sealed.key,
      started_at: sealed.started_at, revealed_at: sealed.revealed_at, reason: sealed.reason,
    };
    if (identity.player_id && sealed.entries.has(identity.player_id)) view.mine = sealed.entries.get(identity.player_id);
    if (revealed(sealed) && (identity.role === 'host' || sealed.reveal === 'all')) view.entries = Object.fromEntries(sealed.entries);
    return [id, view];
  }));
}
