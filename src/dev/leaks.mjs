import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CliError } from '../errors.mjs';

// The leak detector of me dev. After every set_state it looks for secrets (texts in fields with a secret name in
// host_state, player_states and data.json) in what others see: public_state for everyone, the player_states of one
// player for that player. A report must nearly always be right, so it misses rather than guesses. Each rule has a
// test in test/leaks.test.mjs.
//
// What is secret
// - A text in a field with a secret name (isSecretKey), or under a path named by "geheim <pad>" in .meleaks. Names
//   are split into words (camelCase, snake_case, digits) and compared word by word. In a list only the name of the
//   list and what is below it count. host_state and player_states also know rol and role; a role that is public
//   gives one report that .meleaks can allow.
// - A whole number in a field with a secret name next to one list of texts (correct: 2 next to answers) makes that
//   option secret, unless the name counts something (correctCount, juisteScore).
// - Never: texts of fewer than MIN_LENGTH letters or digits, texts of only digits, player names and ids, the room
//   code, the settings and the titles of the game and the set.
//
// When it leaks
// - Texts compare word by word without case, inside longer texts up to MAX_WORDS words: "Venus" in "Het is venus!".
// - public_state: every player who does not hold the secret, the screen, and the host's own page in a tv room.
// - Another player's private state: a player's secret only when that text is about the owner (under the owner's id
//   or name, next to an identity field like id with the owner's id, or in a text with the owner's name) and the
//   player does not hold the same secret. A host or data.json secret only when every player (two or more) gets it.
// - A whole item in a list of two or more, next to an item that is not a secret of the same owner, hides which one
//   it is (the options of a question, the roles in the game, the anonymous answers in Fibbage).
// - Only when the secret becomes secret, compared with the set_state before:
//   - a secret in host_state or player_states is new at its path, for its owner;
//   - a secret in a record of a list (an object in an array, like a question with its answer) is shown for the first
//     time: a text of the record that occurs nowhere else in its layer is visible now, and was not before;
//   - a secret in data.json without such a record (a word from a pool) first reaches host_state or player_states.
//   Visible later is a reveal; visible before it became secret (public_state of the set_state before) is public.
// - "<van> → <naar>" in .meleaks allows a leak; me dev prints exactly that line.
// - The check gets BUDGET_MS per set_state. A slower one is skipped, with one notice per room, and checked again at the
//   next set_state, so that a leak right after a skip is still found.
// - When host_state and player_states hold texts but no secret field at all, one notice per room says how to mark them.

export const LEAK_FILE = '.meleaks';
/** Shorter texts are equal by chance too often ("ja", "rood"). */
export const MIN_LENGTH = 4;
/** A secret of more words is found only when a visible text is exactly that secret. */
export const MAX_WORDS = 12;
export const BUDGET_MS = 50;
const SHOWN_LENGTH = 60;
const NAMES_SHOWN = 4;

const SECRET_WORDS = new Set(['answer', 'antwoord', 'solution', 'oplossing', 'secret', 'secrets', 'geheim', 'geheime', 'geheimen', 'word', 'woord']);
/** Secret in every layer, and stronger than an option word: correctOption, juisteKeuze. */
const RIGHT_WORDS = new Set(['correct', 'juist', 'juiste']);
/** Only secret next to an option or answer word: rightChoice, goedeAntwoord. */
const RIGHT_PAIRED = new Set(['right', 'goed', 'goede']);
const OPTION_WORDS = new Set(['option', 'options', 'optie', 'opties', 'keuze', 'keuzes', 'choice', 'choices']);
const ANSWER_WORDS = new Set(['answer', 'answers', 'antwoord', 'antwoorden']);
const HINT_WORDS = new Set(['hint', 'hints', 'tip', 'tips']);
/** In data.json these name the rules of the game (the roles), so only host_state and player_states. */
const STATE_WORDS = new Set(['rol', 'role', 'rollen', 'roles']);
/** A number with one of these words counts something; it is no index into a list of options. */
const COUNT_WORDS = new Set(['count', 'aantal', 'total', 'totaal', 'score', 'punten', 'points', 'num', 'number']);
const IDENTITY_KEYS = new Set(['id', 'player', 'playerid', 'speler', 'spelerid']);

