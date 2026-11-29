import { randomUUID } from 'node:crypto';
import { unwatchFile, watch, watchFile } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { basename, relative, sep } from 'node:path';
import { CliError } from '../errors.mjs';
import { Chaos } from './chaos.mjs';
import { DevEngine } from './engine.mjs';
import { bad, conflict, EngineError, notFound } from './errors.mjs';
import { createApp } from './http.mjs';
import { describeLeak, LEAK_FILE, loadLeakRules } from './leaks.mjs';
import { mediaFolder, readMedia, setImageChecker } from './media.mjs';
import { loadPackage } from './package.mjs';
import { validateSetContent } from './schema.mjs';

export const NAMES = ['Dani', 'Sander', 'Kevin', 'Jelmer', 'Hessel', 'Pim'];
export const MAX_PHONES = 8;
const RELOAD_DELAY = 120;
/** Why an envelope opened, for the terminal. */
const SEALED_REASONS = { complete: 'iedereen leverde in', deadline: 'de tijd is om', host: 'de spelleider opende hem' };

export async function loadSet(path, metadata, id) {
  const name = basename(path);
  let text;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new CliError(`Kan ${name} niet lezen.`, { hint: 'Controleer het pad bij --set.' });
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new CliError(`${name} is geen geldige JSON: ${error.message}`);
  }
  if (!metadata.set_kinds.length) return { set: null, data, override: true };
  const title = [...name.replace(/\.json$/i, '').trim()].slice(0, 80).join('') || 'Eigen set';
  const problems = [];
  const image = setImageChecker(path);
  for (const kind of metadata.set_kinds) {
    try {
      validateSetContent(metadata, kind.id, data, image);
      return { set: { id, kind: kind.id, title }, data, override: false };
    } catch (error) {
      problems.push(`${kind.id}: ${error.message}`);
    }
  }
  if (problems.length === 1) throw new CliError(`${name} past niet bij set-soort ${problems[0]}`);
  throw new CliError(`${name} past bij geen enkele set-soort van deze game:\n  ${problems.join('\n  ')}`);
}

class DevProject {
  constructor(pkg, setFile, chosen, setId, leakRules) {
    this.pkg = pkg;
    this.leakRules = leakRules;
    /** Goes up with every reload, also of .meleaks alone: the leaks found so far are then reported and marked again. */
    this.leakVersion = 0;
    this.setFile = setFile;
    this.setId = setId;
    this.chosen = chosen;
    this.problem = null;
    this.generation = 0;
  }

  static async load(dir, setFile) {
    const pkg = await loadPackage(dir);
    const setId = randomUUID();
    const chosen = setFile ? await loadSet(setFile, pkg.metadata, setId) : null;
    return new DevProject(pkg, setFile, chosen, setId, await loadLeakRules(dir));
  }

  get metadata() {
    return this.pkg.metadata;
  }

  get data() {
    return this.chosen?.override ? this.chosen.data : this.pkg.data;
  }

  get roomSet() {
    return this.chosen && !this.chosen.override ? this.chosen.set : null;
  }

  html(role) {
    return Object.hasOwn(this.pkg.html, role) ? this.pkg.html[role] : undefined;
  }

  asset(path) {
    return this.pkg.assets.get(path);
  }

  /** How the engine checks the image fields of the room's set: the files of a --set file sit in media/ next to it. */
  get setImage() {
    return this.setFile ? setImageChecker(this.setFile) : undefined;
  }

  media(name) {
    return readMedia(this.setFile ? mediaFolder(this.setFile) : null, name);
  }

  chooseSet(id) {
    if (!this.chosen || this.chosen.override || this.chosen.set.id !== id) {
      throw notFound('set_not_found', 'Deze set bestaat niet.');
    }
    return { set: { ...this.chosen.set }, data: structuredClone(this.chosen.data) };
  }

  async reload() {
    const pkg = await loadPackage(this.pkg.dir);
    if (pkg.metadata.id !== this.pkg.metadata.id) {
      throw new CliError(`Het id in manifest.json is veranderd (${this.pkg.metadata.id} → ${pkg.metadata.id}). Start me dev opnieuw.`);
    }
    const chosen = this.setFile ? await loadSet(this.setFile, pkg.metadata, this.setId) : null;
    const leakRules = await loadLeakRules(pkg.dir);
    this.pkg = pkg;
    this.chosen = chosen;
    this.leakRules = leakRules;
    this.generation += 1;
    this.leakVersion += 1;
  }

