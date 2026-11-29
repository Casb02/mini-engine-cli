// src/api.ts
var MiniEngineError = class extends Error {
  constructor(message, code = "client_error", status) {
    super(message);
    this.code = code;
    this.status = status;
    this.name = "MiniEngineError";
  }
  code;
  status;
};
var turnstileHeaders = (token) => token ? { "X-Turnstile-Token": token } : {};
var normalizeCode = (code) => code.trim().toUpperCase();
function endpoint(baseUrl, path) {
  return baseUrl ? `${baseUrl.replace(/\/+$/, "")}${path}` : path;
}
async function http(path, { token, ...options } = {}, fetcher = globalThis.fetch) {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (token && !headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
  const response = await fetcher(path, { ...options, headers });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new MiniEngineError(body.error?.message || `Verzoek mislukt (${response.status}).`, body.error?.code || "http_error", response.status);
  }
  return response.status === 204 ? null : response.json();
}
var ApiClient = class {
  baseUrl;
  accountToken;
  fetcher;
  constructor({ baseUrl = "", accountToken, fetch: fetcher } = {}) {
    this.baseUrl = baseUrl;
    this.accountToken = accountToken;
    this.fetcher = fetcher;
  }
  call(path, options = {}) {
    return http(endpoint(this.baseUrl, `/api/v1${path}`), options, this.fetcher ?? globalThis.fetch);
  }
  /** Playable games; with an `accountToken` also the private games of that account and the ones it was invited to (Mini Engine 0.9+). */
  getGames() {
    return this.call("/games", { token: this.accountToken });
  }
  /**
   * One game; a private game answers 404 `game_not_found` unless `accountToken` is its owner or an invitee.
   * With `room`, the code of a live room of this game, it answers for anyone with the release that room plays, also for a private game (Mini Engine 0.9+): use that inside a room.
   */
  getGame(id, { room } = {}) {
    const query = room ? `?room=${encodeURIComponent(normalizeCode(room))}` : "";
    return this.call(`/games/${encodeURIComponent(id)}${query}`, { token: this.accountToken });
  }
  createRoom(options) {
    return this.call("/rooms", { method: "POST", token: this.accountToken, body: JSON.stringify(options) });
  }
  joinRoom(code, name) {
    return this.call(`${this.roomPath(code)}/join`, { method: "POST", token: this.accountToken, body: JSON.stringify({ name }) });
  }
  getRoom(code, token) {
    return this.call(this.roomPath(code), { token });
  }
  roomInfo(code) {
    return this.call(`${this.roomPath(code)}/info`);
  }
  gameData(code, token) {
    return this.call(`${this.roomPath(code)}/game-data`, { token });
  }
  displayToken(code, token) {
    return this.call(`${this.roomPath(code)}/display-token`, { method: "POST", token });
  }
  /**
   * Creates an account; the engine mails a confirmation link to `email`.
   * When the engine runs Turnstile, pass the widget token rendered with action `register`.
   */
  register(input, { turnstileToken } = {}) {
    return this.call("/accounts/register", { method: "POST", headers: turnstileHeaders(turnstileToken), body: JSON.stringify(input) });
  }
  /** Confirms an address with the token from the `?verify=` link; needs that account's `accountToken`. */
  verifyEmail(token) {
    return this.call("/accounts/verify-email", { method: "POST", token: this.accountToken, body: JSON.stringify({ token }) });
  }
  /** Adds or changes the account address, or resends the confirmation link; a Turnstile token uses action `email`. */
  setEmail(email, { turnstileToken } = {}) {
    return this.call("/accounts/email", { method: "PUT", token: this.accountToken, headers: turnstileHeaders(turnstileToken), body: JSON.stringify({ email }) });
  }
  login(input) {
    return this.call("/accounts/login", { method: "POST", body: JSON.stringify(input) });
  }
  /** Public account settings; `turnstile_site_key` is `null` when the engine does not check for robots. */
  accountConfig() {
    return this.call("/accounts/config");
  }
  me() {
    return this.call("/accounts/me", { token: this.accountToken });
  }
  stats() {
    return this.call("/accounts/stats", { token: this.accountToken });
  }
  /** Achievements of an account, newest first; defaults to this client's `accountToken`. */
  achievements(accountToken = this.accountToken) {
    return this.call("/accounts/achievements", { token: accountToken });
  }
  /** The account's sets without their content, most recently changed first. */
  listSets(filter = {}) {
    const query = new URLSearchParams();
    if (filter.game_id !== void 0) query.set("game_id", filter.game_id);
    if (filter.kind !== void 0) query.set("kind", filter.kind);
    const search = query.toString();
    return this.call(`/accounts/sets${search ? `?${search}` : ""}`, { token: this.accountToken });
  }
  /** One of the account's sets with its content; another account's set answers 404 `set_not_found`. */
  getSet(id) {
    return this.call(this.setPath(id), { token: this.accountToken });
  }
  /** Saves a set; the kind must be declared by the game's active release and the data must match its schema. */
  createSet(input) {
    return this.call("/accounts/sets", { method: "POST", token: this.accountToken, body: JSON.stringify(input) });
  }
  /** Replaces the title and content of a set; rooms that already use it keep their copy. */
  updateSet(id, input) {
    return this.call(this.setPath(id), { method: "PUT", token: this.accountToken, body: JSON.stringify(input) });
  }
  deleteSet(id) {
    return this.call(this.setPath(id), { method: "DELETE", token: this.accountToken });
  }
  /**
   * Stores an image on the account (PNG, JPEG, WebP or GIF, at most 10 MiB) and returns its `url` for an image field.
   * The body is the raw bytes; the Content-Type is `contentType`, else the Blob's own type. The server detects the format itself.
   */
  uploadMedia(file, { contentType } = {}) {
    const type = contentType || (file instanceof Blob ? file.type : "") || "application/octet-stream";
    return this.call("/accounts/media", { method: "POST", token: this.accountToken, headers: { "Content-Type": type }, body: file });
  }
  /** The account's images, newest first, with the bytes used, the account's space and its latest request for space. */
  listMedia() {
    return this.call("/accounts/media", { token: this.accountToken });
  }
  /**
   * Asks the admins for image space, with an optional note of at most 500 characters. Engine 0.8.1+ (older engines: 404).
   * Once per 7 days: sooner is 429 `media_request_wait`. A new request replaces one that is still pending.
   */
  requestMediaSpace({ message } = {}) {
    return this.call("/accounts/media/requests", { method: "POST", token: this.accountToken, body: JSON.stringify(message === void 0 ? {} : { message }) });
  }
  /** Deletes an image; 409 `media_in_use` while one of the account's sets uses it. */
  deleteMedia(id) {
    return this.call(`/accounts/media/${encodeURIComponent(id)}`, { method: "DELETE", token: this.accountToken });
  }
  async logout() {
    const result = await this.call("/accounts/logout", { method: "POST", token: this.accountToken });
    this.accountToken = void 0;
    return result;
  }
  roomPath(code) {
    return `/rooms/${encodeURIComponent(normalizeCode(code))}`;
  }
  setPath(id) {
    return `/accounts/sets/${encodeURIComponent(id)}`;
  }
};
var getGames = () => new ApiClient().getGames();
var createRoom = (options) => new ApiClient().createRoom(options);
var joinRoom = (code, name) => new ApiClient().joinRoom(code, name);

