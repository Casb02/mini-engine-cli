// src/test.ts
import { GameRejection, MiniEngineError, defineGame, gameInternals } from "./mini-engine.js";
export * from "./mini-engine.js";
var { json, same, freeze, play, project, bytes, byteLength, dataOf, seedOf, namedSeats, MAX_STATE_BYTES, MAX_SUBMISSION_BYTES, MAX_SEAL_DEPTH, SEAL_KEY } = gameInternals;
var MAX_SEALED = 8;
var MAX_SEALED_BYTES = 65536;
var MIN_SUBMISSION_BYTES = 64;
var MAX_SUBMITS = 20;
var seatOf = (player) => {
  const base = typeof player === "string" ? { id: player } : player;
  return { name: base.id, connected: true, ready: true, account_id: null, ...base };
};
function guarded(strict, run) {
  if (!strict) return run();
  const deny = (what, use) => () => {
    throw new Error(`Rules are deterministic: use ${use} instead of ${what}.`);
  };
  const { random } = Math;
  const RealDate = globalThis.Date;
  const performance = globalThis.performance;
  const ownNow = performance ? Object.getOwnPropertyDescriptor(performance, "now") : void 0;
  Math.random = deny("Math.random()", "ctx.random()");
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) => args.length ? Reflect.construct(target, args, newTarget) : deny("new Date()", "ctx.now")(),
    apply: deny("Date()", "ctx.now"),
    get: (target, key, receiver) => key === "now" ? deny("Date.now()", "ctx.now") : Reflect.get(target, key, receiver)
  });
  try {
    if (performance) Object.defineProperty(performance, "now", { value: deny("performance.now()", "ctx.now"), configurable: true, writable: true });
  } catch {
  }
  try {
    return run();
  } finally {
    Math.random = random;
    globalThis.Date = RealDate;
    try {
      if (performance && ownNow) Object.defineProperty(performance, "now", ownNow);
      else if (performance) Reflect.deleteProperty(performance, "now");
    } catch {
    }
  }
}
function testGame(definition, options = {}) {
  const def = defineGame(definition);
  const strict = options.strict ?? true;
  let players = (options.players ?? ["p1", "p2"]).map(seatOf);
  const hostPlayerId = options.hostPlayerId ?? null;
  if (hostPlayerId !== null && !players.some((player) => player.id === hostPlayerId)) throw new Error(`testGame: hostPlayerId ${hostPlayerId} is not one of the players.`);
  let settings = freeze(json(options.settings ?? {}, "settings"));
  const set = options.set ? freeze({ ...options.set }) : null;
  const gameData = def.gameData ? guarded(strict, () => def.gameData(options.gameData ?? null, { set })) : null;
  let now = options.now ?? 0;
  let status = "lobby";
  let stored = null;
  const awards = [];
  const envelopes = /* @__PURE__ */ new Map();
  const refuse = (code, message) => {
    throw new MiniEngineError(message, code);
  };
  const complete = (envelope) => envelope.players.every((player) => envelope.entries.has(player));
  const open = (envelope, reason) => {
    envelope.revealed_at = now;
    envelope.reason = reason;
  };
  const reservedOf = (envelope) => envelope.max_bytes * envelope.players.length;
  const sealedView = (seat, host) => Object.fromEntries([...envelopes].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([id, envelope]) => {
    const view = {
      status: envelope.revealed_at === null ? "sealed" : "revealed",
      players: [...envelope.players],
      submitted: envelope.players.filter((player) => envelope.entries.has(player)),
      max_bytes: envelope.max_bytes,
      deadline: envelope.deadline,
      reveal: envelope.reveal,
      once: envelope.once,
      data: envelope.data,
      key: envelope.key,
      started_at: envelope.started_at,
      revealed_at: envelope.revealed_at,
      reason: envelope.reason
    };
    if (seat !== null && envelope.entries.has(seat)) view.mine = envelope.entries.get(seat);
    if (envelope.revealed_at !== null && (host || envelope.reveal === "all")) view.entries = Object.fromEntries(envelope.entries);
    return [id, freeze(json(view, `sealed ${id}`))];
  }));
  const startSeal = (id, pending, named) => {
    const previous = envelopes.get(id);
    if (!previous && envelopes.size >= MAX_SEALED) return "sealed_limit";
    const wanted = pending.start.max_bytes ?? MAX_SUBMISSION_BYTES;
    const others = [...envelopes].filter(([other]) => other !== id).reduce((sum, [, envelope]) => sum + reservedOf(envelope), 0);
    const share = Math.min(wanted, Math.floor(Math.max(0, MAX_SEALED_BYTES - others) / named.length));
    if (share < Math.min(wanted, MIN_SUBMISSION_BYTES)) return "sealed_too_large";
    envelopes.set(id, {
      players: named,
      entries: /* @__PURE__ */ new Map(),
      submits: /* @__PURE__ */ new Map(),
      max_bytes: share,
      deadline: pending.start.ms === void 0 ? null : now + pending.start.ms,
      reveal: pending.start.reveal,
      once: pending.start.once,
      data: pending.start.data,
      key: pending.key,
      started_at: previous ? Math.max(now, previous.started_at + 1) : now,
      revealed_at: null,
      reason: null
    });
    return null;
  };
  let settling = false;
  const settle = () => {
    if (settling) return;
    settling = true;
    try {
      for (let rounds = 0; status === "running" && stored; rounds++) {
        if (rounds > 1e3) throw new Error("testGame: envelopes keep opening; does on.sealed open the envelope it starts?");
        const waiting = stored.sealed ?? {};
        for (const [id, envelope] of [...envelopes]) {
          if (envelope.revealed_at !== null && envelope.key?.startsWith(SEAL_KEY) && !Object.hasOwn(waiting, id)) envelopes.delete(id);
        }
        let next = null;
        for (const [id, pending] of Object.entries(waiting)) {
          if (envelopes.get(id)?.key !== pending.key) {
            const named = namedSeats(pending, env());
            const error = named.length ? startSeal(id, pending, named) : null;
            if (!named.length) next ??= { kind: "sync" };
            if (error) next ??= { kind: "sealfail", id, key: pending.key, error };
            if (!named.length || error) continue;
          }
          const live = envelopes.get(id);
          if (pending.open && live.revealed_at === null) open(live, "host");
          if (live.revealed_at !== null) next ??= { kind: "sync" };
        }
        if (!next) return;
        run(next);
      }
    } finally {
      settling = false;
    }
  };
  const env = () => ({ players: freeze(players.map((player) => ({ ...player }))), hostPlayerId, settings, gameData, set, now, sealed: envelopes.size ? sealedView(hostPlayerId, true) : null });
  const published = () => {
    if (!stored) throw new Error("testGame: call start() first.");
    const { layers, faults } = guarded(strict, () => project(def, stored, env()));
    if (faults[0]) throw faults[0];
    if (strict && bytes(layers) > MAX_STATE_BYTES) throw new Error(`testGame: the published state is ${bytes(layers)} bytes; the engine allows ${MAX_STATE_BYTES}.`);
    return layers;
  };
  const run = (step) => {
    if (step.kind !== "setup" && status !== "running") {
      throw new GameRejection("not_running", { action: step.kind === "action" || step.kind === "command" ? step.name : "" });
    }
    const outcome = guarded(strict, () => play(def, stored, env(), step));
    if (step.kind === "setup" && outcome.rejection) {
      status = "finished";
      throw outcome.faults[0] ?? outcome.rejection;
    }
    if (outcome.changed) stored = outcome.stored;
    for (const effect of outcome.effects) {
      if (effect.type === "finish") status = "finished";
      else awards.push({ player_id: effect.player_id, achievement_id: effect.achievement_id });
    }
    if (outcome.faults[0]) throw outcome.faults[0];
    published();
    settle();
    if (outcome.rejection) throw outcome.rejection;
    return stored.state;
  };
  const sync = () => status === "running" ? run({ kind: "sync" }) : stored?.state ?? null;
  const move = (kind, name, actor, data) => {
    let checked;
    try {
      checked = dataOf(data);
    } catch {
      throw new GameRejection("invalid_data", { action: name });
    }
    return run({ kind, name, actor, data: checked });
  };
  return {
    get status() {
      return status;
    },
    get state() {
      return stored?.state ?? null;
    },
    get now() {
      return now;
    },
    get players() {
      return freeze(players.map((player) => ({ ...player })));
    },
    get timers() {
      return freeze(json(stored?.timers ?? {}, "timers"));
    },
    get awards() {
      return [...awards];
    },
    start() {
      if (status !== "lobby") throw new Error("testGame: the game already started.");
      status = "running";
      return run({ kind: "setup", seed: seedOf(options.seed ?? 1) });
    },
    act(playerId, name, data = {}) {
      return move("action", name, playerId, data);
    },
    command(name, data = {}) {
      return move("command", name, hostPlayerId, data);
    },
    advance(ms, { away = false } = {}) {
      const until = now + ms;
      if (away) now = until;
      for (let fired = 0; status === "running" && stored; fired++) {
        if (fired > 1e4) throw new Error("testGame: timers keep firing; does a timer restart itself with 0 ms?");
        const timer = Math.min(...Object.values(stored.timers).map((entry) => entry.at));
        const deadline = Math.min(...[...envelopes.values()].filter((envelope) => envelope.revealed_at === null && envelope.deadline !== null).map((envelope) => envelope.deadline));
        const due = Math.min(timer, deadline);
        if (!(due <= until)) break;
        now = Math.max(now, due);
        if (timer <= deadline) run({ kind: "timer" });
        else {
          for (const envelope of envelopes.values()) if (envelope.revealed_at === null && envelope.deadline !== null && envelope.deadline <= now) open(envelope, "deadline");
          settle();
        }
      }
      now = until;
      return stored?.state ?? null;
    },
    join(player) {
      const seat = seatOf(player);
      if (players.some((entry) => entry.id === seat.id)) throw new Error(`testGame: ${seat.id} already has a seat.`);
      players = [...players, seat];
      return sync();
    },
    leave(playerId) {
      if (playerId === hostPlayerId) throw new Error("testGame: the host\u2019s own seat cannot leave.");
      players = players.filter((player) => player.id !== playerId);
      for (const envelope of envelopes.values()) {
        if (envelope.revealed_at !== null || !envelope.players.includes(playerId)) continue;
        envelope.players = envelope.players.filter((player) => player !== playerId);
        envelope.entries.delete(playerId);
        envelope.submits.delete(playerId);
        if (complete(envelope)) open(envelope, "complete");
      }
      return sync();
    },
    changeSettings(next) {
      settings = freeze(json(next, "settings"));
      return sync();
    },
    view(playerId) {
      const update = published();
      const seen = playerId === null ? { public_state: update.public_state } : { public_state: update.public_state, private_state: update.player_states[playerId] ?? null };
      if (envelopes.size) seen.sealed = sealedView(playerId, playerId !== null && playerId === hostPlayerId);
      return seen;
    },
    get sealed() {
      return freeze(sealedView(hostPlayerId, true));
    },
    submit(playerId, id, value) {
      const envelope = envelopes.get(id) ?? refuse("sealed_not_found", "Deze envelop bestaat niet.");
      if (!envelope.players.includes(playerId)) refuse("forbidden", "Je levert niet in voor deze envelop.");
      if (envelope.revealed_at !== null) refuse("sealed_closed", "Deze envelop is al open.");
      const previous = envelope.entries.get(playerId);
      if (previous !== void 0 && value !== null && value !== void 0 && same(previous, value)) return stored?.state ?? null;
      const tries = envelope.submits.get(playerId) ?? 0;
      if (tries >= MAX_SUBMITS) refuse("rate_limit", "Je hebt te vaak ingeleverd voor deze envelop.");
      envelope.submits.set(playerId, tries + 1);
      if (value === null || value === void 0) refuse("invalid_request", "Een inzending kan niet null zijn.");
      let entry;
      try {
        entry = json(value, "submission", 0, MAX_SEAL_DEPTH);
      } catch (error) {
        if (error instanceof RangeError) refuse("invalid_request", "Een inzending mag hoogstens 64 niveaus diep zijn.");
        throw error;
      }
      if (byteLength(entry) > envelope.max_bytes) refuse("sealed_too_large", `Een inzending in deze envelop mag hoogstens ${envelope.max_bytes} bytes zijn.`);
      if (previous !== void 0 && envelope.once) refuse("sealed_submitted", "Je hebt al ingeleverd. Bij deze envelop kun je dat niet meer veranderen.");
      envelope.entries.set(playerId, entry);
      if (complete(envelope)) open(envelope, "complete");
      return sync();
    },
    reveal(id) {
      const envelope = envelopes.get(id) ?? refuse("sealed_not_found", "Deze envelop bestaat niet.");
      if (envelope.revealed_at === null) open(envelope, "host");
      return sync();
    },
    update() {
      return published();
    }
  };
}
export {
  testGame
};
