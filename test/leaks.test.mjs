import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { gameFiles } from '../vendor/sdk/bin/templates.mjs';
import { DevEngine } from '../src/dev/engine.mjs';
import { createMemory, describeLeak, findLeaks, formatPath, isSecretKey, loadLeakRules, MAX_WORDS, parseLeakRules, parsePath, stats, textKey } from '../src/dev/leaks.mjs';
import { loadPackage } from '../src/dev/package.mjs';
import { startDev as startDevServer } from '../src/dev/server.mjs';
import { BIN, tempHome } from './helpers/run.mjs';

const HOST = '00000000-0000-4000-8000-00000000000a';
const DANI = '00000000-0000-4000-8000-00000000000b';
const SANDER = '00000000-0000-4000-8000-00000000000c';
const KEVIN = '00000000-0000-4000-8000-00000000000d';

/** A running room led by a quiz master, with Dani, Sander and Kevin and a screen. */
const room = (state = {}) => ({
  code: 'KXQWPA',
  round_id: 'ronde-1',
  host_player_id: null,
  config: { host_mode: 'moderator', display_enabled: true },
  settings: { prompt: 'Spelen we nog een ronde?' },
  set: null,
  players: [
    { id: DANI, name: 'Dani' },
    { id: SANDER, name: 'Sander' },
    { id: KEVIN, name: 'Kevin' },
  ],
  public_state: {},
  host_state: null,
  player_states: {},
  ...state,
});

/** Spyfall marks its location secret in .meleaks, as the docs show. */
const spyfall = parseLeakRules('geheim host_state.locatie\ngeheim player_states.*.locatie\n');

/** Runs set_states one after another with one memory; returns the leaks of each, as "van → naar". */
function play(states, options = {}) {
  const memory = createMemory();
  return states.map(state => findLeaks(room(state), { memory, ...options }).map(leak => leak.key));
}
const once = (state, options) => play([state], options)[0];

describe('what is secret', () => {
  test('texts of fewer than four letters or digits, texts of only digits, numbers and booleans never are', () => {
    assert.equal(textKey('Ja'), null);
    assert.equal(textKey('Elf'), null);
    assert.equal(textKey('1440'), null);
    assert.equal(textKey('12:30'), null);
    assert.equal(textKey('Rijn'), 'rijn');
    assert.equal(textKey('  Blauwe   VINVIS! '), 'blauwe vinvis');
    assert.deepEqual(once({ host_state: { answer: 'Elf', solution: '1440', correct: 7, secret: true }, public_state: { a: 'Elf', b: '1440', c: 7, d: true } }), []);
  });

  test('field names are split into words: correct and juist win over option words, hints never count', () => {
    const secret = ['answer', 'antwoord', 'correctAnswer', 'juiste_antwoord', 'oplossing', 'geheim', 'secretWord', 'woord', 'correct', 'correctOption', 'correctChoice', 'juisteKeuze', 'juisteOptie', 'rightChoice', 'goedeAntwoord', 'geheimeRol', 'geheime_kaart', 'answer2', 'secretWords', 'wordList'];
    for (const key of secret) assert.ok(isSecretKey(key), key);
    for (const key of ['answers', 'antwoorden', 'answerOptions', 'antwoord_hint', 'correctHint', 'keuzes', 'woorden', 'phase', 'right', 'goed', 'hand', 'geheimwoord']) assert.ok(!isSecretKey(key), key);
    for (const key of ['rol', 'role', 'rollen', 'playerRole']) {
      assert.ok(isSecretKey(key, { state: true }), `${key} in host_state and player_states`);
      assert.ok(!isSecretKey(key), `${key} in data.json names the rules`);
    }
    for (const key of ['locatie', 'location', 'plek']) assert.ok(!isSecretKey(key, { state: true }), `${key}: positions on a board are public`);
  });

  test('player names and ids, the room code, the settings and the title are public', () => {
    const state = { host_state: { answer: 'Dani', secret: { code: 'KXQWPA', id: DANI, vraag: 'Spelen we nog een ronde?', titel: 'Feesttafel' } } };
    const visible = { public_state: { winner: 'Dani', code: 'KXQWPA', who: DANI, prompt: 'Spelen we nog een ronde?', title: 'Feesttafel' } };
    assert.deepEqual(once({ ...state, ...visible }, { title: 'Feesttafel' }), []);
  });

  test('only fields with a secret name count: copies of a phase, a status, a hand or a whole model are no leak', () => {
    assert.deepEqual(once({ player_states: { [DANI]: { fase: 'kiezen', hand: ['Harten heer'] } }, public_state: { fase: 'kiezen' } }), []);
    assert.deepEqual(once({ player_states: { [DANI]: { status: 'Wachten' } }, public_state: { melding: 'Wachten op Sander' } }), []);
    assert.deepEqual(once({ player_states: { [DANI]: { hand: ['Rood 5', 'Blauw 2'] } }, public_state: { open: 'Rood 5' } }), [], 'Uno has two of every card');
    const model = { spelers: { [DANI]: { avatar: 'Kat', kleur: 'Blauw', status: 'Wachten' } } };
    assert.deepEqual(once({ host_state: model, public_state: model }), [], 'host_state as the whole model, public_state as its projection');
    const canvas = Array(50).fill('#ffffff');
    assert.deepEqual(once({ host_state: { tekeningen: { [DANI]: canvas } }, public_state: { tekening: canvas } }), []);
    assert.deepEqual(once({ host_state: { picks: { [DANI]: 'Een natte kat' } }, public_state: { keuzes: ['Een natte kat'] } }), [], 'what players wrote is not secret by name');
  });

  test('geheim in .meleaks adds fields, also in player_states', () => {
    const rules = parseLeakRules('geheim player_states.*.hand\ngeheim host_state.picks\n');
    assert.deepEqual(once({ player_states: { [DANI]: { hand: ['Harten heer', 'Schoppen twee'] } }, public_state: { handen: { [DANI]: ['Harten heer', 'Schoppen twee'] } } }, { rules }), ['player_states.*.hand[] → public_state.handen.*[]']);
    assert.deepEqual(once({ host_state: { picks: { [DANI]: 'Een natte kat' } }, public_state: { picks: { [DANI]: 'Een natte kat' } } }, { rules }), ['host_state.picks.* → public_state.picks.*']);
  });

  test('a whole number with a secret name next to a list of options makes that option secret, like in the quiz template', () => {
    const questions = [
      { text: 'Welke planeet staat het dichtst bij de zon?', answers: ['Venus', 'Mercurius', 'Mars'], correct: 1 },
      { text: 'Welke rivier stroomt door Keulen?', answers: ['Maas', 'Rijn', 'Elbe'], correct: 1 },
    ];
    const ask = (index, extra = {}) => ({ host_state: { questions, picks: {} }, public_state: { phase: 'question', question: questions[index].text, answers: questions[index].answers, ...extra } });
    assert.deepEqual(play([ask(0), ask(0, { phase: 'reveal', correct: 1 }), ask(1)]), [[], [], []], 'the options and the index are fine');
    assert.deepEqual(play([ask(0), ask(1, { correctAnswer: 'Rijn' })]), [[], ['host_state.questions[].correct → public_state.correctAnswer']]);
  });

  test('a number that counts something is no index, even with a secret name', () => {
    assert.deepEqual(once({ host_state: { ronde: { keuzes: ['Mars', 'Venus'], correctCount: 1 } }, public_state: { uitslag: 'Venus' } }), []);
    assert.deepEqual(once({ host_state: { ronde: { keuzes: ['Mars', 'Venus'], juisteScore: 1, aantalCorrect: 1 } }, public_state: { uitslag: 'Venus' } }), []);
    assert.deepEqual(once({ host_state: { ronde: { keuzes: ['Mars', 'Venus'], correct: 1 } }, public_state: { uitslag: 'Venus' } }), ['host_state.ronde.correct → public_state.uitslag']);
  });
});