// src/client.ts
var transientReasons = /* @__PURE__ */ new Set(["host_lagged", "heartbeat_timeout", "rate_limit", "server_shutdown"]);
var transientRefusals = /* @__PURE__ */ new Set(["auth_timeout", "internal_error"]);
var PROBE_TIMEOUT = 4e3;
var PROBE_MAX = 15e3;
var REFUSALS_REPORTED = 5;
var features = ["presence", "dedupe"];
var actionSequence = 0;
var senderOf = (from) => typeof from === "string" ? from : from.role === "player" ? String(from.player_id ?? "") : from.role;
var fromOf = (value) => {
  const from = value && typeof value === "object" ? value : {};
  return { role: from.role ?? "player", player_id: from.player_id ?? null };
};
function call(handlers, ...args) {
  for (const fn of [...handlers ?? []]) {
    try {
      fn(...args);
    } catch (error) {
      console.error(error);
    }
  }
}
var RealtimeChannel = class {
  constructor(link, interval) {
    this.link = link;
    this.interval = interval;
  }
  link;
  interval;
  events = /* @__PURE__ */ new Map();
  watchers = /* @__PURE__ */ new Map();
  values = /* @__PURE__ */ new Map();
  pending = /* @__PURE__ */ new Map();
  /** Keys this connection set before its `rt.values` arrived; that frame cannot know them. */
  early = /* @__PURE__ */ new Set();
  synced = false;
  /** Own `rt.reset` frames still to come back, and the keys set since the last one was sent. */
  resets = 0;
  kept = /* @__PURE__ */ new Set();
  timer;
  flushed = 0;
  emit(channel, data = null, { to, echo } = {}) {
    const frame = { type: "rt.emit", channel, data };
    if (to !== void 0) frame.to = to;
    if (echo) frame.echo = true;
    return this.link.send(frame);
  }
  on(channel, fn) {
    return listen(this.events, channel, fn);
  }
  onValue(key, fn) {
    return listen(this.watchers, key, fn);
  }
  value(from, key) {
    return this.values.get(senderOf(from))?.get(key)?.value;
  }
  set(key, value) {
    const self = this.link.self();
    if (!self) return;
    if (!this.synced) this.early.add(key);
    if (this.resets) this.kept.add(key);
    this.pending.set(key, value);
    this.store(key, value, self, Date.now());
    if (this.timer !== void 0) return;
    const wait = this.flushed + this.interval - Date.now();
    if (wait <= 0) this.flush();
    else this.timer = setTimeout(() => this.flush(), wait);
  }
  reset() {
    this.unsent();
    if (this.link.send({ type: "rt.reset" }) && this.link.self()?.role === "host") {
      this.resets++;
      this.kept.clear();
    }
  }
  /** The server sends all values again (this screen wakes up): send what waits first, and keep what this client sets before they come. */
  resync() {
    if (this.timer !== void 0) this.flush();
    this.synced = false;
  }
  /** The answer to the wake-up came: the values came before it, or none come (a host never rests, an older engine). */
  resynced() {
    this.early.clear();
    this.synced = true;
  }
  unsent() {
    clearTimeout(this.timer);
    this.timer = void 0;
    this.pending.clear();
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = void 0;
    this.flushed = Date.now();
    for (const [key, value] of this.pending) this.link.send({ type: "rt.set", key, value });
    this.pending.clear();
  }
  store(key, value, from, ts) {
    const sender = senderOf(from);
    if (value === null) {
      this.values.get(sender)?.delete(key);
      if (this.values.get(sender)?.size === 0) this.values.delete(sender);
    } else {
      if (!this.values.has(sender)) this.values.set(sender, /* @__PURE__ */ new Map());
      this.values.get(sender).set(key, { value, from, ts });
    }
    this.notify(key, value, from, ts);
  }
  notify(key, value, from, ts) {
    call(this.watchers.get(key), value, from, ts, key);
    call(this.watchers.get("*"), value, from, ts, key);
  }
  receive(message) {
    const ts = Number(message.ts) || 0;
    if (message.type === "rt.event") {
      const channel = String(message.channel);
      const from = fromOf(message.from);
      call(this.events.get(channel), message.data ?? null, from, ts, channel);
      call(this.events.get("*"), message.data ?? null, from, ts, channel);
    } else if (message.type === "rt.value") {
      this.store(String(message.key), message.value ?? null, fromOf(message.from), ts);
    } else if (message.type === "rt.values" && Array.isArray(message.values)) {
      const previous = this.values;
      this.values = /* @__PURE__ */ new Map();
      for (const item of message.values) {
        const from = fromOf(item?.from);
        if (item?.value === null || item?.value === void 0) continue;
        if (!this.values.has(senderOf(from))) this.values.set(senderOf(from), /* @__PURE__ */ new Map());
        this.values.get(senderOf(from)).set(String(item.key), { value: item.value, from, ts: Number(item.ts) || 0 });
      }
      const self = this.link.self();
      if (self) {
        const sender = senderOf(self);
        for (const key of /* @__PURE__ */ new Set([...this.early, ...this.pending.keys()])) {
          const entry = previous.get(sender)?.get(key);
          if (entry) {
            if (!this.values.has(sender)) this.values.set(sender, /* @__PURE__ */ new Map());
            this.values.get(sender).set(key, entry);
          } else this.values.get(sender)?.delete(key);
        }
        if (this.values.get(sender)?.size === 0) this.values.delete(sender);
      }
      this.early.clear();
      this.synced = true;
      for (const [sender, entries] of previous) {
        for (const [key, entry] of entries) if (!this.values.get(sender)?.has(key)) this.notify(key, null, entry.from, entry.ts);
      }
      for (const [sender, entries] of this.values) {
        for (const [key, entry] of entries) if (previous.get(sender)?.get(key) !== entry) this.notify(key, entry.value, entry.from, entry.ts);
      }
    } else if (message.type === "rt.reset") {
      const self = this.link.self();
      const own = self && this.resets && senderOf(fromOf(message.from)) === senderOf(self) ? senderOf(self) : null;
      const previous = this.values;
      this.values = /* @__PURE__ */ new Map();
      for (const [sender, entries] of previous) {
        for (const [key, entry] of entries) {
          if (sender === own && this.kept.has(key)) {
            if (!this.values.has(sender)) this.values.set(sender, /* @__PURE__ */ new Map());
            this.values.get(sender).set(key, entry);
          } else this.notify(key, null, entry.from, ts);
        }
      }
      if (own !== null && --this.resets === 0) this.kept.clear();
    }
  }
  /** Forget unsent values; they are never sent after a reconnect. */
  drop() {
    this.unsent();
    this.early.clear();
    this.synced = false;
    this.resets = 0;
    this.kept.clear();
  }
  clear() {
    this.drop();
    this.values = /* @__PURE__ */ new Map();
  }
};
var CLOCK_BURST = 5;
var CLOCK_WINDOW = 8;
var CLOCK_INTERVAL = 3e4;
var CLOCK_SLACK = 25;
var CLOCK_JUMP = 1e3;
var CLOCK_SLOW = 5e3;
var monotonic = () => globalThis.performance?.now?.() ?? Date.now();
var ServerClock = class {
  constructor(link) {
    this.link = link;
  }
  link;
  /** Wall time at monotonic zero, fixed when the client is made. */
  origin = Date.now() - monotonic();
  best = null;
  wanted = false;
  samples = [];
  count = 0;
  serial = 0;
  outstanding;
  timer;
  listening = false;
  onVisible = () => {
    if (globalThis.document?.visibilityState !== "hidden") this.again();
  };
  base() {
    return this.origin + monotonic();
  }
  // Reading the clock in any way starts the measurement.
  get offset() {
    this.want();
    return this.best ? Math.round(this.base() + this.best.offset - Date.now()) || 0 : 0;
  }
  get rtt() {
    this.want();
    return this.best?.rtt ?? null;
  }
  get synced() {
    return this.rtt !== null;
  }
  now() {
    this.want();
    this.watch();
    return this.best ? Math.round(this.base() + this.best.offset) : Date.now();
  }
  remaining(deadline) {
    return Math.max(0, deadline - this.now());
  }
  /** Start measuring now or at the next connection; nothing is sent before a game needs the clock. */
  want() {
    if (this.wanted) return;
    this.wanted = true;
    this.listen();
    if (this.link.connected()) this.ping();
  }
  connected() {
    this.stop();
    this.samples = [];
    this.count = 0;
    if (this.wanted) {
      this.listen();
      this.ping();
    }
  }
  stop() {
    clearTimeout(this.timer);
    this.timer = void 0;
    this.outstanding = void 0;
  }
  /** The client closed: stop listening to the page as well. */
  release() {
    this.stop();
    if (!this.listening) return;
    this.listening = false;
    globalThis.document?.removeEventListener?.("visibilitychange", this.onVisible);
    globalThis.removeEventListener?.("pageshow", this.onVisible);
  }
  listen() {
    if (this.listening || !globalThis.document?.addEventListener) return;
    this.listening = true;
    globalThis.document.addEventListener("visibilitychange", this.onVisible);
    globalThis.addEventListener?.("pageshow", this.onVisible);
  }
  /** The page is back, or a clock jumped: measure again right away (never from inside `now()` itself), a full burst. */
  again() {
    this.watch();
    this.count = 0;
    this.later(1);
  }
  /** When the wall and monotonic clocks drifted apart since the best sample, follow the wall clock and start over. */
  watch() {
    const best = this.best;
    if (!best) return;
    const wall = Date.now();
    const mono = monotonic();
    const drift = wall - best.wall - (mono - best.mono);
    if (Math.abs(drift) <= CLOCK_JUMP) return;
    this.best = { ...best, offset: best.offset + drift, wall, mono };
    this.samples = [];
    if (this.wanted && this.link.connected()) this.again();
  }
  /** Handles the ack or error of one of its own pings; returns false for anything else. */
  receive(message) {
    if (message.type !== "ack" && message.type !== "error" || typeof message.request_id !== "string" || !message.request_id.startsWith("clock-")) return false;
    const sent = this.outstanding;
    if (!sent || sent.id !== message.request_id) return true;
    this.outstanding = void 0;
    if (message.type === "ack") this.link.measured?.(Math.max(0, monotonic() - sent.mono));
    const ts = Number(message.ts);
    if (message.type !== "ack") this.later(CLOCK_INTERVAL);
    else if (!Number.isFinite(ts) || ts <= 0) return true;
    else {
      const mono = monotonic();
      const rtt = Math.max(0, mono - sent.mono);
      if (rtt > CLOCK_SLOW) {
        this.later(1e3);
        return true;
      }
      this.watch();
      const sample = { offset: ts - (this.origin + sent.mono + rtt / 2), rtt, wall: Date.now(), mono };
      const best = this.best;
      if (best && this.samples.length && Math.abs(sample.offset - best.offset) > (sample.rtt + best.rtt) / 2 + CLOCK_SLACK) this.samples = [];
      this.samples.push(sample);
      if (this.samples.length > CLOCK_WINDOW) this.samples.shift();
      this.best = this.samples.reduce((a, b) => b.rtt < a.rtt ? b : a);
      this.later(++this.count < CLOCK_BURST ? 0 : CLOCK_INTERVAL);
    }
    return true;
  }
  later(wait) {
    clearTimeout(this.timer);
    this.timer = wait ? setTimeout(() => this.ping(), wait) : void 0;
    if (!wait) this.ping();
  }
  ping() {
    if (this.outstanding || !this.link.connected()) return;
    const id = `clock-${++this.serial}`;
    const sent = { id, mono: monotonic() };
    if (this.link.send({ type: "ping", request_id: id })) this.outstanding = sent;
  }
};
var RoomTimers = class {
  constructor(host) {
    this.host = host;
  }
  host;
  set(id, ms, data = null) {
    if (!Number.isFinite(ms)) return Promise.reject(new MiniEngineError("ms must be a finite number.", "invalid_request"));
    return this.host.request("timer.set", { id, ms: Math.round(ms), data });
  }
  clear(id) {
    return this.host.request("timer.clear", { id });
  }
  get(id) {
    return this.host.timer(id);
  }
  remaining(id) {
    const timer = this.host.timer(id);
    return timer ? this.host.clock.remaining(timer.deadline) : void 0;
  }
};
var RoomSealedRounds = class {
  constructor(host) {
    this.host = host;
  }
  host;
  start(id, options = {}) {
    const payload = { id };
    for (const [name, value] of Object.entries(options)) if (value !== void 0) payload[name] = value;
    if (options.ms !== void 0) {
      if (!Number.isFinite(options.ms)) return Promise.reject(new MiniEngineError("ms must be a finite number.", "invalid_request"));
      payload.ms = Math.round(options.ms);
    }
    return this.host.request("sealed.start", payload);
  }
  submit(id, value) {
    return this.host.request("sealed.submit", { id, value });
  }
  reveal(id) {
    return this.host.request("sealed.reveal", { id });
  }
  clear(id) {
    return this.host.request("sealed.clear", { id });
  }
  get(id) {
    return this.host.envelope(id);
  }
  mine(id) {
    return this.host.envelope(id)?.mine;
  }
  remaining(id) {
    const deadline = this.host.envelope(id)?.deadline;
    return typeof deadline === "number" ? this.host.clock.remaining(deadline) : void 0;
  }
};
function withPresence(room, frame) {
  const updates = /* @__PURE__ */ new Map();
  for (const item of Array.isArray(frame.players) ? frame.players : []) {
    if (item && typeof item === "object") updates.set(String(item.id), item);
  }
  return {
    ...room,
    host_connected: typeof frame.host_connected === "boolean" ? frame.host_connected : room.host_connected,
    players: room.players.map((player) => {
      const update = updates.get(player.id);
      if (!update) return player;
      return {
        ...player,
        connected: typeof update.connected === "boolean" ? update.connected : player.connected,
        ready: typeof update.ready === "boolean" ? update.ready : player.ready
      };
    })
  };
}
function framer() {
  const parent = globalThis.parent;
  return parent && parent !== globalThis ? parent : null;
}
function listen(map, name, fn) {
  if (!map.has(name)) map.set(name, /* @__PURE__ */ new Set());
  map.get(name).add(fn);
  return () => {
    map.get(name)?.delete(fn);
  };
}
function actionId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${++actionSequence}`;
}
var MiniEngine = class {
  code;
  token;
  room = null;
  connected = false;
  pending = /* @__PURE__ */ new Map();
  /** Ephemeral events and values for this room. */
  realtime;
  /** Room timers: the host sets them, every role counts down to them (engine 0.10+). */
  timers;
  /** Sealed envelopes: the host starts them, the seats they name hand in, and nobody sees a submission before they open (engine 0.11+). */
  sealed;
  /** The server's clock on this device (engine 0.10+). Reading it starts the measurement: a few pings per connection, then one every 30 s. */
  clock;
  live;
  // True private fields: a game may put properties of its own on the client, such as `client.fired`.
  #sync;
  /** `timer.fired` this client already passed on, as `id`␀`deadline`: the engine repeats one until it is confirmed. */
  #fired = /* @__PURE__ */ new Set();
  /** `sealed.revealed` this client already passed on, as `id`␀`started_at`. */
  #revealed = /* @__PURE__ */ new Set();
  /** What the game asked with `attention()`: false while it lets this screen rest. */
  #wanted = true;
  /** The player tapped the resting screen to look along; it ends when the game wakes the screen or the page goes out of view. */
  #looking = false;
  /** What this connection's server knows: every new connection starts awake. */
  #told = true;
  /** The request id of the wake-up still to be answered; its `rt.values`, if any, come before the answer. */
  #waking = null;
  /** Whether the engine lets a screen rest: true once it acked an `attention`, false when an engine before 0.11 refused one. */
  #rests = null;
  /** Who changed what the screen wants last, and what the `attention` event last said. */
  #by = "game";
  #said = true;
  /** The room page around the game (engine 0.11+): the player tapped the resting screen, or that look ended. */
  #onShell = (event) => {
    const data = event.data;
    if (!event.source || event.source !== framer() || event.origin !== globalThis.location?.origin) return;
    if (data?.type !== "mini-engine:attention" || data.by !== "player" || typeof data.awake !== "boolean") return;
    if (this.#wanted || data.awake === this.#looking) return;
    this.#looking = data.awake;
    this.#by = "player";
    this.#rests ??= true;
    this.#tell();
    this.#announce();
  };
  options;
  listeners = /* @__PURE__ */ new Map();
  waiters = /* @__PURE__ */ new Set();
  socket;
  serial = 0;
  attempt = 0;
  stopped = true;
  retry;
  cooldown = 0;
  /** A reconnect waits at least until then, also when the page comes back into view (the cooldown after `rate_limit`). */
  #earliest = 0;
  #listening = false;
  /** Back in view with an open connection: the deadline of the ping that has to come back, and that ping. */
  #probe;
  #probing;
  /** The last round trip measured on the connection: `auth` to the first snapshot, a clock ping or a probe. */
  #rtt;
  #authSent;
  /** Transient refusals since the last connection that got its snapshot. */
  #refusals = 0;
  /** Back in view, such as a phone that was unlocked: connect now instead of waiting out the backoff, or check an open connection. */
  #onVisible = () => {
    if (globalThis.document?.visibilityState === "hidden") return this.#unprobe();
    if (this.stopped) return;
    if (this.socket) return this.#check(this.socket);
    if (Date.now() < this.#earliest) return;
    clearTimeout(this.retry);
    this.open();
  };
  constructor(options) {
    this.options = options;
    this.code = normalizeCode(options.code);
    this.token = options.token;
    this.live = new RealtimeChannel({
      send: (frame) => this.sendRealtime(frame),
      self: () => this.connected && this.room ? { role: this.room.you.role, player_id: this.room.you.player_id ?? null } : null
    }, Math.max(0, options.realtime?.setInterval ?? 33));
    this.realtime = this.live;
    this.#sync = new ServerClock({ send: (frame) => this.sendRealtime(frame), connected: () => this.connected && this.socket?.readyState === 1, measured: (rtt) => {
      this.#rtt = rtt;
    } });
    this.clock = this.#sync;
    this.timers = new RoomTimers({ request: (type, payload) => this.request(type, payload), timer: (id) => {
      const timers = this.room?.timers;
      return timers && Object.hasOwn(timers, id) ? timers[id] : void 0;
    }, clock: this.#sync });
    this.sealed = new RoomSealedRounds({ request: (type, payload) => this.request(type, payload), envelope: (id) => {
      const sealed = this.room?.sealed;
      return sealed && Object.hasOwn(sealed, id) ? sealed[id] : void 0;
    }, clock: this.#sync });
  }
  on(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, /* @__PURE__ */ new Set());
    this.listeners.get(type).add(fn);
    return () => {
      this.listeners.get(type)?.delete(fn);
    };
  }
  once(type, fn) {
    const off = this.on(type, (value) => {
      off();
      fn(value);
    });
    return off;
  }
  emit(type, value) {
    for (const fn of [...this.listeners.get(type) ?? []]) {
      try {
        fn(value);
      } catch (error) {
        console.error(error);
      }
    }
  }
  connect() {
    if (!this.stopped) return this;
    this.stopped = false;
    this.attempt = 0;
    this.#listen(true);
    this.open();
    return this;
  }
  /**
   * Whether this screen is awake (engine 0.11+): the game wants attention, the player tapped the resting screen to look
   * along, or the engine cannot let it rest. `false` only once the engine confirmed the rest.
   */
  get awake() {
    return this.#wanted || this.#looking || this.#rests !== true;
  }
  /**
   * Let this screen rest (`false`) while there is nothing to do here, such as during someone else's turn, and ask for attention
   * again (`true`, the default) when there is (engine 0.11+). Resting, the room page dims the game and lets a player's phone
   * lock, and the server stops sending realtime events and values meant for the whole room. Snapshots, presence and events
   * addressed to this seat keep coming, so the game sees when it is its turn. Waking, the page lights up and vibrates briefly
   * when it is in view, and the realtime values are current again before anything else arrives. The same value twice does
   * nothing, so a game can call it on every snapshot. The host stays connected as the referee: its frames never stop.
   * The `attention` event says `awake: false` only once the engine confirmed it; an older engine never does, and nothing rests.
   */
  attention(awake = true) {
    const wanted = Boolean(awake);
    if (wanted === this.#wanted) return;
    this.#wanted = wanted;
    this.#looking = false;
    this.#by = "game";
    this.#shell(wanted);
    this.#tell();
    this.#announce();
  }
  /** Fire the `attention` event when `awake` changed since it last did. */
  #announce() {
    const awake = this.awake;
    if (awake === this.#said) return;
    this.#said = awake;
    this.emit("attention", { awake, by: this.#by });
  }
  /** Tell the room page around the game what the game wants. Same origin only; without a room page nothing happens. */
  #shell(awake) {
    const parent = framer();
    if (!parent) return;
    try {
      parent.postMessage({ type: "mini-engine:attention", awake }, globalThis.location.origin);
    } catch {
    }
  }
  /** Tell the server whether this connection rests. Its ack, or the error of an older engine, stays inside the SDK. */
  #tell() {
    const awake = this.#wanted || this.#looking;
    if (awake === this.#told || this.#rests === false || !this.connected || this.socket?.readyState !== 1) return;
    const id = `attention-${++this.serial}`;
    if (awake) this.live.resync();
    if (!this.sendRealtime({ type: "attention", awake, request_id: id })) return;
    this.#told = awake;
    this.#waking = awake ? id : null;
  }
  /** The room page's messages around a framed game (engine 0.11+), and the page coming back into view. */
  #listen(on) {
    if (on === this.#listening) return;
    this.#listening = on;
    if (on) {
      if (framer()) globalThis.addEventListener?.("message", this.#onShell);
      globalThis.document?.addEventListener?.("visibilitychange", this.#onVisible);
      globalThis.addEventListener?.("pageshow", this.#onVisible);
    } else {
      this.#unprobe();
      globalThis.removeEventListener?.("message", this.#onShell);
      globalThis.document?.removeEventListener?.("visibilitychange", this.#onVisible);
      globalThis.removeEventListener?.("pageshow", this.#onVisible);
    }
  }
  /** A connection can look open after a phone was locked and still be dead: a ping has to come back in time. */
  #check(socket) {
    if (this.#probe !== void 0 || !this.connected || socket.readyState !== 1) return;
    const id = `alive-${++this.serial}`;
    if (!this.sendRealtime({ type: "ping", request_id: id })) return;
    this.#probing = { id, mono: monotonic() };
    const wait = Math.min(PROBE_MAX, Math.max(PROBE_TIMEOUT, 3 * (this.#rtt ?? 0)));
    this.#probe = setTimeout(() => {
      this.#probe = void 0;
      if (this.socket !== socket || this.stopped) return;
      socket.close();
      this.#lost(socket);
      this.#onVisible();
    }, wait);
  }
  /** Something came in on the connection, or the page went out of view before the answer could come. */
  #unprobe() {
    clearTimeout(this.#probe);
    this.#probe = void 0;
  }
  /** The ack of an `alive-` ping: a round trip measured on this connection. Nothing for the game. */
  #probed(message) {
    if (message.type !== "ack" || typeof message.request_id !== "string" || !message.request_id.startsWith("alive-")) return false;
    if (message.request_id === this.#probing?.id) this.#rtt = monotonic() - this.#probing.mono;
    this.#probing = void 0;
    return true;
  }
  /** Explicitly reconnect; saved room state is retained until a fresh snapshot arrives. */
  resume() {
    return this.connect();
  }
  open() {
    if (this.stopped) return;
    if (!this.attempt) this.emit("status", "connecting");
    let socket;
    try {
      const base = this.options.baseUrl || globalThis.location?.origin || (globalThis.location?.host ? `${globalThis.location.protocol}//${globalThis.location.host}` : "");
      if (!base) throw new MiniEngineError("Set baseUrl outside a browser.", "missing_base_url");
      const url = new URL(endpoint(base, `/api/v1/rooms/${encodeURIComponent(this.code)}/ws`));
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      const Socket = this.options.WebSocket ?? globalThis.WebSocket;
      socket = new Socket(url.toString());
    } catch (error) {
      this.close();
      this.emit("error", error instanceof Error ? error : new Error(String(error)));
      return;
    }
    this.socket = socket;
    this.#told = true;
    socket.onopen = () => {
      if (this.socket !== socket || this.stopped) return;
      this.#authSent = monotonic();
      socket.send(JSON.stringify({ type: "auth", token: this.token, features }));
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket || this.stopped) return;
      this.#unprobe();
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!message || typeof message !== "object") return;
      if (this.#sync.receive(message) || this.#probed(message)) return;
      if ((message.type === "ack" || message.type === "error") && typeof message.request_id === "string" && /^(timer|sealed|attention)-/.test(message.request_id)) {
        if (message.request_id === this.#waking) {
          this.#waking = null;
          this.live.resynced();
        }
        if (message.request_id.startsWith("attention-") && this.#rests === null) {
          this.#rests = message.type === "ack";
          this.#announce();
        }
        return;
      }
      if (message.type === "snapshot" && message.room && typeof message.room === "object") {
        this.room = message.room;
        const wasConnected = this.connected;
        this.connected = true;
        this.attempt = 0;
        if (!wasConnected) {
          if (this.#authSent !== void 0) this.#rtt = monotonic() - this.#authSent;
          this.#refusals = 0;
          this.#sync.connected();
        }
        if (this.room.timers && Object.keys(this.room.timers).length) this.#sync.want();
        if (this.room.sealed && Object.values(this.room.sealed).some((envelope) => typeof envelope?.deadline === "number")) this.#sync.want();
        if (!wasConnected) this.emit("status", "connected");
        this.emit("snapshot", this.room);
        if (!wasConnected) this.#tell();
      } else if (message.type === "presence" || message.type === "version") {
        if (!this.connected || !this.room) return;
        if (message.type === "version" && typeof message.version !== "number") return;
        this.room = message.type === "presence" ? withPresence(this.room, message) : { ...this.room, version: message.version };
        this.emit("snapshot", this.room);
      } else if (message.type === "ack") {
        const pending = this.pending.get(String(message.request_id));
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(String(message.request_id));
          pending.resolve(message);
        }
      } else if (message.type === "error" && !this.connected && !message.request_id && transientRefusals.has(String(message.error?.code))) {
        if (++this.#refusals === REFUSALS_REPORTED) {
          const body = message.error;
          this.emit("error", new MiniEngineError(body.message || "Verbinden lukt nog niet.", body.code));
        }
        socket.close();
      } else if (message.type === "error") {
        const body = message.error;
        const error = new MiniEngineError(body?.message || "Verzoek mislukt.", body?.code);
        const pending = this.pending.get(String(message.request_id));
        if (pending) {
          clearTimeout(pending.timer);
          this.pending.delete(String(message.request_id));
          pending.reject(error);
        }
        this.emit("error", error);
        if (!this.connected && !message.request_id) this.close();
      } else if (message.type === "closed") {
        const reason = String(message.reason);
        if (transientReasons.has(reason)) {
          if (reason === "rate_limit") this.cooldown = 1200;
          socket.close();
        } else {
          this.close();
          this.emit("closed", reason);
        }
      } else if (message.type === "action") this.emit("action", message);
      else if (message.type === "timer.fired") this.#timerFired({ id: String(message.id), deadline: Number(message.deadline) || 0, data: message.data ?? null });
      else if (message.type === "sealed.revealed") this.#sealedRevealed(String(message.id), Number(message.started_at) || 0);
      else if (message.type === "rt.throttled") this.emit("throttled", { dropped: Number(message.dropped) || 0 });
      else if (message.type === "achievement" && message.achievement && typeof message.achievement === "object") {
        this.emit("achievement", { player_id: String(message.player_id), achievement: message.achievement });
      } else if (typeof message.type === "string" && message.type.startsWith("rt.")) this.live.receive(message);
    };
    socket.onerror = () => {
    };
    socket.onclose = () => this.#lost(socket);
  }
  /** The connection went: reject what waits, and connect again after the backoff or as soon as the page is back in view. */
  #lost(socket) {
    if (this.socket !== socket) return;
    this.socket = void 0;
    this.connected = false;
    this.#unprobe();
    this.live.drop();
    this.#waking = null;
    this.#sync.stop();
    this.rejectPending(new MiniEngineError("Verbinding verbroken. Probeer opnieuw zodra je verbonden bent.", "disconnected"));
    if (this.stopped) return;
    this.emit("status", "reconnecting");
    const delay = Math.max(this.cooldown, Math.min(15e3, (this.options.reconnectDelay ?? 500) * 2 ** Math.min(this.attempt++, 6)));
    this.#earliest = Date.now() + this.cooldown;
    this.cooldown = 0;
    this.retry = setTimeout(() => this.open(), delay + Math.random() * delay * 0.2);
  }
  /** At least once from the engine, at most once per client to the game; then confirmed, also a repeat. */
  #timerFired(fired) {
    const key = `${fired.id}\0${fired.deadline}`;
    if (!this.#fired.has(key)) {
      this.#fired.add(key);
      if (this.#fired.size > 1024) {
        const oldest = this.#fired.values().next().value;
        if (oldest !== void 0) this.#fired.delete(oldest);
      }
      this.emit("timer", fired);
    }
    this.sendRealtime({ type: "timer.ack", id: fired.id, deadline: fired.deadline, request_id: `timer-${++this.serial}` });
  }
  /**
   * At least once from the engine, at most once per client to the game, with the submissions from the snapshot that came first;
   * then confirmed, also a repeat. One for an envelope that was cleared or started again since is only confirmed.
   */
  #sealedRevealed(id, startedAt) {
    const key = `${id}\0${startedAt}`;
    const envelope = this.room?.sealed && Object.hasOwn(this.room.sealed, id) ? this.room.sealed[id] : void 0;
    if (envelope?.started_at === startedAt && envelope.status !== "revealed") return;
    if (!this.#revealed.has(key) && envelope?.started_at === startedAt) {
      this.#revealed.add(key);
      if (this.#revealed.size > 1024) {
        const oldest = this.#revealed.values().next().value;
        if (oldest !== void 0) this.#revealed.delete(oldest);
      }
      const entries = { ...envelope.entries ?? {} };
      this.emit("sealed", {
        id,
        started_at: startedAt,
        reason: envelope.reason ?? "host",
        data: envelope.data ?? null,
        entries,
        players: [...envelope.players],
        missing: envelope.players.filter((player) => !Object.hasOwn(entries, player))
      });
    }
    this.sendRealtime({ type: "sealed.ack", id, started_at: startedAt, request_id: `sealed-${++this.serial}` });
  }
  rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }
  sendRealtime(frame) {
    if (!this.connected || this.socket?.readyState !== 1) return false;
    try {
      this.socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }
  request(type, payload = {}) {
    if (!this.connected || this.socket?.readyState !== 1) return Promise.reject(new MiniEngineError("Je bent nog niet verbonden.", "not_connected"));
    const request_id = String(++this.serial);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(request_id);
        reject(new MiniEngineError("Geen bevestiging ontvangen. Controleer de actuele spelstand voordat je opnieuw probeert.", "request_timeout"));
      }, this.options.requestTimeout ?? 1e4);
      this.pending.set(request_id, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify({ ...payload, type, request_id }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(request_id);
        reject(error);
      }
    });
  }
  action(name, data = {}, { actionId: id = actionId() } = {}) {
    if (!id || id.length > 64) return Promise.reject(new MiniEngineError("actionId must contain 1\u201364 characters.", "invalid_action_id"));
    return this.request("action", { name, data, action_id: id });
  }
  setState(state) {
    return this.request("set_state", { ...state });
  }
  lifecycle(status) {
    return this.request("lifecycle", { status });
  }
  setSettings(settings) {
    return this.request("settings", { expected_version: this.room?.version, settings });
  }
  ready(ready = true) {
    return this.request("ready", { ready });
  }
  configure(config) {
    return this.request("configure", { expected_version: this.room?.version, config });
  }
  /** Host of a browser-host game: grant a declared achievement to a seated player with an account. Awarding twice still acks. */
  award(playerId, achievementId) {
    return this.request("award", { player_id: playerId, achievement_id: achievementId });
  }
  waitForSnapshot(predicate = () => true, { timeout = this.options.requestTimeout ?? 1e4, signal } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    if (this.connected && this.room && predicate(this.room)) return Promise.resolve(this.room);
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        off();
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        this.waiters.delete(fail);
      };
      const fail = (error) => {
        cleanup();
        reject(error);
      };
      const abort = () => fail(signal?.reason ?? new DOMException("Aborted", "AbortError"));
      const off = this.on("snapshot", (room) => {
        try {
          if (predicate(room)) {
            cleanup();
            resolve(room);
          }
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
      });
      const timer = setTimeout(() => fail(new MiniEngineError("Timed out waiting for a snapshot.", "snapshot_timeout")), timeout);
      signal?.addEventListener("abort", abort, { once: true });
      this.waiters.add(fail);
    });
  }
  close() {
    this.stopped = true;
    clearTimeout(this.retry);
    this.connected = false;
    const error = new MiniEngineError("Verbinding gesloten.", "closed");
    this.rejectPending(error);
    this.live.clear();
    this.#sync.release();
    this.#listen(false);
    if (!this.#wanted) {
      this.#wanted = true;
      this.#looking = false;
      this.#by = "game";
      this.#shell(true);
      this.#announce();
    }
    for (const fail of [...this.waiters]) fail(error);
    const socket = this.socket;
    this.socket = void 0;
    socket?.close();
    this.emit("status", "disconnected");
  }
};

