// Multiple-choice questions against the clock, with a final board. The rules are one definition in logic.js;
// runGame from the SDK referees them on the host page: it queues the moves, applies the rules, keeps the timers
// and publishes what each screen may see. This file only draws the pages and sends moves.
import { runGame } from '/sdk/mini-engine.js';
import { $, drawScores, mount, openRoom, role, run, showError } from './room.js';
import rules, { MIN_PLAYERS } from './logic.js';
import { fill, t } from './texts.js';
/** @import { MiniEngine, Snapshot } from '/sdk/mini-engine.js' */
/** @import { Own, Quiz, Settings } from './logic.js' */

/** @typedef {Partial<Quiz>} PublicState view.public in logic.js; each new game starts as {}. */
/** @typedef {Snapshot<PublicState, Settings, Own | null>} Room private_state is view.player: this seat's own answer. */

/** @type {MiniEngine<PublicState, Settings, Own | null> | null} */
const client = openRoom();
if (client) {
  // On the host page this is the referee; on the other pages act() sends an action.
  const game = runGame(client, rules, { onError: showError });
  game.onReject(({ reason }) => showError(new Error(t.rejected[reason] ?? fill(t.rejectedOther, { reason }))));
  // runGame tries a write again after these by itself; room.js already showed the client's error event,
  // so clear the notice, but only while it is still the one of that error.
  if (role === 'host') {
    client.on('error', error => {
      const code = /** @type {{ code?: string }} */ (error).code ?? '';
      if (!['version_conflict', 'invalid_request'].includes(code)) return;
      if ($('error').textContent === (t.errors[code] ?? error.message)) $('error').textContent = '';
    });
  }

  /** @param {Room} room */
  const quizOf = room => (room.public_state.phase ? /** @type {Quiz} */ (room.public_state) : null);
  /** The same move from every seat, the host's own included. @param {number} choice */
  const send = choice => run(() => game.act('answer', { choice }));

  /** @param {Quiz} quiz */
  const progress = quiz => {
    const seconds = Math.max(0, Math.ceil((quiz.deadline - Date.now()) / 1000));
    const where = fill(t.progress, { n: quiz.index + 1, total: quiz.total });
    return quiz.phase === 'question' ? `${where} · ${fill(t.secondsLeft, { s: seconds })}` : where;
  };

  /** An image field is `/media/…` (same origin) or a package path `assets/…`, resolved from this module in assets/. @param {string} image */
  const imageSrc = image => (image.startsWith('assets/') ? new URL(image.slice('assets/'.length), import.meta.url).href : image);
  const picture = /** @type {HTMLImageElement} */ ($('picture'));

  let shown = -1;
  mount(client, (room, page) => {
    const quiz = quizOf(room);
    $('rules').textContent = fill(t.rules, { count: room.settings.count, seconds: room.settings.seconds });
    $('rules').hidden = room.status !== 'lobby';
    $('answers').hidden = !quiz || quiz.phase === 'done';
    $('scores').hidden = !quiz || quiz.phase === 'question';
    const image = quiz && quiz.phase !== 'done' && quiz.image ? imageSrc(quiz.image) : '';
    picture.hidden = !image;
    if (image && picture.getAttribute('src') !== image) picture.src = image;
    if (!quiz) {
      $('question').textContent = t.headline;
      $('progress').textContent = '';
      return;
    }
    const me = room.you.player_id ?? '';
    const pick = quiz.phase === 'reveal' ? quiz.picks[me] : game.privateState()?.pick;
    const right = quiz.correct === null ? '' : quiz.answers[quiz.correct];
    $('question').textContent = quiz.phase === 'done' ? t.final : quiz.question;
    $('progress').textContent = quiz.phase === 'done' ? '' : progress(quiz);

    const list = $('answers');
    if (shown !== quiz.index || list.children.length !== quiz.answers.length) {
      shown = quiz.index;
      list.replaceChildren(...quiz.answers.map((text, index) => {
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.className = 'me-choice';
        choice.textContent = text;
        choice.onclick = () => send(index);
        return choice;
      }));
    }
    const open = !page.screen && quiz.phase === 'question' && pick === undefined && !quiz.answered[me];
    list.querySelectorAll('button').forEach((choice, index) => {
      choice.disabled = !open || page.busy || !client.connected || !room.host_connected;
      choice.setAttribute('aria-pressed', String(pick === index));
      choice.classList.toggle('is-correct', quiz.phase === 'reveal' && quiz.correct === index);
      choice.classList.toggle('is-wrong', quiz.phase === 'reveal' && pick === index && quiz.correct !== index);
    });

    const answered = Object.keys(quiz.answered).length;
    const best = Math.max(0, ...room.players.map(player => quiz.scores[player.id] ?? 0));
    const names = room.players.filter(player => (quiz.scores[player.id] ?? 0) === best).map(player => player.name).join(', ');
    $('status').textContent =
      quiz.phase === 'question' ? (page.screen ? fill(t.answeredCount, { n: answered, total: room.players.length }) : quiz.answered[me] ? t.waitOthers : t.pickAnswer)
      : quiz.phase === 'reveal' ? (page.screen ? fill(t.answerWas, { answer: right }) : pick === quiz.correct ? t.right : fill(pick === undefined ? t.noAnswer : t.wrong, { answer: right }))
      : page.screen || !me ? fill(t.best, { names }) : fill(t.yourScore, { n: quiz.scores[me] ?? 0, total: quiz.total });
    drawScores($('scores'), room.players, quiz.scores, { you: room.you.player_id, sorted: quiz.phase === 'done' });
  }, { minPlayers: MIN_PLAYERS });

  setInterval(() => {
    const quiz = client.room && quizOf(client.room);
    if (quiz?.phase === 'question') $('progress').textContent = progress(quiz);
  }, 500);
  client.connect();
}