export const ANY_KEY = Symbol('*');
export const ANY_INDEX = Symbol('[]');
const NO_RULES = Object.freeze({ secret: [], allow: [] });
const IDENTIFIER = /^[A-Za-z_$][\w$-]*$/;
const OVER_BUDGET = Symbol('over budget');
/** How often data.json was indexed; for the tests. */
export const stats = { dataIndexes: 0 };

const isObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The words of a text, lower case, without punctuation. */
export function words(text) {
  return text.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The comparable form of a text, or null when it is too short or only digits to be a secret. */
export function textKey(text) {
  const list = words(text);
  if ([...list.join('')].length < MIN_LENGTH || list.every(word => /^\p{N}+$/u.test(word))) return null;
  return list.join(' ');
}

/** The words in a field name: correctAnswer, juiste_antwoord and answer2 are two words each. */
export function nameWords(key) {
  return String(key)
    .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
    .replace(/(\p{L})(\p{N})|(\p{N})(\p{L})/gu, (_, a, b, c, d) => (a ? `${a} ${b}` : `${c} ${d}`))
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** Whether a field name says that its value is secret. state: also the words that are secret only in host_state and player_states. */
export function isSecretKey(key, { state = false } = {}) {
  const list = nameWords(key);
  if (list.some(word => HINT_WORDS.has(word))) return false;
  if (list.some(word => RIGHT_WORDS.has(word))) return true;
  if (list.some(word => RIGHT_PAIRED.has(word)) && list.some(word => OPTION_WORDS.has(word) || ANSWER_WORDS.has(word))) return true;
  if (list.some(word => OPTION_WORDS.has(word))) return false;
  return list.some(word => SECRET_WORDS.has(word) || (state && STATE_WORDS.has(word)));
}

/** Field names that decide whether a text is secret: in a list only the list's own name and what is below it. */
function deciding(path) {
  let last = -1;
  path.forEach((segment, index) => {
    if (typeof segment === 'number') last = index;
  });
  return path.slice(Math.max(0, last - 1)).filter(segment => typeof segment === 'string');
}

/** The texts and whole numbers in a value, each with its path and the object or list it is in. */
function collect(value, out = { texts: [], numbers: [] }, path = [], parent = null) {
  if (typeof value === 'string') out.texts.push({ text: value, path, parent });
  else if (Number.isInteger(value)) out.numbers.push({ value, path, parent });
  else if (Array.isArray(value)) value.forEach((item, index) => collect(item, out, [...path, index], value));
  else if (isObject(value)) for (const [key, item] of Object.entries(value)) collect(item, out, [...path, key], value);
  return out;
}

/** A path as me dev prints it: player ids and names become *, list positions []. */
export function formatPath({ root, segments }) {
  let out = root === 'data.json' ? 'data.json:' : root;
  for (const segment of segments) {
    const dot = out.endsWith(':') ? '' : '.';
    if (segment === ANY_INDEX) out += '[]';
    else if (segment === ANY_KEY) out += `${dot}*`;
    else if (IDENTIFIER.test(segment)) out += `${dot}${segment}`;
    else out += `[${JSON.stringify(segment)}]`;
  }
  return out;
}

/** Reads a path as me dev prints it; null when it is not one. A lone * is any path. */
export function parsePath(text) {
  if (text === '*') return { any: true };
  const start = /^(public_state|host_state|player_states|data\.json(?=:|$))/.exec(text);
  if (!start) return null;
  let rest = text.slice(start[0].length);
  if (start[1] === 'data.json') {
    rest = rest.slice(1);
    if (rest && !rest.startsWith('[')) rest = `.${rest}`;
  }
  const segments = [];
  const token = /\.(\*|[A-Za-z_$][\w$-]*)|\[\]|\[("(?:[^"\\]|\\.)*")\]/y;
  while (token.lastIndex < rest.length) {
    const found = token.exec(rest);
    if (!found) return null;
    if (found[1] !== undefined) segments.push(found[1] === '*' ? ANY_KEY : found[1]);
    else if (found[2] !== undefined) segments.push(JSON.parse(found[2]));
    else segments.push(ANY_INDEX);
  }
  return { root: start[1], segments };
}

/** Whether a pattern from .meleaks covers a location: the same root, and the path is the pattern or below it. */
export function covers(pattern, location) {
  if (pattern.any) return true;
  if (pattern.root !== location.root || pattern.segments.length > location.segments.length) return false;
  return pattern.segments.every((segment, index) => {
    const actual = location.segments[index];
    if (segment === ANY_INDEX) return actual === ANY_INDEX;
    if (segment === ANY_KEY) return actual !== ANY_INDEX;
    return segment === actual;
  });
}

/** A line without its # remark, cut at an arrow; # and arrows inside "…" belong to a key. */
function splitLine(line) {
  const parts = [''];
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quoted) {
      parts[parts.length - 1] += char;
      if (char === '\\') parts[parts.length - 1] += line[(index += 1)] ?? '';
      else if (char === '"') quoted = false;
    } else if (char === '"') {
      quoted = true;
      parts[parts.length - 1] += char;
    } else if (char === '#') {
      break;
    } else if (char === '→' || (char === '-' && line[index + 1] === '>')) {
      if (char === '-') index += 1;
      parts.push('');
    } else {
      parts[parts.length - 1] += char;
    }
  }
  return parts.map(part => part.trim());
}

