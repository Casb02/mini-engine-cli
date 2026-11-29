// The rules, played without a server: testGame (from the SDK's test entry, copied to types/) runs setup, moves and timers
// on a fake clock with a fixed seed, and shows what each seat would see.
import test from 'node:test';
import assert from 'node:assert/strict';
import { testGame } from '../types/mini-engine-test.js';
import quiz, { REVEAL_MS, imageOf, parseQuestion } from '../assets/logic.js';

const gameData = {
  questions: [
    { question: 'Hoeveel poten heeft een spin? | Acht | Zes | Tien', image: '/media/0123456789abcdef0123456789abcdef' },
    { question: 'Welke kleur krijg je met blauw en geel? | Groen | Paars' },
    { question: 'Hoeveel zijden heeft een zeshoek? | Zes | Vijf | Acht | Zeven', image: 'assets/vragen/zeshoek.png' },
    'kapot',
  ],
};
const settings = { count: 3, seconds: 20 };
const RIGHT = ['Acht', 'Groen', 'Zes'];
/** The index of the right answer on screen now. @param {ReturnType<typeof testGame>} game */
const rightAnswer = game => {
  const { answers } = /** @type {{ answers: string[] }} */ (game.view(null).public_state);
  return answers.findIndex(answer => RIGHT.includes(answer));
};

test('a question needs two to six answers and may have a picture', () => {
  assert.deepEqual(parseQuestion({ question: ' Waar? | Hier | Daar ' }), { text: 'Waar?', answers: ['Hier', 'Daar'], image: null });
  assert.equal(parseQuestion({ question: 'Alleen een vraag | Ja' }), null);
  assert.equal(parseQuestion('Waar? | Hier | Daar'), null);
  assert.equal(parseQuestion({ question: 'Wie? | Ik | Jij', image: '/media/kat.jpg' })?.image, '/media/kat.jpg');
});

test('only images from a set or the package are shown', () => {
  for (const image of ['/media/0123456789abcdef0123456789abcdef', '/media/kat.jpg', 'assets/vragen/1.png']) assert.equal(imageOf(image), image);
  for (const image of ['', 'assets/../manifest.json', '/media/..', 'https://example.com/kat.png', 'javascript:alert(1)', 42]) assert.equal(imageOf(image), null);
});

test('a full quiz: answers stay secret until the reveal, then points, the next question and the end', () => {
  const game = testGame(quiz, { players: ['dani', 'sander'], settings, gameData, seed: 1 });
  game.start();
  const first = game.view('sander').public_state;
  assert.equal(first.correct, null, 'the right answer stays secret');
  assert.doesNotMatch(JSON.stringify(game.view('sander')), /"correct":\d/);
  const right = rightAnswer(game);
  game.act('dani', 'answer', { choice: right });
  assert.deepEqual(game.view('dani').private_state, { pick: right });
  assert.equal(game.view('sander').private_state, null, 'nobody sees another answer');
  assert.throws(() => game.act('dani', 'answer', { choice: right }), { reason: 'already_answered' });
  assert.throws(() => game.act('pim', 'answer', { choice: right }), { reason: 'not_a_player' });
  assert.throws(() => game.act('sander', 'answer', { choice: 9 }), { reason: 'no_such_answer' });
  game.act('sander', 'answer', { choice: (right + 1) % 2 });
  assert.equal(game.state?.phase, 'reveal', 'everyone answered, so the answer shows at once');
  assert.deepEqual(game.state?.scores, { dani: 1, sander: 0 });
  assert.throws(() => game.act('sander', 'answer', { choice: right }), { reason: 'too_late' });

  for (let round = 1; round < 3; round += 1) {
    game.advance(REVEAL_MS);
    assert.equal(game.state?.phase, 'question');
    game.act('dani', 'answer', { choice: rightAnswer(game) });
    game.advance(settings.seconds * 1000);
    assert.equal(game.state?.phase, 'reveal', 'time is up for sander');
  }
  game.advance(REVEAL_MS);
  assert.equal(game.state?.phase, 'done');
  assert.equal(game.status, 'finished');
  assert.deepEqual(game.awards, [{ player_id: 'dani', achievement_id: 'perfect' }]);
});

test('the same seed asks the same questions in the same order', () => {
  const order = seed => {
    const game = testGame(quiz, { players: ['dani'], settings, gameData, seed });
    game.start();
    return game.state?.questions.map(question => `${question.text}:${question.correct}`).join(' / ');
  };
  assert.equal(order(1), order(1));
  assert.ok([2, 3, 4, 5, 6].some(seed => order(seed) !== order(1)), 'another seed shuffles differently');
});

test('a player who leaves no longer holds up the question', () => {
  const game = testGame(quiz, { players: ['dani', 'sander'], settings, gameData });
  game.start();
  game.act('dani', 'answer', { choice: 0 });
  game.leave('sander');
  assert.equal(game.state?.phase, 'reveal');
});

test('without usable questions the quiz does not start', () => {
  const game = testGame(quiz, { players: ['dani'], settings, gameData: { questions: ['kapot'] } });
  assert.throws(() => game.start(), { reason: 'no_questions' });
});