describe('when a secret leaks', () => {
  test('a secret in public_state, also inside a longer text: every player, the screen, and the tv see it', () => {
    const [leak] = findLeaks(room({ host_state: { answer: 'Venus' }, public_state: { round: { hint: 'Het is VENUS!' } } }));
    assert.equal(leak.key, 'host_state.answer → public_state.round.hint');
    assert.deepEqual(leak.items, [{ owner: null, owner_name: null, value: 'Venus', viewers: [DANI, SANDER, KEVIN], names: ['Dani', 'Sander', 'Kevin'], display: true, tv: false }]);
    assert.equal(describeLeak(leak), 'Lek: host_state.answer → public_state.round.hint\n  Dani, Sander, Kevin en het scherm zien "Venus" terwijl het nog geheim is. Hoort het zo, zet dan de regel hierboven in .meleaks.');
    assert.deepEqual(once({ host_state: { answer: 'Venus' }, public_state: { hint: 'Venusberg' } }), [], 'only whole words');
    const [tv] = findLeaks(room({ config: { host_mode: 'tv', display_enabled: false }, host_state: { answer: 'Venus' }, public_state: { hint: 'Venus' } }));
    assert.equal(tv.items[0].tv, true, 'in a tv room the host page is the shared screen');
    assert.match(describeLeak(tv), /Dani, Sander, Kevin en de tv zien "Venus"/);
  });

  test('a host who plays along may see everything; with only one other player the verb agrees', () => {
    const playing = { host_player_id: DANI, config: { host_mode: 'playing', display_enabled: false } };
    const [leak] = findLeaks(room({ ...playing, players: [{ id: DANI, name: 'Dani' }, { id: SANDER, name: 'Sander' }], host_state: { answer: 'Venus' }, public_state: { hint: 'Venus' } }));
    assert.deepEqual(leak.items[0].names, ['Sander']);
    assert.match(describeLeak(leak), /Sander ziet "Venus"/);
    const told = { player_states: { [SANDER]: { rol: 'Weerwolf' }, [DANI]: { rol: 'Weerwolf', anderen: [{ id: SANDER, rol: 'Weerwolf' }] } } };
    assert.deepEqual(once({ ...playing, ...told }), [], 'the host seat sees all player_states anyway');
  });

  test('a reveal is not a leak: the secret was hidden in an earlier set_state', () => {
    const steps = play([
      { host_state: { answer: 'Venus' }, public_state: { phase: 'vraag' } },
      { host_state: { answer: 'Venus' }, public_state: { phase: 'onthulling', answer: 'Venus' } },
    ]);
    assert.deepEqual(steps, [[], []]);
  });

  test('a limit: a secret that becomes visible in a later set_state counts as a reveal', () => {
    const location = { host_state: { locatie: 'Ziekenhuis' }, player_states: { [DANI]: { locatie: 'Ziekenhuis' }, [KEVIN]: { locatie: 'Ziekenhuis' } } };
    assert.deepEqual(play([{ ...location, public_state: { fase: 'start' } }, { ...location, public_state: { fase: 'vragen', debug: 'Ziekenhuis' } }], { rules: spyfall }), [[], []]);
    assert.deepEqual(once({ ...location, public_state: { fase: 'start', debug: 'Ziekenhuis' } }, { rules: spyfall }), ['host_state.locatie → public_state.debug'], 'at once it leaks');
  });

  test('on the same spot of public_state before it became secret, it was public; elsewhere it leaks', () => {
    assert.deepEqual(play([{ public_state: { intro: 'Het thema is Dieren' } }, { public_state: { intro: 'Het thema is Dieren' }, host_state: { answer: 'Dieren' } }]), [[], []]);
    const quiz = play([
      { host_state: { answer: 'Mercurius' }, public_state: { vraag: 'Welke planeet is het kleinst?', opties: ['Mercurius', 'Venus', 'Aarde'] } },
      { host_state: { answer: 'Mercurius' }, public_state: { vraag: 'Welke planeet is het kleinst?', antwoord: 'Mercurius' } },
      { host_state: { answer: 'Venus' }, public_state: { vraag: 'Welke planeet is het heetst?', hint: 'Het is Venus' } },
    ]);
    assert.deepEqual(quiz, [[], [], ['host_state.answer → public_state.hint']], 'an earlier option that is the next answer');
  });

  test('a whole item among others that are not secrets of the same owner hides which one it is', () => {
    assert.deepEqual(once({ host_state: { answer: 'Venus' }, public_state: { options: ['Mars', 'Venus', 'Jupiter'] } }), []);
    const roles = { player_states: { [DANI]: { rol: 'Weerwolf' }, [SANDER]: { rol: 'Ziener' }, [KEVIN]: { rol: 'Burger' } }, public_state: { rollen: ['Weerwolf', 'Ziener', 'Burger'] } };
    assert.deepEqual(once(roles), [], 'the roles in this game');
    assert.deepEqual(once({ player_states: { [DANI]: { antwoord: 'Een natte kat' }, [SANDER]: { antwoord: 'Een droge hond' } }, public_state: { keuzes: ['Een droge hond', 'Een natte kat'] } }), [], 'Fibbage');
    assert.deepEqual(once({ player_states: { [DANI]: { rol: 'Weerwolf' } }, public_state: { log: ['Ronde 1 begint', 'Dani is de Weerwolf'] } }), ['player_states.*.rol → public_state.log[]'], 'a sentence is not an option');
    assert.deepEqual(once({ host_state: { answer: 'Venus' }, public_state: { hints: ['Het is Venus', 'Venus is heet'] } }), ['host_state.answer → public_state.hints[]']);
  });

  test('one leak per pair of paths, with per secret its owner, its value and only who did not know it', () => {
    const [leak] = findLeaks(room({ player_states: { [DANI]: { rol: 'Weerwolf' }, [SANDER]: { rol: 'Ziener' }, [KEVIN]: { rol: 'Burger' } }, public_state: { spelers: [{ naam: 'Dani', rol: 'Weerwolf' }, { naam: 'Sander', rol: 'Ziener' }, { naam: 'Kevin', rol: 'Burger' }] } }));
    assert.equal(leak.key, 'player_states.*.rol → public_state.spelers[].rol');
    assert.deepEqual(
      leak.items.map(item => [item.owner_name, item.value, item.names]),
      [
        ['Dani', 'Weerwolf', ['Sander', 'Kevin']],
        ['Sander', 'Ziener', ['Dani', 'Kevin']],
        ['Kevin', 'Burger', ['Dani', 'Sander']],
      ],
    );
    assert.match(describeLeak(leak), /Sander, Kevin en het scherm zien "Weerwolf" van Dani, en nog 2 geheimen op dezelfde plek, terwijl het nog geheim is\./);
  });

  test('to another player only through a text about the owner, and not when they share the secret', () => {
    const shared = { player_states: { [DANI]: { locatie: 'Ziekenhuis' }, [SANDER]: { locatie: 'Ziekenhuis', begint: DANI }, [KEVIN]: { spion: true } } };
    assert.deepEqual(once(shared, { rules: spyfall }), [], 'an id in another field does not make the location about Dani');
    assert.deepEqual(once({ player_states: { [DANI]: { rol: 'Burger' }, [SANDER]: { rol: 'Burger', buurman: DANI }, [KEVIN]: { rol: 'Weerwolf' } } }), []);
    const [leak] = findLeaks(room({ player_states: { [DANI]: { rol: 'Weerwolf' }, [SANDER]: { rol: 'Burger', anderen: [{ id: DANI, rol: 'Weerwolf' }] } } }));
    assert.equal(leak.key, 'player_states.*.rol → player_states.*.anderen[].rol');
    assert.deepEqual([leak.items[0].names, leak.display], [['Sander'], false]);
    assert.equal(describeLeak(leak), 'Lek: player_states.*.rol → player_states.*.anderen[].rol\n  Sander ziet "Weerwolf" van Dani terwijl het nog geheim is. Hoort het zo, zet dan de regel hierboven in .meleaks.');
    assert.deepEqual(once({ player_states: { [DANI]: { rol: 'Weerwolf' }, [SANDER]: { rol: 'Burger', info: 'Dani is de Weerwolf' } } }), ['player_states.*.rol → player_states.*.info'], 'the owner by name');
    assert.deepEqual(once({ player_states: { [DANI]: { rol: 'Weerwolf' }, [SANDER]: { rol: 'Weerwolf', anderen: [{ id: DANI, rol: 'Weerwolf' }] } } }), [], 'wolves know each other');
  });

  test('a secret of the host or data.json for one player is the host\'s choice; for every player it is public', () => {
    assert.deepEqual(once({ host_state: { word: 'Olifant' }, player_states: { [DANI]: { word: 'Olifant' } } }), []);
    const hint = { hint: 'Het is Venus' };
    assert.deepEqual(once({ host_state: { answer: 'Venus' }, player_states: { [DANI]: hint, [SANDER]: hint } }), [], 'two of three players, like Spyfall with an empty state for the spy');
    const [leak] = findLeaks(room({ host_state: { answer: 'Venus' }, player_states: { [DANI]: hint, [SANDER]: hint, [KEVIN]: hint } }));
    assert.equal(leak.key, 'host_state.answer → player_states.*.hint');
    assert.deepEqual(leak.items[0].names, ['Dani', 'Sander', 'Kevin']);
    const data = { woorden: [{ woord: 'Fiets', verboden: ['Wiel', 'Trappen'] }] };
    assert.deepEqual(once({ player_states: { [DANI]: { uitleggen: 'Fiets', verboden: ['Wiel', 'Trappen'] } } }, { data }), [], 'Taboo: the explainer gets the word from data.json');
  });

  test('a new round starts with a clean memory', () => {
    const memory = createMemory();
    findLeaks(room({ host_state: { answer: 'Venus' } }), { memory });
    assert.equal(findLeaks(room({ host_state: { answer: 'Venus' }, public_state: { a: 'Venus' } }), { memory }).length, 0);
    assert.equal(findLeaks(room({ round_id: 'ronde-2', host_state: { answer: 'Venus' }, public_state: { a: 'Venus' } }), { memory }).length, 1);
  });

  test(`a secret of up to ${MAX_WORDS} words is found inside a longer text; a longer one only as the whole text`, () => {
    const long = 'een twee drie vier vijf zes zeven acht negen tien elf twaalf dertien';
    const twelve = long.split(' ').slice(0, MAX_WORDS).join(' ');
    assert.deepEqual(once({ host_state: { answer: twelve }, public_state: { a: `Zin: ${long}.` } }), ['host_state.answer → public_state.a']);
    assert.deepEqual(once({ host_state: { answer: long }, public_state: { a: `Zin: ${long}.` } }), []);
    assert.deepEqual(once({ host_state: { answer: long }, public_state: { a: long } }), ['host_state.answer → public_state.a']);
  });
});