  /** Only .meleaks changed: the seats keep playing without a reload. */
  async reloadLeakRules() {
    this.leakRules = await loadLeakRules(this.pkg.dir);
    this.leakVersion += 1;
  }
}

class DevSession {
  constructor({ engine, project, allocate, release = async () => {}, log, warn = log, notify, chaos = null }) {
    this.engine = engine;
    this.chaos = chaos;
    this.project = project;
    this.allocate = allocate;
    this.release = release;
    this.log = log;
    this.warn = warn;
    this.notify = notify;
    this.leaks = [];
    this.leakVersion = project.leakVersion;
    this.code = null;
    this.host = null;
    this.display = null;
    this.players = [];
    this.started = false;
  }

  nextName() {
    const used = new Set(this.players.map(seat => seat.name));
    const free = NAMES.find(name => !used.has(name));
    if (free) return free;
    let number = NAMES.length + 1;
    while (used.has(`Speler ${number}`)) number += 1;
    return `Speler ${number}`;
  }

  async start(count) {
    this.host = { port: await this.allocate(), credential: null };
    if (this.project.metadata.has_display) this.display = { port: await this.allocate(), credential: null };
    for (let index = 0; index < count; index += 1) this.players.push({ name: this.nextName(), port: await this.allocate(), credential: null, error: null });
    return this.newRoom();
  }

  async newRoom() {
    const previous = this.code;
    if (this.code && this.host?.credential) {
      try {
        this.engine.delete(this.code, this.host.credential.token);
      } catch {
        this.code = null;
      }
    }
    if (previous) this.chaos?.forgetRoom(previous);
    if (this.project.metadata.has_display && !this.display) this.display = { port: await this.allocate(), credential: null };
    for (const seat of this.players.filter(entry => entry.remote)) await this.release(seat.port);
    this.players = this.players.filter(seat => !seat.remote);
    const room = this.project.roomSet;
    const credential = this.engine.createRoom({ game_id: this.project.metadata.id, set_id: room?.id ?? null });
    this.code = credential.code;
    this.leaks = [];
    this.host.credential = credential;
    if (this.display) {
      this.display.credential = credential.display_token ? { code: credential.code, token: credential.display_token, role: 'display', player_id: null } : null;
    }
    for (const seat of this.players) {
      try {
        seat.credential = this.engine.join(this.code, seat.name);
        seat.error = null;
      } catch (error) {
        seat.credential = null;
        seat.error = error.message;
      }
    }
    if (this.started) this.log(`Nieuwe kamer ${this.code}.`);
    this.started = true;
    this.notify();
    return this.state();
  }

  async addPlayer() {
    const name = this.nextName();
    const credential = this.engine.join(this.code, name);
    const port = await this.allocate();
    this.players.push({ name, port, credential, error: null });
    this.log(`${name} doet mee (poort ${port}).`);
    this.notify();
    return this.state();
  }

  joinInfo() {
    return { title: this.project.metadata.title, open: Boolean(this.code) };
  }

  async addPhone(wanted) {
    if (this.players.filter(seat => seat.remote).length >= MAX_PHONES) {
      throw new EngineError(409, 'phones_full', `Er doen al ${MAX_PHONES} telefoons mee. Kies Nieuwe kamer in het overzicht om opnieuw te beginnen.`);
    }
    const name = String(wanted ?? '').trim() || this.nextName();
    const credential = this.engine.join(this.code, name);
    const port = await this.allocate({ phone: true });
    this.players.push({ name, port, credential, error: null, remote: true });
    this.log(`${name} doet mee op een ander apparaat (poort ${port}).`);
    this.notify();
    return this.seat(`player-${this.players.length}`, 'player', name, port, credential, false, null, true);
  }