// src/session.ts
var sessionKey = (code, role) => `mini-engine:${normalizeCode(code)}:${role}`;
function saveSession(session, storage = globalThis.sessionStorage) {
  storage.setItem(sessionKey(session.code, session.role), JSON.stringify({ ...session, code: normalizeCode(session.code) }));
}
function loadSession(code, role, storage = globalThis.sessionStorage) {
  try {
    const value = JSON.parse(storage.getItem(sessionKey(code, role)) ?? "null");
    return value && normalizeCode(value.code) === normalizeCode(code) && value.role === role && typeof value.token === "string" && value.token.length > 0 ? value : null;
  } catch {
    return null;
  }
}
function removeSession(code, role, storage = globalThis.sessionStorage) {
  storage.removeItem(sessionKey(code, role));
}

// src/game.ts
var GameRejection = class extends Error {
  reason;
  action;
  details;
  constructor(reason, { action = "", details = null } = {}) {
    super(`${action ? `${action}: ` : ""}${reason}`);
    this.name = "GameRejection";
    this.reason = reason;
    this.action = action;
    this.details = details;
  }
};
var MAX_STATE_BYTES = 65536;
var MAX_REALTIME_BYTES = 2048;
var HOOKS = ["join", "leave", "settings", "timer", "sealed"];
var NAME = /^[A-Za-z0-9_.-]{1,64}$/;
var SEAL_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
var SEAL_OPTIONS = ["players", "ms", "data", "reveal", "once", "max_bytes"];
var MIN_SEAL_MS = 1e3;
var MAX_SEAL_MS = 6048e5;
var MAX_SEAL_DATA_BYTES = 256;
var MAX_SEAL_DEPTH = 64;
var MAX_SUBMISSION_BYTES = 8192;
var SEAL_KEY = "me:";
var REJECTED = "me:reject";
var checked = /* @__PURE__ */ new WeakSet();
var isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
var toError = (error) => error instanceof Error ? error : new Error(String(error));
var byteLength = (value) => new TextEncoder().encode(JSON.stringify(value)).length;
function json(value, path, depth = 0) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (depth > 64) throw new TypeError(`${path} is nested more than 64 levels deep.`);
  if (Array.isArray(value)) return value.map((item, index) => {
    if (item === void 0) throw new TypeError(`${path}[${index}] is undefined; use null.`);
    return json(item, `${path}[${index}]`, depth + 1);
  });
  if (isObject(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.keys(value).sort().filter((key) => value[key] !== void 0).map((key) => [key, json(value[key], `${path}.${key}`, depth + 1)]));
  }
  const kind = typeof value === "object" ? value.constructor?.name ?? "object" : String(value);
  throw new TypeError(`${path} is ${kind}: state holds only plain objects, arrays, strings, finite numbers, booleans and null.`);
}
function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => same(item, b[index]));
  if (!isObject(a) || !isObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && same(a[key], b[key]));
}
function freeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const item of Object.values(value)) freeze(item);
  }
  return value;
}
var dataOf = (value) => isObject(value) ? json(value, "data") : {};
function draw(rng) {
  const [a = 0, b = 0, c = 0, d = 0] = rng;
  const t = (a + b | 0) + d | 0;
  rng[0] = (b ^ b >>> 9) >>> 0;
  rng[1] = c + (c << 3) >>> 0;
  rng[2] = ((c << 21 | c >>> 11) + t | 0) >>> 0;
  rng[3] = d + 1 >>> 0;
  return (t >>> 0) / 4294967296;
}
function seedOf(seed) {
  let rng;
  if (Array.isArray(seed)) rng = seed.map((word) => word >>> 0);
  else {
    const text = String(seed);
    let [h1, h2, h3, h4] = [1779033703, 3144134277, 1013904242, 2773480762];
    for (let i = 0; i < text.length; i++) {
      const k = text.charCodeAt(i);
      h1 = h2 ^ Math.imul(h1 ^ k, 597399067);
      h2 = h3 ^ Math.imul(h2 ^ k, 2869860233);
      h3 = h4 ^ Math.imul(h3 ^ k, 951274213);
      h4 = h1 ^ Math.imul(h4 ^ k, 2716044179);
    }
    rng = [h1, h2, h3, h4].map((word) => word >>> 0);
  }
  for (let i = 0; i < 15; i++) draw(rng);
  return rng;
}
function randomWords() {
  const words = new Uint32Array(4);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(words);
  else for (let i = 0; i < 4; i++) words[i] = Math.floor(Math.random() * 4294967296);
  return [...words];
}
var randomToken = () => randomWords().map((word) => word.toString(36)).join("");
function decode(value) {
  if (!isObject(value) || value.me !== 1 || !Array.isArray(value.rng) || value.rng.length !== 4 || typeof value.seq !== "number") return null;
  if (!Array.isArray(value.seats) || !isObject(value.timers)) return null;
  const stored = value;
  const decoded = { ...stored, token: typeof stored.token === "string" ? stored.token : "", effects: Array.isArray(stored.effects) ? stored.effects : [] };
  if (!isObject(decoded.sealed)) delete decoded.sealed;
  return decoded;
}
function depthOf(value) {
  let deepest = 0;
  const stack = [[value, 0]];
  while (stack.length) {
    const [item, depth] = stack.pop();
    if (item === null || typeof item !== "object") continue;
    deepest = Math.max(deepest, depth + 1);
    for (const child of Array.isArray(item) ? item : Object.values(item)) stack.push([child, depth + 1]);
  }
  return deepest;
}
var namedSeats = (pending, env) => {
  const seats = env.players.map((player) => player.id);
  return pending.start.players ? pending.start.players.filter((player) => seats.includes(player)) : seats;
};
var emptyEnvelope = (id, pending, players, reason, error) => freeze({ id, data: json(pending.start.data ?? null, `sealed ${id} data`), reason, ...error ? { error } : {}, entries: {}, players: [...players], missing: [...players] });
var sealedOf = (work) => Object.keys(work.sealed).length ? { sealed: work.sealed } : {};
function envelopeOf(id, live) {
  const entries = json(live.entries ?? {}, `sealed ${id}`);
  const players = live.players.map(String);
  return freeze({ id, data: json(live.data ?? null, `sealed ${id} data`), reason: live.reason ?? "host", entries, players, missing: players.filter((player) => !Object.hasOwn(entries, player)) });
}
function context(env, work, action, actor) {
  return Object.freeze({
    players: env.players,
    hostPlayerId: env.hostPlayerId,
    settings: env.settings,
    gameData: env.gameData,
    set: env.set,
    now: env.now,
    actor,
    random: () => draw(work.rng),
    shuffle(items) {
      const list = [...items];
      for (let i = list.length - 1; i > 0; i--) {
        const j = Math.floor(draw(work.rng) * (i + 1));
        [list[i], list[j]] = [list[j], list[i]];
      }
      return list;
    },
    reject(reason, details = null) {
      throw new GameRejection(String(reason), { action, details: json(details, "details") });
    },
    timer(id, ms, data = null) {
      if (typeof id !== "string" || !NAME.test(id)) throw new TypeError(`ctx.timer: id "${id}" must be 1\u201364 of A\u2013Z a\u2013z 0\u20139 _ . -`);
      if (typeof ms !== "number" || !Number.isFinite(ms)) throw new TypeError(`ctx.timer: ${id} needs a number of ms.`);
      const at = env.now + Math.max(0, Math.round(ms));
      work.timers[id] = { at, data: json(data, `timer ${id}`) };
      return at;
    },
    clearTimer(id) {
      delete work.timers[id];
    },
    seal(id, options = {}) {
      const fail = (message) => {
        throw new TypeError(`ctx.seal: ${message}`);
      };
      if (typeof id !== "string" || !SEAL_NAME.test(id)) fail(`id "${id}" must be 1\u201364 of A\u2013Z a\u2013z 0\u20139 _ . : -`);
      if (!isObject(options)) fail(`${id} takes an object of options.`);
      for (const key of Object.keys(options)) if (!SEAL_OPTIONS.includes(key)) fail(`${id} has no option "${key}"; use ${SEAL_OPTIONS.join(", ")}.`);
      const { players, ms, data = null, reveal = "host", once = false, max_bytes: maxBytes } = options;
      if (players !== void 0 && (!Array.isArray(players) || !players.length || players.some((player) => typeof player !== "string"))) fail(`${id}.players must be a list of one or more seat ids.`);
      if (players && new Set(players).size !== players.length) fail(`${id}.players names a seat twice.`);
      const stranger = players?.find((player) => !env.players.some((seat) => seat.id === player));
      if (stranger !== void 0) fail(`${id}.players names ${stranger}, who has no seat in ctx.players.`);
      if (maxBytes !== void 0 && (!Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_SUBMISSION_BYTES)) fail(`${id}.max_bytes must be a whole number from 1 to ${MAX_SUBMISSION_BYTES}.`);
      if (ms !== void 0 && (typeof ms !== "number" || !Number.isFinite(ms) || Math.round(ms) < MIN_SEAL_MS || Math.round(ms) > MAX_SEAL_MS)) fail(`${id}.ms must be ${MIN_SEAL_MS} to ${MAX_SEAL_MS} (1 s to 7 days).`);
      if (reveal !== "host" && reveal !== "all") fail(`${id}.reveal is 'host' or 'all'.`);
      if (typeof once !== "boolean") fail(`${id}.once must be true or false.`);
      if (depthOf(data) > MAX_SEAL_DEPTH) fail(`${id}.data nests more than ${MAX_SEAL_DEPTH} levels deep.`);
      const value = json(data, `seal ${id} data`);
      if (byteLength(value) > MAX_SEAL_DATA_BYTES) fail(`${id}.data is more than ${MAX_SEAL_DATA_BYTES} bytes; every role sees it, so keep it small.`);
      const start = { data: value, reveal, once };
      if (maxBytes !== void 0) start.max_bytes = maxBytes;
      if (players) start.players = [...players];
      if (ms !== void 0) start.ms = Math.round(ms);
      work.sealed[id] = { key: `me:${work.seq}.${work.seals++}`, start };
    },
    reveal(id) {
      const pending = Object.hasOwn(work.sealed, id) ? work.sealed[id] : void 0;
      if (pending && !pending.open) work.sealed[id] = { ...pending, open: true };
    },
    award(playerId, achievementId) {
      work.effects.push({ type: "award", player_id: String(playerId), achievement_id: String(achievementId) });
    },
    finish() {
      if (!work.effects.some((effect) => effect.type === "finish")) work.effects.push({ type: "finish" });
    }
  });
}
function apply(env, work, action, actor, call2) {
  const saved = { rng: [...work.rng], timers: { ...work.timers }, effects: work.effects.length, sealed: { ...work.sealed } };
  try {
    const draft = json(work.state, "state");
    const result = call2(draft, context(env, work, action, actor));
    work.state = json(result === void 0 ? draft : result, "state");
    return { rejection: null, fault: null };
  } catch (error) {
    Object.assign(work, { rng: saved.rng, timers: saved.timers, effects: work.effects.slice(0, saved.effects), sealed: saved.sealed });
    return error instanceof GameRejection ? { rejection: error, fault: null } : { rejection: null, fault: toError(error) };
  }
}
function play(def, stored, env, step) {
  const seats = env.players.map((player) => player.id);
  const faults = [];
  if (step.kind === "setup") {
    const work2 = { state: null, rng: [...step.seed], timers: {}, effects: [], sealed: {}, seq: 1, seals: 0 };
    const result = apply(env, work2, "setup", null, (_draft, ctx) => {
      const first = def.setup(ctx);
      if (first === void 0) throw new TypeError("setup(ctx) returned nothing; return the first state.");
      return first;
    });
    if (result.fault) faults.push(result.fault);
    const failed = result.rejection ?? (result.fault ? new GameRejection("error", { action: "setup" }) : null);
    const effects2 = failed ? [] : work2.effects.map((effect, index) => ({ ...effect, id: `1.${index}` }));
    const next2 = { me: 1, state: work2.state, rng: work2.rng, seq: 1, token: "", seats, settings: json(env.settings, "settings"), timers: work2.timers, effects: effects2, ...failed ? {} : sealedOf(work2) };
    return { stored: next2, effects: effects2, changed: !failed, rejection: failed, faults };
  }
  if (!stored) throw new Error("This room has no game state yet.");
  const work = { state: stored.state, rng: [...stored.rng], timers: { ...stored.timers }, effects: [], sealed: { ...stored.sealed ?? {} }, seq: stored.seq + 1, seals: 0 };
  const on = def.on ?? {};
  const hook = (action, actor, call2) => {
    const { fault } = apply(env, work, action, actor, call2);
    if (fault) faults.push(fault);
  };
  for (const id of stored.seats) if (!seats.includes(id) && on.leave) hook("leave", id, (draft, ctx) => on.leave(draft, ctx));
  for (const id of seats) if (!stored.seats.includes(id) && on.join) hook("join", id, (draft, ctx) => on.join(draft, ctx));
  if (!same(stored.settings, env.settings) && on.settings) hook("settings", null, (draft, ctx) => on.settings(draft, ctx));
  const settled = [];
  for (const [id, pending] of Object.entries(work.sealed)) {
    const live = env.sealed && Object.hasOwn(env.sealed, id) ? env.sealed[id] : void 0;
    if (step.kind === "sealfail" && step.id === id && step.key === pending.key) settled.push([id, emptyEnvelope(id, pending, namedSeats(pending, env), "failed", step.error), 0]);
    else if (live?.key === pending.key) {
      if (live.status === "revealed") settled.push([id, envelopeOf(id, live), live.revealed_at ?? 0]);
    } else if (!namedSeats(pending, env).length) settled.push([id, emptyEnvelope(id, pending, [], "complete"), 0]);
  }
  settled.sort(([a, , x], [b, , y]) => x - y || (a < b ? -1 : 1));
  for (const [id, envelope] of settled) {
    delete work.sealed[id];
    if (on.sealed) hook("sealed", null, (draft, ctx) => on.sealed(draft, envelope, ctx));
  }
  let rejection = null;
  if (step.kind === "action" || step.kind === "command") {
    const rules = (step.kind === "action" ? def.actions : def.commands) ?? {};
    const rule = Object.hasOwn(rules, step.name) && typeof rules[step.name] === "function" ? rules[step.name] : null;
    if (!rule) rejection = new GameRejection("unknown_action", { action: step.name });
    else if (step.kind === "action" && !seats.includes(step.actor ?? "")) rejection = new GameRejection("not_a_player", { action: step.name });
    else {
      const result = apply(env, work, step.name, step.actor, (draft, ctx) => rule(draft, step.data, ctx));
      if (result.fault) faults.push(result.fault);
      rejection = result.rejection ?? (result.fault ? new GameRejection("error", { action: step.name }) : null);
    }
  } else if (step.kind === "timer") {
    const due = Object.entries(work.timers).filter(([, timer]) => timer.at <= env.now).sort(([a, x], [b, y]) => x.at - y.at || (a < b ? -1 : 1))[0];
    if (due) {
      const [id, timer] = due;
      delete work.timers[id];
      if (on.timer) hook(id, null, (draft, ctx) => on.timer(draft, { id, data: timer.data }, ctx));
    }
  }
  const seq = stored.seq + 1;
  const effects = work.effects.map((effect, index) => ({ ...effect, id: `${seq}.${index}` }));
  const next = { me: 1, state: work.state, rng: work.rng, seq, token: "", seats, settings: json(env.settings, "settings"), timers: work.timers, effects: effects.length ? effects : stored.effects, ...sealedOf(work) };
  const bare = (value) => ({ ...value, seq: 0, token: "" });
  const changed = effects.length > 0 || !same(bare(stored), bare(next));
  return { stored: changed ? next : stored, effects, changed, rejection, faults };
}
function project(def, stored, env, previous) {
  const faults = [];
  const state = freeze(json(stored.state, "state"));
  const view = def.view;
  const ctx = { players: env.players, hostPlayerId: env.hostPlayerId, settings: env.settings, gameData: env.gameData, set: env.set, now: env.now };
  let public_state;
  try {
    public_state = json(view.public(state, ctx), "public view");
  } catch (error) {
    faults.push(toError(error));
    public_state = json(previous?.public_state ?? {}, "public_state");
  }
  const player_states = {};
  for (const player of env.players) {
    try {
      const own = view.player?.(state, player.id, ctx);
      if (own !== void 0) player_states[player.id] = json(own, `view of ${player.id}`);
    } catch (error) {
      faults.push(toError(error));
      const kept = previous?.player_states?.[player.id];
      if (kept !== void 0) player_states[player.id] = json(kept, `player_states.${player.id}`);
    }
  }
  return { layers: { public_state, host_state: stored, player_states }, faults };
}
var bytes = (update) => byteLength({ public: update.public_state, host: update.host_state ?? null, players: update.player_states ?? {} });
function defineGame(definition) {
  if (!isObject(definition)) throw new TypeError("defineGame needs an object: { setup, actions, view }.");
  if (checked.has(definition)) return definition;
  const fail = (message) => {
    throw new TypeError(`defineGame: ${message}`);
  };
  const known = ["gameData", "setup", "actions", "commands", "view", "on"];
  for (const key of Object.keys(definition)) if (!known.includes(key)) fail(`unknown field "${key}"; use ${known.join(", ")}.`);
  if (typeof definition.setup !== "function") fail("setup(ctx) is missing; it returns the first state.");
  if (typeof definition.view?.public !== "function") fail("view.public(state) is missing; it decides what everyone sees. Write public: state => state to make all of it public.");
  if (definition.gameData !== void 0 && typeof definition.gameData !== "function") fail("gameData must be a function (raw) => data.");
  const group = (name, value, names) => {
    if (value === void 0) return;
    if (!isObject(value)) fail(`${name} must be an object of functions.`);
    for (const [key, rule] of Object.entries(value)) {
      if (names ? !names.includes(key) : !NAME.test(key)) fail(`${name}.${key}: ${names ? `use ${names.join(", ")}` : "names are 1\u201364 of A\u2013Z a\u2013z 0\u20139 _ . -"}.`);
      if (typeof rule !== "function") fail(`${name}.${key} must be a function.`);
    }
  };
  group("actions", definition.actions, null);
  group("commands", definition.commands, null);
  group("view", definition.view, ["public", "player"]);
  group("on", definition.on, HOOKS);
  checked.add(definition);
  return definition;
}
var UNSURE = /* @__PURE__ */ new Set(["disconnected", "not_connected", "request_timeout", "closed"]);
var RETRY = /* @__PURE__ */ new Set(["version_conflict", "invalid_request", ...UNSURE]);
var QUIET_AWARDS = /* @__PURE__ */ new Set(["not_eligible", "rate_limit"]);
var codeOf = (error) => String(error?.code ?? "");
function runGame(client, definition, options = {}) {
  const def = defineGame(definition);
  const now = options.now ?? (() => Date.now());
  const report = (error) => (options.onError ?? ((e) => console.error(e)))(toError(error));
  const listeners = /* @__PURE__ */ new Set();
  const tell = (rejection) => {
    for (const fn of [...listeners]) {
      try {
        fn(rejection);
      } catch (error) {
        console.error(error);
      }
    }
  };
  const send = (playerId, rejection) => {
    const reason = rejection.reason.slice(0, 64);
    let payload = { action: rejection.action.slice(0, 64), reason, details: rejection.details };
    if (byteLength(payload) > MAX_REALTIME_BYTES) payload = { ...payload, details: null };
    client.realtime.emit(REJECTED, payload, { to: [playerId] });
  };
  const refuse = (asker, rejection) => {
    if (asker === "page") tell(rejection);
    else if (asker) send(asker.player, rejection);
  };
  let queue = Promise.resolve();
  const enqueue = (task) => {
    const run = queue.then(task);
    queue = run.catch(report);
    return run;
  };
  let loaded = null;
  const gameData = () => {
    if (!def.gameData) return Promise.resolve(null);
    loaded ??= Promise.resolve().then(() => options.loadGameData?.() ?? new ApiClient().gameData(client.code, client.token)).then((raw) => def.gameData(raw, { set: client.room?.set ? { ...client.room.set } : null })).catch((error) => {
      loaded = null;
      throw error;
    });
    return loaded;
  };
  let timer;
  let syncing = false;
  let stopped = false;
  const isHost = () => client.room?.you.role === "host";
  const arm = (stored) => {
    clearTimeout(timer);
    timer = void 0;
    const due = stored ? Math.min(...Object.values(stored.timers).map((entry) => entry.at)) : Infinity;
    if (stopped || !Number.isFinite(due)) return;
    timer = setTimeout(() => enqueue(() => step({ kind: "timer" })), Math.min(2147483647, Math.max(0, due - now())));
  };
  const done = /* @__PURE__ */ new Set();
  const sealing = /* @__PURE__ */ new Set();
  const sealFailed = /* @__PURE__ */ new Set();
  const runSeals = () => {
    const room = client.room;
    const stored = decode(room?.host_state);
    if (stopped || !room || room.you.role !== "host" || room.status !== "running" || !stored) return;
    const waiting = stored.sealed ?? {};
    const once = (mark, call2, failed) => {
      if (sealing.has(mark) || sealFailed.has(mark)) return;
      sealing.add(mark);
      call2().then(() => {
        sealing.delete(mark);
      }, (error) => {
        sealing.delete(mark);
        if (UNSURE.has(codeOf(error))) return;
        sealFailed.add(mark);
        report(error);
        failed?.(codeOf(error) || "failed");
      });
    };
    for (const [id, live] of Object.entries(room.sealed ?? {})) {
      if (live?.status === "revealed" && live.key?.startsWith(SEAL_KEY) && !Object.hasOwn(waiting, id)) once(`clear:${id}:${live.started_at}`, () => client.sealed.clear(id));
    }
    for (const [id, pending] of Object.entries(waiting)) {
      const live = room.sealed && Object.hasOwn(room.sealed, id) ? room.sealed[id] : void 0;
      if (live?.key !== pending.key) {
        const seats = new Set(room.players.map((player) => player.id));
        const start = { ...pending.start, key: pending.key };
        if (start.players) start.players = start.players.filter((player) => seats.has(player));
        if (start.players ? !start.players.length : !seats.size) continue;
        once(`start:${pending.key}`, () => client.sealed.start(id, start), (error) => {
          void enqueue(() => step({ kind: "sealfail", id, key: pending.key, error }));
        });
      } else if (pending.open && live.status === "sealed") once(`reveal:${pending.key}`, () => client.sealed.reveal(id));
    }
  };
  const runEffects = async () => {
    runSeals();
    const room = client.room;
    const stored = decode(room?.host_state);
    if (stopped || !room || room.status !== "running" || !stored) return;
    for (const effect of stored.effects) {
      const key = `${room.round_id ?? ""}:${effect.id}`;
      if (stopped || done.has(key)) continue;
      done.add(key);
      if (effect.type === "finish") {
        if (client.room?.status !== "running") continue;
        await client.lifecycle("finished").catch((error) => {
          if (UNSURE.has(codeOf(error))) done.delete(key);
          else report(error);
        });
      } else if (client.room?.players.find((player) => player.id === effect.player_id)?.account_id) {
        client.award(effect.player_id, effect.achievement_id).catch((error) => {
          if (UNSURE.has(codeOf(error))) done.delete(key);
          else if (!QUIET_AWARDS.has(codeOf(error))) report(error);
        });
      }
    }
  };
  const viewFaults = /* @__PURE__ */ new Set();
  const settle = ({ outcome, views }) => {
    outcome.faults.forEach(report);
    for (const fault of views) {
      const key = `${fault.name}: ${fault.message}`;
      if (!viewFaults.has(key)) {
        viewFaults.add(key);
        report(fault);
      }
    }
  };
  async function step(input, asker = null) {
    const named = input.kind === "action" || input.kind === "command";
    const sent = /* @__PURE__ */ new Map();
    for (let tries = 0; ; ) {
      let data = null;
      try {
        if (client.room?.status === "running") data = await gameData();
      } catch (error) {
        report(error);
        if (named) refuse(asker, new GameRejection("failed", { action: input.name }));
        return;
      }
      const room = client.room;
      if (stopped || !room || room.you.role !== "host") return;
      if (room.status !== "running") {
        arm(null);
        if (named) refuse(asker, new GameRejection("not_running", { action: input.name }));
        return;
      }
      const stored = decode(room.host_state);
      const setup = !stored;
      let outcome;
      let env;
      try {
        env = {
          players: freeze(room.players.map((player) => ({ ...player }))),
          hostPlayerId: room.host_player_id ?? null,
          settings: freeze(json(room.settings, "settings")),
          gameData: data,
          set: room.set ? freeze({ ...room.set }) : null,
          now: now(),
          sealed: room.sealed ? freeze(json(room.sealed, "sealed")) : null
        };
        outcome = play(def, stored, env, setup ? { kind: "setup", seed: seedOf(randomWords()) } : input);
      } catch (error) {
        report(error);
        if (named) refuse(asker, new GameRejection("error", { action: input.name }));
        return;
      }
      if (setup && outcome.rejection) {
        outcome.faults.forEach(report);
        tell(outcome.rejection);
        await client.lifecycle("finished").catch(report);
        return;
      }
      if (!outcome.changed) {
        outcome.faults.forEach(report);
        if (outcome.rejection) refuse(asker, outcome.rejection);
        await runEffects();
        return arm(stored);
      }
      outcome.stored = { ...outcome.stored, token: randomToken() };
      const { layers, faults: views } = project(def, outcome.stored, env, room);
      const update = { expected_version: room.version, ...layers };
      let attempt = { outcome, views };
      if (bytes(update) > MAX_STATE_BYTES) {
        settle(attempt);
        report(new MiniEngineError(`De spelstand is groter dan 64 KiB (${bytes(update)} bytes).`, "state_too_large"));
        if (named) refuse(asker, new GameRejection("error", { action: input.name }));
        return;
      }
      sent.set(outcome.stored.token, attempt);
      try {
        await client.setState(update);
      } catch (error) {
        const code = codeOf(error);
        const fresh = RETRY.has(code) && await client.waitForSnapshot((next) => next !== room, { timeout: UNSURE.has(code) ? 15e3 : 5e3 }).then(() => true, () => false);
        const latest = decode(client.room?.host_state);
        const landed = latest && sent.get(latest.token);
        if (landed) attempt = landed;
        else if (fresh && ++tries <= 3) continue;
        else {
          settle(attempt);
          report(error);
          if (named) refuse(asker, new GameRejection("failed", { action: input.name }));
          return arm(latest);
        }
      }
      settle(attempt);
      outcome = attempt.outcome;
      await runEffects();
      if (setup) {
        sent.clear();
        tries = 0;
        continue;
      }
      if (outcome.rejection) refuse(asker, outcome.rejection);
      return arm(decode(client.room?.host_state) ?? outcome.stored);
    }
  }
  const sync = () => {
    if (syncing || stopped) return;
    syncing = true;
    void enqueue(() => {
      syncing = false;
      return step({ kind: "sync" });
    });
  };
  const move = (kind, name, actor, raw, asker) => enqueue(() => {
    let data;
    try {
      data = dataOf(raw);
    } catch {
      refuse(asker, new GameRejection("invalid_data", { action: name }));
      return Promise.resolve();
    }
    return step({ kind, name, actor, data }, asker);
  });
  const offs = [
    client.on("snapshot", (room) => {
      if (room.you.role !== "host" || stopped) return;
      if (room.status !== "running") return arm(null);
      sync();
    }),
    client.on("action", (action) => {
      if (!isHost() || stopped) return;
      const player = String(action.player_id);
      void move("action", String(action.name), player, action.data, { player });
    }),
    client.realtime.on(REJECTED, (data, from) => {
      if (from.role !== "host" || !isObject(data)) return;
      tell(new GameRejection(String(data.reason), { action: String(data.action ?? ""), details: data.details ?? null }));
    })
  ];
  if (client.room?.you.role === "host" && client.room.status === "running") sync();
  let copied = { from: void 0, state: null };
  return {
    act(name, data = {}) {
      const room = client.room;
      if (!room || room.you.role !== "host") return client.action(name, data).then(() => {
      });
      const own = room.you.player_id;
      if (!own) {
        tell(new GameRejection("no_seat", { action: name }));
        return Promise.resolve();
      }
      return move("action", name, own, data, "page");
    },
    command(name, data = {}) {
      if (!isHost()) return Promise.reject(new GameRejection("host_only", { action: name }));
      return move("command", name, client.room?.you.player_id ?? null, data, "page");
    },
    submit(id, value) {
      return client.sealed.submit(id, value).then(() => {
      });
    },
    onReject(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    get state() {
      const stored = isHost() ? client.room?.host_state : void 0;
      if (copied.from !== stored) copied = { from: stored, state: freeze(json(decode(stored)?.state ?? null, "state")) };
      return copied.state;
    },
    privateState() {
      const room = client.room;
      if (!room) return null;
      const own = room.you.role === "host" ? room.player_states?.[room.you.player_id ?? ""] : room.private_state;
      return own ?? null;
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      for (const off of offs) off();
      listeners.clear();
    }
  };
}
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
    let checked2;
    try {
      checked2 = dataOf(data);
    } catch {
      throw new GameRejection("invalid_data", { action: name });
    }
    return run({ kind, name, actor, data: checked2 });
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
      if (depthOf(value) > MAX_SEAL_DEPTH) refuse("invalid_request", "Een inzending mag hoogstens 64 niveaus diep zijn.");
      const entry = json(value, "submission");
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
  ApiClient,
  GameRejection,
  MiniEngine,
  MiniEngineError,
  createRoom,
  defineGame,
  endpoint,
  getGames,
  http,
  joinRoom,
  loadSession,
  normalizeCode,
  removeSession,
  runGame,
  saveSession,
  sessionKey,
  testGame
};