describe('records and pools: data.json and lists in host_state', () => {
  const data = {
    vragen: [
      { vraag: 'Welke planeet staat het dichtst bij de zon?', keuzes: ['Mercurius', 'Venus', 'Mars'], antwoord: 'Mercurius' },
      { vraag: 'Welke rivier stroomt door Keulen?', keuzes: ['Rijn', 'Maas', 'Elbe'], antwoord: 'Rijn' },
      { vraag: 'Wat is de kleinste planeet?', keuzes: ['Mars', 'Mercurius'], antwoord: 'Mars' },
    ],
  };

  test('a secret field of a record counts from the moment the record is first shown', () => {
    const steps = play(
      [
        { public_state: { vraag: 'Vraag 1: Welke planeet staat het dichtst bij de zon?', keuzes: ['Mercurius', 'Venus', 'Mars'] } },
        { public_state: { vraag: 'Vraag 1: Welke planeet staat het dichtst bij de zon?', antwoord: 'Mercurius' } },
        { public_state: { vraag: 'Wat is de kleinste planeet?', uitleg: 'Het is Mars.' } },
      ],
      { data },
    );
    assert.deepEqual(steps, [[], [], ['data.json:vragen[].antwoord → public_state.uitleg']]);
  });

  test('the answer of a question that is not shown is a coincidence', () => {
    assert.deepEqual(once({ public_state: { vraag: 'Welke rivier stroomt door Keulen?', keuzes: ['Rijn', 'Maas', 'Elbe'], vorige: 'Mars' } }, { data }), []);
  });

  test('two records with the same answer are two secrets', () => {
    const same = { vragen: [{ vraag: 'Welke planeet is het heetst?', antwoord: 'Venus' }, { vraag: 'Welke planeet heet naar de godin van de liefde?', antwoord: 'Venus' }] };
    const steps = play(
      [{ public_state: { vraag: same.vragen[0].vraag } }, { public_state: { vraag: same.vragen[0].vraag, antwoord: 'Venus' } }, { public_state: { vraag: same.vragen[1].vraag, hint: 'Venus' } }],
      { data: same },
    );
    assert.deepEqual(steps, [[], [], ['data.json:vragen[].antwoord → public_state.hint']]);
  });

  test('a list in host_state: a question with its answer leaks when shown, a history written at the reveal does not', () => {
    const bank = [
      { vraag: 'Welke planeet staat het dichtst bij de zon?', antwoord: 'Mercurius' },
      { vraag: 'Welke rivier stroomt door Keulen?', antwoord: 'Rijn' },
    ];
    const steps = play([
      { host_state: { bank }, public_state: { vraag: bank[0].vraag } },
      { host_state: { bank }, public_state: { vraag: bank[0].vraag, antwoord: 'Mercurius' } },
      { host_state: { bank }, public_state: { vraag: bank[1].vraag, antwoord: 'Rijn' } },
    ]);
    assert.deepEqual(steps, [[], [], ['host_state.bank[].antwoord → public_state.antwoord']]);
    const history = play([
      { public_state: { fase: 'vraag', vraag: 'Welke planeet is het heetst?' }, host_state: { history: [] } },
      { public_state: { fase: 'onthulling', vraag: 'Welke planeet is het heetst?', antwoord: 'Venus' }, host_state: { history: [{ vraag: 'Welke planeet is het heetst?', antwoord: 'Venus' }] } },
    ]);
    assert.deepEqual(history, [[], []]);
  });

  test('a word from a pool is secret once it reaches host_state or player_states', () => {
    const words = { secretWords: ['Olifant', 'Giraf', 'Pinguin'] };
    assert.deepEqual(once({ host_state: { word: 'Olifant' }, player_states: { [DANI]: { word: 'Olifant' } }, public_state: { gok: 'Is het een giraf?' } }, { data: words }), [], 'a guess');
    assert.deepEqual(once({ host_state: { beurt: 'Pinguin' }, public_state: { scherm: 'Teken een pinguin' } }, { data: words }), ['data.json:secretWords[] → public_state.scherm']);
  });

  test('data.json is indexed once, and a large one stays fast', () => {
    const big = { vragen: Array.from({ length: 5000 }, (_, index) => ({ vraag: `Vraag nummer ${index} over het onderwerp ${index * 7}?`, antwoord: `Antwoord ${index} luidt ${index * 3} keer` })) };
    const memory = createMemory();
    const built = stats.dataIndexes;
    for (let step = 0; step < 200; step += 1) {
      findLeaks(room({ host_state: { index: step }, public_state: { vraag: big.vragen[step].vraag, scores: { [DANI]: step } } }), { data: big, memory, budget: 1000 });
    }
    const leaks = findLeaks(room({ public_state: { vraag: big.vragen[300].vraag, antwoord: big.vragen[300].antwoord } }), { data: big, memory, budget: 1000 });
    assert.equal(leaks.length, 1);
    assert.equal(stats.dataIndexes, built + 1);
  });
});