  observe(type, code, extra) {
    if (type === 'award') this.log(`${extra.player} kreeg ${extra.title}`);
    if (type === 'timer') this.log(extra.host ? `Timer ${extra.id} liep af.` : `Timer ${extra.id} liep af; de spelleider krijgt hem als hij terug is.`);
    if (type === 'sealed-refused') {
      this.warn(extra.code === 'sealed_limit'
        ? `Envelop ${extra.id} kon niet beginnen: de kamer heeft al 8 enveloppen. Wis verwerkte enveloppen met sealed.clear.`
        : `Envelop ${extra.id} kon niet beginnen: de enveloppen van deze kamer houden de 64 KiB al vast. Wis verwerkte enveloppen met sealed.clear, of vraag een kleinere max_bytes.`);
    }
    if (type === 'sealed') this.log(`Envelop ${extra.id} ging open (${SEALED_REASONS[extra.reason] ?? extra.reason})${extra.host ? '.' : '; de spelleider hoort het als hij terug is.'}`);
    if (type === 'leak') this.warn(describeLeak(extra, code === this.code ? null : code));
    if (type === 'leak-notice') this.warn(extra);
    if (code !== this.code) return;
    if (type === 'leak') this.currentLeaks().push(extra);
    if (type === 'display-token' && this.display) {
      this.display.credential = { code, token: extra, role: 'display', player_id: null };
    }
    this.notify();
  }

  /** The leaks of this room in this round, since the last reload of the game or of .meleaks. */
  currentLeaks() {
    const round = this.engine.rooms.get(this.code)?.data.round_id;
    if (this.leakVersion !== this.project.leakVersion) this.leaks = [];
    this.leakVersion = this.project.leakVersion;
    this.leaks = this.leaks.filter(leak => leak.round === round);
    return this.leaks;
  }

  seat(id, role, label, port, credential, connected, error = null, remote = false) {
    return {
      id,
      role,
      label,
      port,
      remote,
      path: credential ? `/room/${credential.code}/${role}` : null,
      hash: credential ? encodeURIComponent(JSON.stringify(credential)) : null,
      connected,
      error,
      chaos: credential && this.chaos ? this.chaos.status(credential.token) : null,
    };
  }

  /** A seat of the overview by its id (host, display, player-1, …), with its credential. */
  seatById(id) {
    if (id === 'host' && this.host) return { role: 'host', label: 'Spelleider', credential: this.host.credential, remote: false };
    if (id === 'display' && this.display) return { role: 'display', label: 'Scherm', credential: this.display.credential, remote: false };
    const player = this.players[Number(/^player-([1-9]\d*)$/.exec(id ?? '')?.[1]) - 1];
    return player ? { role: 'player', label: player.name, credential: player.credential, remote: Boolean(player.remote), player } : null;
  }

  /** A player who left takes the same seat again, with a new credential, when the room lets players join. */
  async rejoin(id) {
    const found = this.seatById(id);
    if (!found) throw notFound('seat_not_found', 'Deze stoel bestaat niet.');
    if (found.role !== 'player') throw bad('Alleen een speler kan weer meedoen.');
    if (found.remote) throw conflict('remote_seat', `${found.label} speelt op een ander apparaat en doet opnieuw mee via de aanmeldpagina.`);
    const presence = this.code ? this.engine.presence(this.code) : null;
    if (!presence) throw conflict('room_closed', 'De kamer is gesloten. Maak een nieuwe kamer.');
    if (found.credential?.code === this.code && found.credential.player_id in presence.players) throw conflict('still_seated', `${found.label} zit nog in de kamer.`);
    found.player.credential = this.engine.join(this.code, found.label);
    found.player.error = null;
    this.log(`${found.label} doet weer mee.`);
    this.notify();
  }

