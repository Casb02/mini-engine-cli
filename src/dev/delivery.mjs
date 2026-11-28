// What a websocket connection still needs to receive, as in the engine. A client names features
// at auth: with `presence` it gets a small `presence` frame when only presence or readiness
// changed, and with `dedupe` the socket skips a projection the client already holds and sends a
// small `version` frame when only `version` changed. The client's copy stays exactly the
// projection a full snapshot would show. A client that names neither gets a full snapshot for
// every change, as before.
import { stringify } from './json.mjs';

/** Returned by `Delivery.presence` when the socket must read the projection. */
export const REFRESH = Symbol('refresh');

/** The features a client named at auth, or `null` when it named none the engine knows. */
export function parseFeatures(names) {
  const features = { presence: names.includes('presence'), dedupe: names.includes('dedupe') };
  return features.presence || features.dedupe ? features : null;
}

/** The room event for a change in presence or readiness of one identity; `seat` is `[id, connected, ready]` or `null`. */
export function presenceEvent(seq, hostConnected, seat) {
  const players = seat ? [{ id: seat[0], connected: seat[1], ready: seat[2] }] : [];
  return { type: 'presence', seq, host_connected: hostConnected, seat, text: stringify({ type: 'presence', host_connected: hostConnected, players }) };
}

/** Take `version`, `host_connected` and each player's `connected` and `ready` out of a projection, leaving `null`. */
function take(room) {
  const held = { version: room.version ?? null, host: room.host_connected === true, players: new Map() };
  room.version = null;
  room.host_connected = null;
  for (const player of room.players ?? []) {
    held.players.set(player.id, [player.connected === true, player.ready === true]);
    player.connected = null;
    player.ready = null;
  }
  return held;
}

function put(room, held) {
  room.version = held.version;
  room.host_connected = held.host;
  for (const player of room.players ?? []) [player.connected, player.ready] = held.players.get(player.id) ?? [false, false];
}

const samePresence = (a, b) =>
  a.host === b.host && a.players.size === b.players.size && [...a.players].every(([id, [connected, ready]]) => {
    const other = b.players.get(id);
    return other !== undefined && other[0] === connected && other[1] === ready;
  });

/** What the client of one connection holds of the room. */
export class Delivery {
  constructor(features) {
    this.features = features;
    /** Room events up to this sequence number are in what the client holds. */
    this.seq = 0;
    /** The last projection sent without the fields above; `null` before the first. */
    this.body = null;
    this.held = null;
  }

  /** Whether a change with this sequence number needs a fresh projection. */
  changed(seq) {
    return !(this.features.dedupe && this.body !== null && seq <= this.seq);
  }

  /** The frame text to forward for a presence event, `null` to skip it, or `REFRESH`. */
  presence(seq, event) {
    if (!this.features.presence || this.body === null) return this.changed(seq) ? REFRESH : null;
    // A projection read after this event already told the client.
    if (seq <= this.seq) return null;
    this.seq = seq;
    let needed = this.held.host !== event.host_connected;
    this.held.host = event.host_connected;
    if (event.seat) {
      const [id, connected, ready] = event.seat;
      const held = this.held.players.get(id);
      if (held && (held[0] !== connected || held[1] !== ready)) {
        this.held.players.set(id, [connected, ready]);
        needed = true;
      }
    }
    return needed ? event.text : null;
  }

  /** The frame text that brings the client to `room` (the projection at `seq`), or `null` when it holds it. */
  snapshot(room, seq) {
    const held = take(room);
    const body = stringify(room);
    const same = this.body === body;
    this.body = body;
    this.seq = Math.max(this.seq, seq);
    if (this.features.dedupe && same) {
      const presence = samePresence(held, this.held);
      const version = held.version === this.held.version;
      let frame = null;
      if (version && presence) return null;
      if (!version && presence) frame = stringify({ type: 'version', version: held.version });
      else if (version && this.features.presence) {
        // Sorted by id, like the engine's map.
        const players = [...held.players]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .filter(([id, [connected, ready]]) => {
            const before = this.held.players.get(id);
            return !before || before[0] !== connected || before[1] !== ready;
          })
          .map(([id, [connected, ready]]) => ({ id, connected, ready }));
        frame = stringify({ type: 'presence', host_connected: held.host, players });
      }
      if (frame !== null) {
        this.held = held;
        return frame;
      }
    }
    put(room, held);
    this.held = held;
    return stringify({ type: 'snapshot', room });
  }
}
