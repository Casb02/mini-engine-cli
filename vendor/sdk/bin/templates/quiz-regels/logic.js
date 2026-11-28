// The rules as one definition: each move turns the state into the next state. No screens, no network, no clock
// and no Math.random: the SDK hands in ctx.now and ctx.random, so tests/logic.test.mjs replays a quiz exactly,
// and runGame (in app.js) referees it on the host page.
/** @import { GameContext, GameDefinition } from '/sdk/mini-engine.js' */

/** Keep equal to min_players in manifest.json. */
export const MIN_PLAYERS = 1;
/** How long everyone sees the right answer before the next question. */
export const REVEAL_MS = 5000;

/** @typedef {{ count: number, seconds: number }} Settings Mirrors settings_schema in manifest.json. */
/** @typedef {{ text: string, answers: string[], image: string | null }} Line A usable question from data.json or the room's own set; the right answer comes first. */
/** @typedef {{ text: string, answers: string[], correct: number, image: string | null }} Question */
/** @typedef {{ phase: 'question' | 'reveal' | 'done', index: number, questions: Question[], picks: Record<string, number>, scores: Record<string, number>, deadline: number }} State The whole game; only the host page has it. */
/** @typedef {{ phase: State['phase'], index: number, total: number, question: string, image: string | null, answers: string[], deadline: number, answered: Record<string, boolean>, scores: Record<string, number>, correct: number | null, picks: Record<string, number> }} Quiz What everyone sees (view.public). */
/** @typedef {{ pick: number }} Own What one seat sees of its own answer (view.player). */
/** @typedef {GameContext<Settings, Line[]>} Context */

/** An image field: `/media/…` from a player's set or `assets/…` from data.json; anything else is dropped. @param {unknown} value @returns {string | null} */
export const imageOf = value => typeof value === 'string' && /^(?!.*\.\.)(?:\/media\/[\w.-]+|assets\/[\w./-]+)$/.test(value) ? value : null;

/** An item is { question: "question | right answer | wrong answer | …", image? }. @param {unknown} item @returns {Line | null} */
export function parseQuestion(item) {
  if (!item || typeof item !== 'object' || !('question' in item) || typeof item.question !== 'string') return null;
  const [text, ...rest] = item.question.split('|').map(part => part.trim());
  const answers = rest.filter(Boolean);
  if (!text || answers.length < 2 || answers.length > 6) return null;
  return { text, answers, image: 'image' in item ? imageOf(item.image) : null };
}

/** Picks `count` questions in a random order, each with its answers shuffled. @param {Line[]} lines @param {number} count @param {Pick<Context, 'shuffle'>} ctx @returns {Question[]} */
export function pickQuestions(lines, count, ctx) {
  return ctx.shuffle(lines).slice(0, count).map(({ text, answers, image }) => {
    const order = ctx.shuffle(answers.map((_, index) => index));
    return { text, answers: order.map(index => answers[index]), correct: order.indexOf(0), image };
  });
}

/** Players who answered every question right. @param {State} state */
export const perfect = state => Object.keys(state.scores).filter(id => state.questions.length >= 3 && state.scores[id] === state.questions.length);

/** @param {State} state @param {Context} ctx */
const everyoneAnswered = (state, ctx) => ctx.players.every(player => Object.hasOwn(state.picks, player.id) || !Object.hasOwn(state.scores, player.id));

/** @param {State} state @param {number} index @param {Context} ctx */
function ask(state, index, ctx) {
  state.phase = 'question';
  state.index = index;
  state.picks = {};
  state.deadline = ctx.timer('deadline', ctx.settings.seconds * 1000);
}

/** Shows the right answer, gives a point for each right pick and moves on after REVEAL_MS. @param {State} state @param {Context} ctx */
function reveal(state, ctx) {
  const { correct } = state.questions[state.index];
  for (const [id, pick] of Object.entries(state.picks)) if (pick === correct && Object.hasOwn(state.scores, id)) state.scores[id] += 1;
  state.phase = 'reveal';
  ctx.clearTimer('deadline');
  ctx.timer('next', REVEAL_MS);
}

/** The next question, or the end after the last one. @param {State} state @param {Context} ctx */
function next(state, ctx) {
  if (state.index + 1 < state.questions.length) return ask(state, state.index + 1, ctx);
  state.phase = 'done';
  for (const id of perfect(state)) ctx.award(id, 'perfect');
  ctx.finish();
}

/** @type {GameDefinition<State, Settings, Line[]>} */
export default {
  // data.json, or the player's own set the room was made with; the SDK loads it once on the host page.
  gameData: raw => {
    const items = raw && typeof raw === 'object' && 'questions' in raw && Array.isArray(raw.questions) ? raw.questions : [];
    return items.map(parseQuestion).filter(line => line !== null);
  },

  setup(ctx) {
    const questions = pickQuestions(ctx.gameData, ctx.settings.count, ctx);
    if (!questions.length) return ctx.reject('no_questions');
    /** @type {State} */
    const state = { phase: 'question', index: 0, questions, picks: {}, scores: Object.fromEntries(ctx.players.map(player => [player.id, 0])), deadline: 0 };
    ask(state, 0, ctx);
    return state;
  },

  actions: {
    // A player's answer, or the host's own when it plays along. ctx.reject refuses it and that seat hears the reason;
    // nothing of the move is kept. `return` tells the editor the rule stops there.
    answer(state, data, ctx) {
      if (state.phase !== 'question') return ctx.reject('too_late');
      if (!Object.hasOwn(state.scores, ctx.actor)) return ctx.reject('not_in_quiz');
      if (Object.hasOwn(state.picks, ctx.actor)) return ctx.reject('already_answered');
      const { choice } = data;
      if (typeof choice !== 'number' || !Number.isInteger(choice) || choice < 0 || choice >= state.questions[state.index].answers.length) return ctx.reject('no_such_answer');
      state.picks[ctx.actor] = choice;
      if (everyoneAnswered(state, ctx)) reveal(state, ctx);
    },
  },

  on: {
    timer(state, timer, ctx) {
      if (timer.id === 'deadline' && state.phase === 'question') reveal(state, ctx);
      if (timer.id === 'next' && state.phase === 'reveal') next(state, ctx);
    },
    // Whoever leaves no longer holds up the question.
    leave(state, ctx) {
      if (state.phase === 'question' && everyoneAnswered(state, ctx)) reveal(state, ctx);
    },
  },

  view: {
    // Everyone: the question without the right answer, until it is shown.
    public(state) {
      const { text, image, answers, correct } = state.questions[state.index];
      const shown = state.phase !== 'question';
      return {
        phase: state.phase, index: state.index, total: state.questions.length, question: text, image, answers, deadline: state.deadline,
        answered: Object.fromEntries(Object.keys(state.picks).map(id => [id, true])), scores: state.scores,
        correct: shown ? correct : null, picks: shown ? state.picks : {},
      };
    },
    // One seat: its own answer, so a reloaded phone still shows it.
    player: (state, playerId) => (Object.hasOwn(state.picks, playerId) ? { pick: state.picks[playerId] } : undefined),
  },
};