  state() {
    const metadata = this.project.metadata;
    const presence = this.code ? this.engine.presence(this.code) : null;
    // What a seat sees that is still secret: per leak the first secret that this seat sees. In a tv room the host's page is the shared screen.
    const leaks = this.currentLeaks();
    const leaked = (seat, sees) =>
      Object.assign(seat, {
        leaks: leaks.flatMap(({ from, to, items }) => {
          const item = items.find(sees);
          return item ? [{ from, to, value: item.value }] : [];
        }),
      });
    // A seat whose game let the screen rest (0.11) and that is still connected.
    const rests = (seat, id) => Object.assign(seat, { resting: Boolean(seat.connected && id && presence?.resting[id]) });
    const seats = [rests(leaked(this.seat('host', 'host', 'Spelleider', this.host.port, presence ? this.host.credential : null, Boolean(presence?.host)), item => item.tv), 'host')];
    if (this.display) {
      const credential = presence ? this.display.credential : null;
      seats.push(rests(leaked(this.seat('display', 'display', 'Scherm', this.display.port, credential, Boolean(presence?.display), presence && !credential ? 'Deze kamer heeft geen scherm.' : null), item => item.display), 'display'));
    }
    // A player who left can take the seat again while the room lets players join.
    const info = presence ? this.engine.info(this.code) : null;
    const joinable = Boolean(info && (info.status === 'lobby' || (info.status === 'running' && info.config.allow_late_join)));
    this.players.forEach((player, index) => {
      const credential = presence ? player.credential : null;
      const id = credential?.player_id;
      const left = credential && presence && !(id in presence.players);
      const seat = leaked(
        this.seat(`player-${index + 1}`, 'player', player.name, player.port, left ? null : credential, Boolean(id && presence?.players[id]), left ? 'Deze speler zit niet meer in de kamer.' : player.error, Boolean(player.remote)),
        item => Boolean(id) && item.viewers.includes(id),
      );
      if (left) Object.assign(seat, { left: true, rejoin: joinable && !player.remote });
      seats.push(rests(seat, id));
    });
    return {
      game: { id: metadata.id, title: metadata.title, version: metadata.version, has_display: metadata.has_display, max_players: metadata.max_players },
      problem: this.project.problem,
      generation: this.project.generation,
      set: this.project.roomSet,
      room: presence ? { code: this.code, status: presence.status, version: presence.version } : null,
      join: this.joinUrl ?? null,
      chaos: this.chaos ? this.chaos.overview(presence ? this.code : null) : null,
      seats,
    };
  }
}

/** This computer's IPv4 addresses on the local network: Wi-Fi and ethernet first, virtual bridges last. */
export function lanAddresses() {
  const rank = (name, address) => (/^(en|eth|wl)/.test(name) ? 0 : 2) + (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(address) ? 0 : 1);
  const found = Object.entries(networkInterfaces())
    .flatMap(([name, entries]) => (entries ?? []).filter(entry => entry.family === 'IPv4' && !entry.internal).map(entry => ({ address: entry.address, rank: rank(name, entry.address) })))
    .sort((a, b) => a.rank - b.rank);
  return [...new Set(found.map(entry => entry.address))];
}

function listenOn(server, port, host) {
  return new Promise((resolve, reject) => {
    const failed = error => reject(error);
    server.once('error', failed);
    server.listen(port, host, () => {
      server.off('error', failed);
      resolve(server.address().port);
    });
  });
}