describe('the time budget', () => {
  test('a long list of secrets is checked in linear time', () => {
    const rules = parseLeakRules('geheim host_state.tekeningen\n');
    const canvas = Array(6400).fill('#ffffff');
    const start = performance.now();
    const leaks = findLeaks(room({ host_state: { tekeningen: { [DANI]: canvas } }, public_state: { tekening: canvas } }), { rules, budget: 10_000 });
    assert.deepEqual(leaks.map(leak => leak.key), ['host_state.tekeningen.*[] → public_state.tekening[]']);
    assert.ok(performance.now() - start < 2000, 'was 25 s when every cell was compared with every cell');
  });

  test('a skipped set_state is checked at the next one, so a leak right after a skip is still found', () => {
    const memory = createMemory();
    const ask = (answer, hint) => room({ host_state: { answer }, public_state: { fase: 'vraag', ...(hint ? { hint } : {}) } });
    assert.deepEqual(findLeaks(ask('Venus'), { memory }), []);
    assert.deepEqual(findLeaks(ask('Mars!'), { memory, budget: -1 }), []);
    assert.equal(memory.skipped, 1);
    assert.deepEqual(findLeaks(ask('Jupiter', 'Het is Jupiter'), { memory }).map(leak => leak.value), ['Jupiter'], 'compared with the skipped one');
    assert.deepEqual(findLeaks(ask('Jupiter', 'Het is Jupiter'), { memory }), []);
    assert.deepEqual(findLeaks(ask('Saturnus', 'Saturnus'), { memory, budget: -1 }), []);
    assert.deepEqual(findLeaks(ask('Saturnus', 'Saturnus'), { memory }).map(leak => leak.value), ['Saturnus'], 'a leak in the skipped one comes late, but comes');
  });

  test('when the skipped set_state is still too slow, nothing is compared until a check succeeds', () => {
    const memory = createMemory();
    findLeaks(room({ host_state: { answer: 'Venus' } }), { memory, budget: -1 });
    assert.deepEqual(findLeaks(room({ host_state: { answer: 'Mars!' }, public_state: { hint: 'Mars!' } }), { memory, budget: -1 }), []);
    assert.deepEqual(findLeaks(room({ host_state: { answer: 'Mars!' }, public_state: { hint: 'Mars!' } }), { memory }), [], 'nothing to compare with');
    assert.equal(findLeaks(room({ host_state: { answer: 'Jupiter' }, public_state: { hint: 'Jupiter' } }), { memory }).length, 1);
  });
});