const HINT = 'Een regel is een lek zoals me dev het toont, zoals host_state.answer → public_state.hint, of geheim met een pad, zoals geheim data.json:vragen[].uitleg.';

/** The rules in .meleaks: "<van> → <naar>" allows a leak, "geheim <pad>" makes a field secret. # starts a remark. */
export function parseLeakRules(text, file = LEAK_FILE) {
  const rules = { secret: [], allow: [] };
  text.split(/\r?\n/).forEach((raw, index) => {
    const sides = splitLine(raw);
    const line = sides.join(' → ');
    if (!line) return;
    const fail = why => new CliError(`${file} regel ${index + 1}: ${why}`, { hint: HINT });
    const secret = sides.length === 1 ? /^geheim\s+(.+)$/.exec(sides[0]) : null;
    if (secret) {
      const pattern = parsePath(secret[1].trim());
      if (!pattern || pattern.any || pattern.root === 'public_state') {
        throw fail(`${secret[1].trim()} is geen pad in host_state, player_states of data.json, zoals host_state.locatie of data.json:vragen[].uitleg.`);
      }
      rules.secret.push(pattern);
      return;
    }
    if (sides.length !== 2) throw fail(`${line} is geen lek (van → naar) en geen geheim veld.`);
    const [from, to] = sides.map(parsePath);
    if (!from || (!from.any && from.root === 'public_state')) throw fail(`${sides[0]} is geen pad in host_state, player_states of data.json.`);
    if (!to || (!to.any && !['public_state', 'player_states'].includes(to.root))) throw fail(`${sides[1]} is geen pad in public_state of player_states.`);
    rules.allow.push({ from, to });
  });
  return rules;
}