export async function startDev({ dir, port = 3170, players = 2, setFile = null, lan = false, log = () => {}, warn = () => {} }) {
  const project = await DevProject.load(dir, setFile);
  let warned = project.pkg.warnings.join('\n');
  for (const text of project.pkg.warnings) warn(text);
  const servers = [];
  let launcherPort = null;
  let session = null;
  let pending = null;
  const lanHosts = lan ? lanAddresses() : [];
  const byPort = new Map();
  const phonePorts = new Set();
  let joinPort = null;
  const engine = new DevEngine({ game: project, observe: (type, code, extra) => session?.observe(type, code, extra) });
  const chaos = new Chaos({ engine, session: () => session, log: text => log(text), warn: text => warn(text), notify: () => notify() });
  const app = createApp({ engine, project, session: () => session, launcherPort: () => launcherPort, lanHosts, joinPort: () => joinPort, phonePorts: () => phonePorts, chaos });
  const notify = () => {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      if (session) app.broadcast('state', session.state());
    }, 30);
  };

  // The overview and the seats on this computer listen on 127.0.0.1 only; with --lan the join page and the phones' seats also on the network.
  const open = async (wanted, network = false) => {
    const server = createServer(app.request);
    server.on('upgrade', app.upgrade);
    const bound = await listenOn(server, wanted, network ? '0.0.0.0' : '127.0.0.1');
    servers.push(server);
    byPort.set(bound, server);
    return bound;
  };

  try {
    launcherPort = await open(port);
  } catch (error) {
    if (error.code === 'EADDRINUSE') throw new CliError(`Poort ${port} is al in gebruik.`, { hint: 'Kies een andere poort met --port.' });
    throw error;
  }

  let last = launcherPort;
  const allocate = async ({ phone = false } = {}) => {
    const take = bound => {
      if (phone) phonePorts.add(bound);
      return bound;
    };
    if (port === 0) return take(await open(0, phone));
    for (let candidate = last + 1; candidate <= Math.min(last + 200, 65535); candidate += 1) {
      try {
        last = await open(candidate, phone);
        return take(last);
      } catch (error) {
        if (error.code !== 'EADDRINUSE') throw error;
      }
    }
    throw new CliError(`Geen vrije poort gevonden na ${last}.`, { hint: 'Kies een andere poort met --port.' });
  };
  const release = async freed => {
    const server = byPort.get(freed);
    if (!server) return;
    byPort.delete(freed);
    phonePorts.delete(freed);
    servers.splice(servers.indexOf(server), 1);
    await new Promise(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  };

  if (lan) {
    let candidate = launcherPort;
    for (;;) {
      candidate = port === 0 ? 0 : candidate + 1;
      try {
        joinPort = await open(candidate, true);
        last = Math.max(last, joinPort);
        break;
      } catch (error) {
        if (error.code !== 'EADDRINUSE' || candidate >= 65535) throw error;
      }
    }
  }

  session = new DevSession({ engine, project, allocate, release, log, warn, notify, chaos });
  const lanUrl = lan && lanHosts.length ? `http://${lanHosts[0]}:${joinPort}/join` : null;
  session.joinUrl = lanUrl;
  try {
    await session.start(Math.min(players, project.metadata.max_players));
  } catch (error) {
    for (const server of servers) server.close();
    throw error;
  }

  let timer = null;
  let reloading = null;
  const changed = new Set();
  const reload = async () => {
    const files = [...changed].filter(Boolean).sort();
    changed.clear();
    const before = project.problem;
    // Only .meleaks changed and the game is fine: read the rules again without reloading the seats.
    const rulesOnly = !before && files.length > 0 && files.every(file => file === LEAK_FILE);
    try {
      if (rulesOnly) {
        await project.reloadLeakRules();
        log(`${LEAK_FILE} opnieuw gelezen.`);
        notify();
        return;
      }
      await project.reload();
      project.problem = null;
      const warnings = project.pkg.warnings.join('\n');
      if (warnings && warnings !== warned) project.pkg.warnings.forEach(text => warn(text));
      warned = warnings;
      if (before) log('De game is weer in orde.');
      log(files.length ? `Herladen na wijziging in ${files.slice(0, 3).join(', ')}${files.length > 3 ? ` en ${files.length - 3} meer` : ''}.` : 'Herladen.');
    } catch (error) {
      const text = error.hint ? `${error.message}\n${error.hint}` : error.message;
      if (text !== before) warn(`Fout in de game: ${text}`);
      project.problem = text;
    }
    notify();
  };
  const schedule = file => {
    changed.add(file);
    clearTimeout(timer);
    timer = setTimeout(() => {
      reloading = (reloading ?? Promise.resolve()).then(reload);
    }, RELOAD_DELAY);
  };

  let watcher = null;
  try {
    watcher = watch(dir, { recursive: true }, (_, name) => {
      const file = name ? String(name).split(sep).join('/') : '';
      if (file && file !== LEAK_FILE && file.split('/').some(part => part.startsWith('.') || part === 'node_modules')) return;
      schedule(file);
    });
    watcher.on('error', () => {});
  } catch {
    warn('Wijzigingen volgen lukt hier niet; herlaad de stoelen zelf.');
  }
  if (setFile) watchFile(setFile, { interval: 500 }, () => schedule(relative(dir, setFile).split(sep).join('/')));

  const url = `http://127.0.0.1:${launcherPort}`;
  return {
    url,
    lanUrl,
    joinPort,
    phonePorts,
    openPorts: () => [...byPort.keys()],
    project,
    session,
    engine,
    chaos,
    async close() {
      watcher?.close();
      if (setFile) unwatchFile(setFile);
      clearTimeout(timer);
      clearTimeout(pending);
      await reloading;
      engine.close('server_shutdown');
      await new Promise(resolve => setTimeout(resolve, 50));
      chaos.close();
      app.shutdown();
      await Promise.all(
        servers.map(
          server =>
            new Promise(resolve => {
              server.close(() => resolve());
              server.closeAllConnections();
            }),
        ),
      );
    },
  };
}