describe('.meleaks', () => {
  test('paths print and read back the same way', () => {
    for (const text of ['host_state.answer', 'player_states.*.hand[]', 'public_state.round["de hint"]', 'data.json:vragen[].antwoord', 'data.json:[].woord']) {
      assert.equal(formatPath(parsePath(text)), text);
    }
    assert.equal(parsePath('ergens.anders'), null);
    assert.equal(parsePath('host_state.a b'), null);
  });

  test('a path allows itself and everything below it; * is one key and [] any position', () => {
    const rules = parseLeakRules('host_state.geheim -> public_state\n* → public_state.log[]\n');
    const state = { host_state: { geheim: { thema: 'Dieren' } }, public_state: { titel: 'Dieren' } };
    assert.deepEqual(once(state), ['host_state.geheim.thema → public_state.titel']);
    assert.deepEqual(once(state, { rules }), []);
    assert.deepEqual(once({ player_states: { [DANI]: { geheim: 'Paard naar f3' } }, public_state: { log: ['Paard naar f3'] } }, { rules }), []);
  });

  test('# starts a remark outside quotes; # and arrows inside a quoted key are part of it', () => {
    const rules = parseLeakRules('host_state.a → public_state.b # zo hoort het\n# alleen een opmerking\nhost_state["x → #y"] -> public_state["c->d"]\n');
    assert.deepEqual(rules.allow.map(rule => [formatPath(rule.from), formatPath(rule.to)]), [['host_state.a', 'public_state.b'], ['host_state["x → #y"]', 'public_state["c->d"]']]);
  });

  test('a wrong line stops with its line number', () => {
    assert.throws(() => parseLeakRules('# ok\n\nhost_state.answer public_state.hint\n'), /\.meleaks regel 3: host_state\.answer public_state\.hint is geen lek/);
    assert.throws(() => parseLeakRules('public_state.a → public_state.b'), /regel 1: public_state\.a is geen pad in host_state, player_states of data\.json/);
    assert.throws(() => parseLeakRules('host_state.a → host_state.b'), /regel 1: host_state\.b is geen pad in public_state of player_states/);
    assert.throws(() => parseLeakRules('geheim vragen[].uitleg'), /regel 1: vragen\[\]\.uitleg is geen pad in host_state, player_states of data\.json/);
    assert.throws(() => parseLeakRules('host_state.a → public_state.b → public_state.c'), /regel 1: .* is geen lek/);
  });

  test('a game folder without .meleaks has no rules', async () => {
    const { home, cleanup } = await tempHome();
    try {
      assert.deepEqual(await loadLeakRules(home), { secret: [], allow: [] });
      await writeFile(join(home, '.meleaks'), 'geheim host_state.locatie\n');
      assert.equal((await loadLeakRules(home)).secret.length, 1);
    } finally {
      await cleanup();
    }
  });
});