/** The rules of a game folder; none without .meleaks. */
export async function loadLeakRules(dir) {
  let text;
  try {
    text = await readFile(join(dir, LEAK_FILE), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') return NO_RULES;
    throw new CliError(`Kan ${LEAK_FILE} niet lezen: ${error.message}`);
  }
  return parseLeakRules(text);
}

function normalize(root, path, playerOf) {
  return { root, segments: path.map(segment => (typeof segment === 'number' ? ANY_INDEX : playerOf(segment) ? ANY_KEY : segment)) };
}

/**
 * The secrets of one layer. A secret in a record of a list (an object in an array) belongs to that record when the
 * record has texts that occur nowhere else in the layer: seeing one of those shows the record.
 */
function indexLayer(value, isSecretPath, check = () => {}) {
  const { texts, numbers } = collect(value);
  const counts = new Map();
  const byPath = new Map();
  for (const leaf of texts) {
    check();
    leaf.key = textKey(leaf.text);
    if (leaf.key) counts.set(leaf.key, (counts.get(leaf.key) ?? 0) + 1);
    byPath.set(JSON.stringify(leaf.path), leaf);
  }
  const secrets = [];
  const add = (leaf, path) => {
    leaf.secret = true;
    let at = -1;
    path.forEach((segment, index) => {
      if (typeof segment === 'number' && index < path.length - 1) at = index;
    });
    secrets.push({ text: leaf.text, key: leaf.key, path, parent: leaf.parent, record: at >= 0 ? JSON.stringify(path.slice(0, at + 1)) : null });
  };
  for (const leaf of texts) if (leaf.key && isSecretPath(leaf.path)) add(leaf, leaf.path);
  // correct: 2 next to answers: [...] makes answers[2] secret.
  for (const number of numbers) {
    if (!isObject(number.parent) || !isSecretPath(number.path) || nameWords(number.path.at(-1)).some(word => COUNT_WORDS.has(word))) continue;
    const lists = Object.entries(number.parent).filter(([, item]) => Array.isArray(item) && item.length && item.every(entry => typeof entry === 'string'));
    const named = lists.filter(([name]) => nameWords(name).some(word => OPTION_WORDS.has(word) || ANSWER_WORDS.has(word)));
    const [choice] = lists.length === 1 ? lists : named.length === 1 ? named : [];
    if (!choice || number.value < 0 || number.value >= choice[1].length) continue;
    const leaf = byPath.get(JSON.stringify([...number.path.slice(0, -1), choice[0], number.value]));
    if (leaf?.key) add(leaf, number.path);
  }
  const records = new Map(secrets.filter(secret => secret.record).map(secret => [secret.record, []]));
  const siblings = new Map();
  if (records.size) {
    for (const leaf of texts) {
      check();
      if (!leaf.key || leaf.secret || counts.get(leaf.key) !== 1) continue;
      leaf.path.forEach((segment, index) => {
        if (typeof segment !== 'number' || index === leaf.path.length - 1) return;
        const id = JSON.stringify(leaf.path.slice(0, index + 1));
        if (!records.has(id)) return;
        records.get(id).push(leaf.key);
        siblings.set(leaf.key, id);
      });
    }
  }
  // A record is known by its own texts, not by its position: positions in host_state may shift.
  for (const [key, id] of siblings) siblings.set(key, records.get(id).join('\u0001'));
  const byKey = new Map();
  for (const secret of secrets) {
    secret.siblings = secret.record ? records.get(secret.record) : [];
    secret.record = secret.siblings.length ? secret.siblings.join('\u0001') : null;
    if (!byKey.has(secret.key)) byKey.set(secret.key, []);
    byKey.get(secret.key).push(secret);
  }
  return { secrets, byKey, siblings, pools: secrets.some(secret => !secret.siblings.length), keys: texts.map(leaf => leaf.key).filter(Boolean) };
}

const dataCache = new WeakMap();
const noPlayer = () => null;

/** data.json can be large: it is indexed once per file and per .meleaks, outside the time budget. */
function dataIndex(data, rules) {
  if (data === null || typeof data !== 'object') return indexLayer(null, () => false);
  let byRules = dataCache.get(data);
  if (!byRules) dataCache.set(data, (byRules = new WeakMap()));
  let index = byRules.get(rules);
  if (!index) {
    stats.dataIndexes += 1;
    const isSecretPath = path => deciding(path).some(key => isSecretKey(key)) || rules.secret.some(rule => rule.root === 'data.json' && covers(rule, normalize('data.json', path, noPlayer)));
    index = indexLayer(data, isSecretPath);
    byRules.set(rules, index);
  }
  return index;
}

/** The keys of all runs of up to MAX_WORDS words in a text, and the whole text. */
function runs(text) {
  const list = words(text);
  const out = new Set([list.join(' ')]);
  for (let start = 0; start < list.length; start += 1) {
    let key = '';
    for (let end = start; end < Math.min(list.length, start + MAX_WORDS); end += 1) {
      key = key ? `${key} ${list[end]}` : list[end];
      out.add(key);
    }
  }
  return out;
}

const shorten = text => {
  const chars = [...text.trim()];
  return chars.length > SHOWN_LENGTH ? `${chars.slice(0, SHOWN_LENGTH - 1).join('')}…` : chars.join('');
};

const EMPTY = Object.freeze({ held: new Set(), visible: new Set(), public: new Map(), hidden: new Set() });

/**
 * What a room remembers: what the last checked set_state showed and held (null when nothing can be compared), a
 * skipped room to check first, the records shown this round, and what the last check found.
 */
export function createMemory() {
  return { round: undefined, before: EMPTY, pending: null, shown: new Set(), skipped: 0, found: null };
}

/**
 * The leaks in the state of a room after a set_state. Updates memory; call it once per set_state.
 * room: the engine's room ({ code, players, host_player_id, config, settings, set, round_id, public_state, host_state, player_states }).
 * Each leak is one pair of paths, with one item per secret on it: its owner, its value and who sees it.
 */
export function findLeaks(room, { data = null, rules = NO_RULES, memory = createMemory(), title = null, budget = BUDGET_MS } = {}) {
  if (memory.round !== room.round_id) Object.assign(memory, createMemory(), { round: room.round_id });
  const dataLayer = dataIndex(data, rules);
  memory.found = null;
  const attempt = state => {
    const deadline = performance.now() + budget;
    try {
      return detect(state, dataLayer, rules, memory, title, () => {
        if (performance.now() > deadline) throw OVER_BUDGET;
      });
    } catch (error) {
      if (error !== OVER_BUDGET) throw error;
      memory.skipped += 1;
      return null;
    }
  };
  // A skipped set_state is checked first, so that this one is compared with the one right before it.
  const leaks = [];
  const skipped = memory.pending;
  memory.pending = null;
  if (skipped) {
    const earlier = attempt(skipped);
    if (earlier) leaks.push(...earlier);
    else memory.before = null;
  }
  const now = attempt(room);
  if (now) leaks.push(...now);
  else if (!skipped) memory.pending = room;
  else memory.before = null;
  // The same pair of paths in both: one leak with the secrets of both.
  const merged = new Map();
  for (const leak of leaks) {
    const same = merged.get(leak.key);
    if (!same) merged.set(leak.key, leak);
    else for (const item of leak.items) if (!same.items.some(other => other.owner === item.owner && other.value === item.value)) same.items.push(item);
  }
  return [...merged.values()];
}

function detect(room, dataLayer, rules, memory, title, check) {
  const players = room.players ?? [];
  const ids = new Set(players.map(player => player.id));
  const byName = new Map(players.map(player => [player.name, player.id]));
  const playerOf = key => (ids.has(key) ? key : byName.get(key) ?? null);
  const nameOf = id => players.find(player => player.id === id)?.name ?? null;
  const hostSeat = room.host_player_id ?? null;
  const others = players.filter(player => player.id !== hostSeat).map(player => player.id);
  const nameKeys = new Map(players.map(player => [player.id, textKey(player.name)]));
  const identityOf = parent =>
    isObject(parent) ? Object.entries(parent).find(([key, item]) => IDENTITY_KEYS.has(key.toLowerCase().replace(/[_-]/g, '')) && ids.has(item))?.[1] ?? null : null;

  const known = new Set();
  const know = text => {
    const key = typeof text === 'string' ? textKey(text) : null;
    if (key) known.add(key);
  };
  for (const player of players) {
    know(player.id);
    know(player.name);
  }
  for (const text of [room.code, room.round_id, room.set?.title, title]) know(text);
  for (const leaf of collect(room.settings ?? null).texts) know(leaf.text);

  const ruled = (root, path) => rules.secret.some(rule => rule.root === root && covers(rule, normalize(root, path, playerOf)));
  // One item per secret: the same text at the same kind of place for the same owner (a full canvas) is checked once.
  const secrets = new Map();
  const seen = new Set();
  const identify = item => Object.assign(item, { id: `${formatPath(item.location)}\u0000${item.owner ?? ''}\u0000${item.key}` });
  const add = item => {
    identify(item);
    if (seen.has(`${item.id}\u0000${item.record ?? ''}`)) return;
    seen.add(`${item.id}\u0000${item.record ?? ''}`);
    if (!secrets.has(item.key)) secrets.set(item.key, []);
    secrets.get(item.key).push(item);
  };

  // host_state: a secret under a player's id or name, or next to an identity field, belongs to that player.
  const host = indexLayer(room.host_state ?? null, path => deciding(path).some(key => isSecretKey(key, { state: true })) || ruled('host_state', path), check);
  for (const secret of host.secrets) {
    if (known.has(secret.key)) continue;
    const keyed = secret.path.filter(segment => typeof segment === 'string').map(playerOf).filter(Boolean).at(-1) ?? null;
    const owner = keyed ?? identityOf(secret.parent);
    const siblings = secret.siblings.filter(key => !known.has(key));
    const location = normalize('host_state', secret.path, playerOf);
    add({ key: secret.key, value: secret.text, owner, location, kind: siblings.length && !keyed ? 'record' : 'state', record: `h${secret.record}`, siblings });
  }
  const own = indexLayer(room.player_states ?? null, path => path.length > 1 && (deciding(path.slice(1)).some(key => isSecretKey(key, { state: true })) || ruled('player_states', path)), check);
  for (const secret of own.secrets) {
    if (known.has(secret.key) || !ids.has(secret.path[0])) continue;
    // A text about another player, like others[].role, is what this player was told, not a secret of their own.
    const keyed = secret.path.slice(1).filter(segment => typeof segment === 'string').map(playerOf).filter(Boolean);
    const told = [...keyed, identityOf(secret.parent)].some(player => player && player !== secret.path[0]);
    if (told) continue;
    add({ key: secret.key, value: secret.text, owner: secret.path[0], location: normalize('player_states', secret.path, playerOf), kind: 'state', siblings: [] });
  }

  // What others see. Records are shown by their own texts; pools of data.json come into play in a hidden layer.
  const leaves = [
    ...collect(room.public_state ?? null).texts.map(leaf => ({ ...leaf, root: 'public_state', viewer: null })),
    ...collect(room.player_states ?? null).texts.map(leaf => ({ ...leaf, root: 'player_states', viewer: leaf.path[0] })),
  ];
  const visible = new Set();
  const open = new Map();
  const shownNow = new Set();
  for (const leaf of leaves) {
    check();
    leaf.key = textKey(leaf.text);
    leaf.runs = runs(leaf.text);
    leaf.place = `${leaf.root}${JSON.stringify(leaf.path)}`;
    if (leaf.root === 'public_state') open.set(leaf.place, ` ${words(leaf.text).join(' ')} `);
    for (const key of leaf.runs) {
      visible.add(key);
      if (known.has(key)) continue;
      const record = host.siblings.get(key);
      if (record) shownNow.add(`h${record}`);
      const data = dataLayer.siblings.get(key);
      if (data) shownNow.add(`d${data}`);
    }
  }
  let hidden = EMPTY.hidden;
  if (dataLayer.pools) {
    hidden = new Set();
    for (const leaf of [...collect(room.host_state ?? null).texts, ...collect(room.player_states ?? null).texts]) {
      check();
      for (const key of runs(leaf.text)) hidden.add(key);
    }
  }
  const dataSecrets = key =>
    known.has(key)
      ? []
      : (dataLayer.byKey.get(key) ?? []).map(secret => identify({
          key,
          value: secret.text,
          owner: null,
          location: normalize('data.json', secret.path, noPlayer),
          kind: secret.siblings.length ? 'record' : 'pool',
          record: `d${secret.record}`,
          siblings: secret.siblings,
        }));
  const candidateCache = new Map();
  const candidates = key => {
    if (!candidateCache.has(key)) candidateCache.set(key, [...(secrets.get(key) ?? []), ...dataSecrets(key)]);
    return candidateCache.get(key);
  };
  const before = memory.before;
  const shownBefore = item => memory.shown.has(item.record) || item.siblings.some(key => before?.visible.has(key));
  const active = item => item.kind === 'state' || (item.kind === 'record' ? shownNow.has(item.record) || shownBefore(item) : hidden.has(item.key));
  const ownersOf = new Map();
  const owners = key => {
    if (!ownersOf.has(key)) ownersOf.set(key, new Set(candidates(key).filter(active).map(item => item.owner)));
    return ownersOf.get(key);
  };
  const heldId = item => item.id;
  // Already on that spot of public_state in the set_state before: it was public before it became secret, or shown earlier.
  const isNew = (item, leaf) => {
    if (!before || before.public.get(leaf.place)?.includes(` ${item.key} `)) return false;
    if (item.kind === 'state') return !before.held.has(heldId(item));
    if (item.kind === 'record') return shownNow.has(item.record) && !shownBefore(item);
    return hidden.has(item.key) && !before.hidden.has(item.key);
  };

  // A whole item among others that are not secrets of the same owner shows nothing about which one it is.
  const lists = new Map();
  const hides = (leaf, item) => {
    const list = leaf.parent;
    if (!Array.isArray(list) || list.length < 2 || leaf.key !== item.key) return false;
    if (!lists.has(list)) {
      const groups = new Map();
      let plain = false;
      for (const entry of list) {
        if (typeof entry !== 'string') continue;
        const key = textKey(entry);
        const holders = key ? owners(key) : new Set();
        if (!holders.size) plain = true;
        for (const holder of holders) {
          if (!groups.has(holder)) groups.set(holder, new Set());
          groups.get(holder).add(key);
        }
      }
      lists.set(list, { plain, groups });
    }
    const { plain, groups } = lists.get(list);
    if (plain) return true;
    for (const [holder, keys] of groups) if (holder !== item.owner && (keys.size > 1 || !keys.has(item.key))) return true;
    return false;
  };
  const about = (leaf, owner) =>
    leaf.path.slice(1).some(segment => typeof segment === 'string' && playerOf(segment) === owner) || identityOf(leaf.parent) === owner || (nameKeys.get(owner) && leaf.runs.has(nameKeys.get(owner)));
  const allowed = (item, leaf) => {
    const to = normalize(leaf.root, leaf.path, playerOf);
    return rules.allow.some(rule => covers(rule.from, item.location) && covers(rule.to, to));
  };

  const found = new Map();
  const report = (item, leaf, viewers, screens) => {
    const from = formatPath(item.location);
    const to = formatPath(normalize(leaf.root, leaf.path, playerOf));
    const id = `${from} → ${to}`;
    if (!found.has(id)) found.set(id, { key: id, from, to, layer: leaf.root === 'public_state' ? 'public' : 'private', items: new Map() });
    const items = found.get(id).items;
    const which = `${item.owner ?? ''}\u0000${item.key}`;
    if (!items.has(which)) items.set(which, { owner: item.owner, owner_name: item.owner ? nameOf(item.owner) : null, value: shorten(item.value), viewers: [], display: false, tv: false });
    const entry = items.get(which);
    for (const viewer of viewers) if (!entry.viewers.includes(viewer)) entry.viewers.push(viewer);
    entry.display ||= screens.display;
    entry.tv ||= screens.tv;
  };
  const screens = { display: Boolean(room.config?.display_enabled), tv: room.config?.host_mode === 'tv' };
  const everyone = new Map();
  for (const leaf of leaves) {
    check();
    for (const key of leaf.runs) {
      // One report per visible text and secret, from the first source: host_state, player_states, data.json.
      for (const item of candidates(key)) {
        if (!isNew(item, leaf) || hides(leaf, item) || allowed(item, leaf)) continue;
        if (leaf.root === 'public_state') {
          report(item, leaf, others.filter(id => !owners(key).has(id)), screens);
          break;
        } else if (leaf.viewer !== hostSeat && ids.has(leaf.viewer) && item.owner !== leaf.viewer) {
          if (item.owner && ids.has(item.owner)) {
            if (!owners(key).has(leaf.viewer) && about(leaf, item.owner)) {
              report(item, leaf, [leaf.viewer], {});
              break;
            }
          } else {
            // A host or data.json secret for one player is a choice of the host; for every player it is public.
            const id = `${heldId(item)}\u0000${formatPath(normalize(leaf.root, leaf.path, playerOf))}`;
            if (!everyone.has(id)) everyone.set(id, { item, leaf, viewers: new Set() });
            everyone.get(id).viewers.add(leaf.viewer);
          }
        }
      }
    }
  }
  for (const { item, leaf, viewers } of everyone.values()) {
    if (others.length >= 2 && others.every(id => viewers.has(id))) report(item, leaf, [...viewers], {});
  }

  // Remember for the next set_state.
  const held = new Set();
  for (const items of secrets.values()) for (const item of items) if (item.kind === 'state') held.add(heldId(item));
  for (const record of shownNow) memory.shown.add(record);
  memory.before = { held, visible, public: open, hidden };
  memory.found = { secrets: host.secrets.length + own.secrets.length + dataLayer.secrets.length, texts: [...host.keys, ...own.keys].some(key => !known.has(key)) };

  return [...found.values()].map(leak => {
    const items = [...leak.items.values()].map(item => ({ ...item, names: item.viewers.map(nameOf).filter(Boolean) }));
    const viewers = [...new Set(items.flatMap(item => item.viewers))];
    return { ...leak, items, value: items[0].value, viewers, names: viewers.map(nameOf).filter(Boolean), display: items.some(item => item.display), tv: items.some(item => item.tv) };
  });
}

const rooms = new WeakMap();
/** After this many checks with text in host_state or player_states and no secret field, me dev says how to mark them. */
export const SECRETLESS_CHECKS = 3;

/**
 * Finds the leaks after a set_state and emits each new one as ('leak', leak), once per round, per version of the
 * game and .meleaks, and per value. A fault or a slow check is emitted once per room as ('leak-notice', text) and
 * never stops a set_state.
 */
export function reportLeaks(live, game, emit) {
  let entry = rooms.get(live);
  if (!entry) rooms.set(live, (entry = { memory: createMemory(), reported: new Set(), version: null, round: null, failed: false, slow: false, secretless: 0, hinted: false }));
  const notice = text => {
    try {
      emit('leak-notice', text);
    } catch {
      // Nothing left to tell.
    }
  };
  try {
    const version = game.leakVersion ?? 0;
    if (entry.version !== version || entry.round !== live.data.round_id) {
      entry.reported.clear();
      entry.version = version;
      entry.round = live.data.round_id;
    }
    const skipped = entry.memory.skipped;
    const leaks = findLeaks(live.data, { data: live.set ?? game.data ?? null, rules: game.leakRules ?? NO_RULES, memory: entry.memory, title: game.metadata?.title ?? null });
    if (entry.memory.skipped > skipped && !entry.slow) {
      entry.slow = true;
      notice(`De state van kamer ${live.data.code} is te groot om na elke set_state binnen ${BUDGET_MS} ms op lekken te controleren. me dev slaat die controle dan over.`);
    }
    // Text in host_state and player_states, but never a field with a secret name: say once how to mark them.
    const found = entry.memory.found;
    if (found?.secrets) entry.secretless = -Infinity;
    else if (found?.texts) entry.secretless += 1;
    if (entry.secretless >= SECRETLESS_CHECKS && !entry.hinted) {
      entry.hinted = true;
      notice(`De lekdetector ziet in kamer ${live.data.code} geen geheime velden: host_state en player_states hebben tekst, maar geen veld met een geheime naam zoals antwoord of geheim. Markeer ze met geheim <pad> in ${LEAK_FILE}, zoals geheim player_states.*.hand.`);
    }
    for (const leak of leaks) {
      const id = `${leak.key}\u0000${leak.items.map(item => item.value).sort().join('\u0000')}`;
      if (entry.reported.has(id)) continue;
      entry.reported.add(id);
      emit('leak', { ...leak, round: live.data.round_id });
    }
  } catch (error) {
    if (!entry.failed) {
      entry.failed = true;
      notice(`me dev kon kamer ${live.data?.code ?? ''} niet op lekken controleren: ${error?.message ?? error}. Het spel gaat gewoon door.`);
    }
  }
}

/** The new leaks after a set_state, as a list; notices are dropped. */
export function checkLeaks(live, game) {
  const leaks = [];
  reportLeaks(live, game, (type, leak) => type === 'leak' && leaks.push(leak));
  return leaks;
}

const list = names => {
  const shown = names.length > NAMES_SHOWN + 1 ? [...names.slice(0, NAMES_SHOWN), `nog ${names.length - NAMES_SHOWN} spelers`] : names;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} en ${shown.at(-1)}` : shown[0];
};

/** Who sees one secret of a leak, as words: Sander, Kevin en het scherm. */
function seers(item) {
  const names = [...item.names, ...(item.display ? ['het scherm'] : []), ...(item.tv ? ['de tv'] : [])];
  if (!names.length) return { who: 'Elke andere speler', many: false };
  return { who: list(names), many: names.length > 1 };
}

/** The terminal message for a leak; with room for a room other than the overview's. */
export function describeLeak(leak, room = null) {
  const [first, ...rest] = leak.items;
  const { who, many } = seers(first);
  const of = first.owner_name ? ` van ${first.owner_name}` : '';
  const more = rest.length ? `, en nog ${rest.length} ${rest.length === 1 ? 'geheim' : 'geheimen'} op dezelfde plek,` : '';
  const capital = who[0].toUpperCase() + who.slice(1);
  return [
    `Lek${room ? ` in kamer ${room}` : ''}: ${leak.key}`,
    `  ${capital} ${many ? 'zien' : 'ziet'} ${JSON.stringify(first.value)}${of}${more} terwijl het nog geheim is. Hoort het zo, zet dan de regel hierboven in ${LEAK_FILE}.`,
  ].join('\n');
}