async function writeGame(root, slug, extra = {}, options = {}) {
  const files = { ...gameFiles(slug, options), ...extra };
  const dir = join(root, slug);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), content);
  }
  return dir;
}

async function until(check, what, timeout = 8000) {
  const start = Date.now();
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

describe('the dev engine', () => {
  let home;
  let cleanup;
  before(async () => ({ home, cleanup } = await tempHome()));
  after(() => cleanup());

  /** A running room of the template (the creator plays along) with Dani and Sander; send() publishes a state. */
  async function lobby(slug, observe = null) {
    const pkg = await loadPackage(await writeGame(home, slug));
    const events = [];
    const engine = new DevEngine({ game: { metadata: pkg.metadata, data: null, leakVersion: 0 }, observe: observe ?? ((type, code, extra) => events.push({ type, code, extra })) });
    const host = engine.createRoom({ game_id: slug });
    const players = ['Dani', 'Sander'].map(name => engine.join(host.code, name));
    let version;
    const start = () => {
      for (const player of players) engine.ready(host.code, player.token, true);
      version = engine.lifecycle(host.code, host.token, 'running').version;
    };
    start();
    const send = state => (version = engine.setState(host.code, host.token, { expected_version: version, host_state: null, player_states: {}, ...state }).version);
    const restart = () => {
      engine.lifecycle(host.code, host.token, 'finished');
      engine.lifecycle(host.code, host.token, 'lobby');
      start();
    };
    const leaks = () => events.filter(event => event.type === 'leak').map(event => [event.extra.key, event.extra.value]);
    return { engine, host, players, events, send, restart, leaks };
  }

  test('reports a leak once per path and value, again with another value, after a reload and in a new round', async () => {
    const { engine, host, players, events, send, restart, leaks } = await lobby('lekkage');
    const ask = answer => send({ public_state: { fase: 'vraag', hint: `Het is ${answer}` }, host_state: { antwoord: answer } });
    send({ public_state: { fase: 'vraag' }, host_state: { antwoord: 'Venus' } });
    send({ public_state: { fase: 'onthulling', antwoord: 'Venus' }, host_state: { antwoord: 'Venus' } });
    assert.deepEqual(leaks(), [], 'a reveal');
    ask('Jupiter');
    ask('Jupiter');
    send({ public_state: { fase: 'vraag' }, host_state: { antwoord: 'Saturnus' } });
    ask('Jupiter');
    assert.deepEqual(leaks(), [['host_state.antwoord → public_state.hint', 'Jupiter']], 'the same path and value is the same leak');
    ask('Neptunus');
    assert.equal(leaks().length, 2, 'another value on the same path is reported, so a fix can be seen');
    engine.game.leakVersion = 1;
    send({ public_state: { fase: 'vraag' }, host_state: { antwoord: 'Saturnus' } });
    ask('Jupiter');
    assert.equal(leaks().length, 3, 'after a reload of the game or .meleaks');
    restart();
    ask('Jupiter');
    assert.equal(leaks().length, 4, 'in a new round');
    const [first] = events.filter(event => event.type === 'leak');
    assert.equal(first.code, host.code);
    assert.deepEqual(first.extra.viewers, players.map(player => player.player_id), 'everyone but the creator, who plays along');
  });

  test('a fault never breaks set_state and is told once; a game without secret fields hears how to mark them', async () => {
    const broken = await lobby('kapot');
    Object.defineProperty(broken.engine.game, 'leakRules', {
      get() {
        throw new Error('regels onleesbaar');
      },
    });
    broken.send({ public_state: { a: 'b' } });
    broken.send({ public_state: { a: 'c' } });
    assert.deepEqual(
      broken.events.filter(event => event.type === 'leak-notice').map(event => event.extra),
      [`me dev kon kamer ${broken.host.code} niet op lekken controleren: regels onleesbaar. Het spel gaat gewoon door.`],
    );
    const notices = events => events.filter(event => event.type === 'leak-notice').map(event => event.extra);
    const plain = await lobby('zonder-geheimen');
    for (let step = 0; step < 4; step += 1) plain.send({ public_state: { fase: `ronde ${step}` }, host_state: { woordje: 'Olifant' }, player_states: { [plain.players[0].player_id]: { kaart: 'Harten heer' } } });
    assert.deepEqual(notices(plain.events), [
      `De lekdetector ziet in kamer ${plain.host.code} geen geheime velden: host_state en player_states hebben tekst, maar geen veld met een geheime naam zoals antwoord of geheim. Markeer ze met geheim <pad> in .meleaks, zoals geheim player_states.*.hand.`,
    ]);
    const marked = await lobby('met-geheimen');
    for (let step = 0; step < 4; step += 1) marked.send({ public_state: { fase: `ronde ${step}` }, host_state: { antwoord: 'Olifant', woordje: 'Giraf' } });
    assert.deepEqual(notices(marked.events), [], 'a game with a secret field gets no hint');
    const loud = await lobby('luid', type => {
      if (type === 'leak') throw new Error('terminal weg');
    });
    assert.doesNotThrow(() => loud.send({ public_state: { hint: 'Venus' }, host_state: { antwoord: 'Venus' } }));
  });
});

describe('me dev marks the seats that see a secret', () => {
  let home;
  let cleanup;
  const running = [];
  before(async () => ({ home, cleanup } = await tempHome()));
  after(async () => {
    for (const dev of running) await dev.close();
    await cleanup();
  });

  async function serve(slug, extra = {}, options = {}) {
    const dir = await writeGame(home, slug, extra, options);
    const logs = [];
    const dev = await startDevServer({ dir, port: 0, players: 2, log: text => logs.push(text), warn: text => logs.push(text) });
    running.push(dev);
    const { session, engine } = dev;
    const host = session.host.credential;
    for (const seat of session.players) engine.ready(host.code, seat.credential.token, true);
    let { version } = engine.lifecycle(host.code, host.token, 'running');
    const [dani, sander] = session.players.map(seat => seat.credential.player_id);
    const send = state => ({ version } = engine.setState(host.code, host.token, { expected_version: version, host_state: null, player_states: {}, ...state }));
    const marks = () => Object.fromEntries(session.state().seats.map(seat => [seat.label, seat.leaks.map(leak => `${leak.from} → ${leak.to} ${leak.value}`)]));
    return { dev, dir, logs, host, dani, sander, send, marks };
  }

  const leak = (dani, sander, hostSeat) => {
    const player_states = { [dani]: { rol: 'Weerwolf' }, [sander]: { rol: 'Burger', anderen: [{ id: dani, rol: 'Weerwolf' }] } };
    if (hostSeat) player_states[hostSeat] = { rol: 'Burger', anderen: [{ id: dani, rol: 'Weerwolf' }] };
    return { public_state: { hint: 'Het antwoord is Venus' }, host_state: { answer: 'Venus' }, player_states };
  };
  const hint = 'host_state.answer → public_state.hint Venus';
  const told = 'player_states.*.rol → player_states.*.anderen[].rol Weerwolf';

  test('in a tv room the host page is the shared screen and is marked', async () => {
    const { dani, sander, send, marks, logs } = await serve('lek-tv', {}, { hostModes: ['tv', 'playing'] });
    send(leak(dani, sander));
    assert.deepEqual(marks(), { Spelleider: [hint], Scherm: [hint], Dani: [hint], Sander: [hint, told] });
    assert.ok(logs.some(text => text.includes('Dani, Sander, het scherm en de tv zien "Venus"')), logs.join('\n'));
  });

  test('a creator who plays along sees everything and is not marked, nor named', async () => {
    const { dani, sander, host, send, marks, logs } = await serve('lek-meespelen', {}, { hostModes: ['playing', 'tv'] });
    send(leak(dani, sander, host.player_id));
    assert.deepEqual(marks(), { Spelleider: [], Scherm: [hint], Dani: [hint], Sander: [hint, told] });
    assert.ok(logs.some(text => text.includes('Sander ziet "Weerwolf" van Dani')), logs.join('\n'));
  });

  test('.meleaks is read again without reloading the seats; a broken one is shown like a broken manifest', async () => {
    const { dev, dir, dani, sander, send, marks, logs } = await serve('lek-regels', { '.meleaks': '# nog niets\n' });
    // Let the file events of writing the game pass, as the reload test in dev.test.mjs does.
    await new Promise(resolve => setTimeout(resolve, 400));
    send(leak(dani, sander));
    assert.deepEqual(marks().Dani, [hint]);
    const generation = dev.project.generation;
    const reads = () => logs.filter(text => text === '.meleaks opnieuw gelezen.').length;
    const before = reads();
    await writeFile(join(dir, '.meleaks'), 'host_state.answer → public_state.hint # dat mag hier\n');
    await until(() => dev.project.leakRules.allow.length === 1 && reads() > before, 'the rules to be read again').catch(error => {
      throw new Error(`${error.message}: ${JSON.stringify(logs)}`);
    });
    assert.equal(dev.project.generation, generation, 'the seats were not reloaded');
    assert.deepEqual(marks().Dani, [], 'the marks start over');
    send({ ...leak(dani, sander), host_state: { answer: 'Saturnus' }, public_state: { hint: 'Saturnus' } });
    assert.deepEqual(marks().Dani, [], 'now allowed');
    await writeFile(join(dir, '.meleaks'), 'onzin\n');
    await until(() => logs.some(text => text.startsWith('Fout in de game: .meleaks regel 1: onzin is geen lek')), 'the broken rules');
    assert.match(dev.session.state().problem, /\.meleaks regel 1/);
    await writeFile(join(dir, '.meleaks'), '# weer goed\n');
    await until(() => logs.includes('De game is weer in orde.'), 'the fixed rules');
    assert.equal(dev.session.state().problem, null);
  });
});

describe('me dev in the terminal', () => {
  let home;
  let cleanup;
  let run;
  before(async () => ({ home, cleanup } = await tempHome()));
  after(async () => {
    if (run?.code === null) run.child.kill('SIGTERM');
    await run?.exited;
    await cleanup();
  });

  test('shows a leak once and marks the seats that see it, until Nieuwe kamer', async () => {
    await writeGame(home, 'lekspel', { '.meleaks': '# Het thema is geheim, maar de titel mag het noemen.\nhost_state.geheim_thema → public_state.titel\n' });
    const child = spawn(process.execPath, [BIN, 'dev', 'lekspel', '--port', '0', '--no-open'], { cwd: home, env: { PATH: process.env.PATH, HOME: home }, stdio: ['ignore', 'pipe', 'pipe'] });
    run = { child, stdout: '', stderr: '', code: null };
    child.stdout.on('data', chunk => (run.stdout += chunk));
    child.stderr.on('data', chunk => (run.stderr += chunk));
    run.exited = new Promise(resolve => child.on('close', code => resolve((run.code = code))));
    const url = (await until(() => /Overzicht: (http:\/\/127\.0\.0\.1:\d+)/.exec(run.stdout) || (run.code !== null && ['', null]), 'me dev to start'))[1];
    assert.ok(url, run.stderr);
    const call = async (path, { method = 'GET', token, body } = {}) => {
      const headers = body === undefined ? {} : { 'content-type': 'application/json' };
      if (token) headers.authorization = `Bearer ${token}`;
      const response = await fetch(`${url}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      return response.json();
    };
    const state = await call('/__me/state');
    const credential = seat => JSON.parse(decodeURIComponent(seat.hash));
    const host = credential(state.seats.find(seat => seat.role === 'host'));
    const players = state.seats.filter(seat => seat.role === 'player').map(credential);
    for (const player of players) await call(`/api/v1/rooms/${host.code}/ready`, { method: 'POST', token: player.token, body: { ready: true } });
    let { version } = await call(`/api/v1/rooms/${host.code}/lifecycle`, { method: 'POST', token: host.token, body: { status: 'running' } });
    const send = async (public_state, host_state) => {
      const view = await call(`/api/v1/rooms/${host.code}/state`, { method: 'PUT', token: host.token, body: { expected_version: version, public_state, host_state } });
      assert.equal(view.version, version + 1, JSON.stringify(view));
      version = view.version;
    };
    await send({ titel: 'Dieren', ronde: { hint: 'Het is een Olifant' } }, { geheim_thema: 'Dieren', antwoord: 'Olifant' });
    await send({ titel: 'Dieren', ronde: { hint: 'Het is een Olifant' } }, { geheim_thema: 'Dieren', antwoord: 'Olifant' });
    await until(() => run.stderr.includes('Lek: host_state.antwoord → public_state.ronde.hint'), 'the leak in the terminal');
    assert.match(run.stderr, /Dani, Sander en het scherm zien "Olifant" terwijl het nog geheim is\. Hoort het zo, zet dan de regel hierboven in \.meleaks\./);
    const marked = await until(async () => {
      const seats = (await call('/__me/state')).seats;
      return seats.some(seat => seat.leaks.length) && seats;
    }, 'the marked seats');
    const leak = { from: 'host_state.antwoord', to: 'public_state.ronde.hint', value: 'Olifant' };
    assert.deepEqual(
      marked.map(seat => [seat.label, seat.leaks]),
      [['Spelleider', []], ['Scherm', [leak]], ['Dani', [leak]], ['Sander', [leak]]],
    );
    assert.equal(run.stderr.match(/Lek:/g).length, 1, 'once per leak, and .meleaks allows the title');
    await call('/__me/room', { method: 'POST' });
    assert.ok((await call('/__me/state')).seats.every(seat => seat.leaks.length === 0), 'a new room starts clean');
  });
});
