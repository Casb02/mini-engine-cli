import quiz from '../quiz/index.mjs';

// The quiz template, with the rules written as one definition (defineGame) and the host loop left to the SDK.
// Manifest, questions, pages, styles and icon are the quiz's own.
const rejected = {
  nl: {
    too_late: 'Te laat: het antwoord is al bekend.',
    already_answered: 'Je hebt al geantwoord.',
    not_in_quiz: 'Je speelt deze quiz niet mee.',
    not_a_player: 'Je speelt deze quiz niet mee.',
    no_such_answer: 'Dat antwoord bestaat niet.',
    no_questions: 'Er staan geen bruikbare vragen in deze set.',
    not_running: 'Het spel loopt niet.',
    no_seat: 'Je hebt geen plek in dit spel.',
    failed: 'Je zet kwam niet aan. Probeer het nog eens.',
    error: 'Er ging iets mis op de pagina van de host.',
  },
  en: {
    too_late: 'Too late: the answer is out.',
    already_answered: 'You have answered already.',
    not_in_quiz: 'You are not playing this quiz.',
    not_a_player: 'You are not playing this quiz.',
    no_such_answer: 'That answer does not exist.',
    no_questions: 'This set has no usable questions.',
    not_running: 'The game is not running.',
    no_seat: 'You have no seat in this game.',
    failed: 'Your move did not arrive. Try again.',
    error: 'Something went wrong on the host page.',
  },
};

export default {
  ...quiz,
  name: 'quiz-regels',
  dir: new URL('./', import.meta.url),
  title: { nl: 'Quiz (regels)', en: 'Quiz (rules)' },
  summary: {
    nl: 'De quiz, met de spelregels als één definitie (defineGame); de SDK doet de scheidsrechter.',
    en: 'The quiz, with the rules as one definition (defineGame); the SDK does the refereeing.',
  },
  /** The scaffold also writes the SDK to types/: mini-engine.js, and mini-engine-test.js with testGame for the tests. */
  sdkCopy: true,
  /** runGame and defineGame come with SDK 0.8, which Mini Engine 0.10 serves. */
  engine: '0.10',
  texts: {
    nl: { ...quiz.texts.nl, rejected: rejected.nl, rejectedOther: 'Dat kan nu niet ({reason}).' },
    en: { ...quiz.texts.en, rejected: rejected.en, rejectedOther: 'That is not possible now ({reason}).' },
  },
  readme: {
    nl: o => ({
      ...quiz.readme.nl(o),
      app: 'Wat elke pagina toont; `runGame` uit de SDK is de scheidsrechter op de hostpagina',
      files: [
        ['`data.json`', 'De vragen van het spel; alleen de host leest ze'],
        ['`types/mini-engine-test.js`', 'Een kopie van de SDK met `testGame`, voor de tests; de pagina’s gebruiken de SDK van de server'],
      ],
      customize: [
        '- De spelregels staan als één definitie in `assets/logic.js`: `setup` maakt de eerste stand, `actions.answer` verwerkt een antwoord, `on.timer` doet de klok en `view` bepaalt wat iedereen ziet (`public`) en wat één speler ziet (`player`). Een regel past de stand aan of weigert met `ctx.reject(\'reden\')`; de speler ziet dan de tekst uit `rejected` in `assets/texts.js`.',
        '- Gebruik in de regels `ctx.random()`, `ctx.shuffle()` en `ctx.now`, nooit `Math.random()` of `Date.now()`: dan geeft herladen van de host dezelfde quiz, en spelen de tests hem precies na.',
        '- De SDK (`runGame` in `assets/app.js`) doet de rest: acties één voor één verwerken, de stand verdelen over `public_state`, `host_state` en `player_states`, de klok, een conflict opnieuw proberen en verder spelen na herladen.',
        '- Eigen vragen: in `data.json` als `{ "question": "vraag | goed antwoord | fout | fout" }`, met `"image": "assets/vragen/1.png"` voor een plaatje. Spelers maken een eigen vragenlijst op `/home/sets`; lokaal proberen met `me dev --set sets/mijn-vragen.json`.',
        '- Met *Iedereen doet mee* heeft het tabblad van de maker de antwoorden in het geheugen. Kies *TV* voor een eerlijke quiz.',
        '- `types/` bevat een kopie van de SDK uit de tijd dat je het spel maakte: `mini-engine.js` en `mini-engine.d.ts` (wat de pagina’s van de server krijgen) en `mini-engine-test.js` en `mini-engine-test.d.ts` (dat plus `testGame`, alleen voor de tests). Werk je de CLI bij, haal ze dan alle vier opnieuw op terwijl `me dev` draait: `for f in mini-engine.js mini-engine.d.ts mini-engine-test.js mini-engine-test.d.ts; do curl -so types/$f http://127.0.0.1:3170/sdk/$f; done`. Gebruik het adres achter `Overzicht:` dat `me dev` toont: de stoelen serveren net als de server alleen `mini-engine.js` en `mini-engine.d.ts`.',
      ].join('\n'),
    }),
    en: o => ({
      ...quiz.readme.en(o),
      app: 'What each page shows; `runGame` from the SDK is the referee on the host page',
      files: [
        ['`data.json`', 'The game’s questions; only the host reads them'],
        ['`types/mini-engine-test.js`', 'A copy of the SDK with `testGame`, for the tests; the pages use the server’s SDK'],
      ],
      customize: [
        '- The rules are one definition in `assets/logic.js`: `setup` makes the first state, `actions.answer` handles an answer, `on.timer` runs the clock and `view` decides what everyone sees (`public`) and what one player sees (`player`). A rule changes the state or refuses with `ctx.reject(\'reason\')`; the player then sees the text from `rejected` in `assets/texts.js`.',
        '- In the rules, use `ctx.random()`, `ctx.shuffle()` and `ctx.now`, never `Math.random()` or `Date.now()`: a reloaded host then gets the same quiz, and the tests replay it exactly.',
        '- The SDK (`runGame` in `assets/app.js`) does the rest: handle actions one at a time, split the state over `public_state`, `host_state` and `player_states`, the clock, retry after a conflict and carry on after a reload.',
        '- Your own questions: in `data.json` as `{ "question": "question | right answer | wrong | wrong" }`, with `"image": "assets/questions/1.png"` for a picture. Players make their own list at `/home/sets`; try one locally with `me dev --set sets/my-questions.json`.',
        '- With *Iedereen doet mee* the creator’s tab holds the answers in memory. Pick *TV* for a fair quiz.',
        '- `types/` holds a copy of the SDK from when you made the game: `mini-engine.js` and `mini-engine.d.ts` (what the pages get from the server) and `mini-engine-test.js` and `mini-engine-test.d.ts` (that plus `testGame`, for the tests only). After updating the CLI, fetch all four again while `me dev` runs: `for f in mini-engine.js mini-engine.d.ts mini-engine-test.js mini-engine-test.d.ts; do curl -so types/$f http://127.0.0.1:3170/sdk/$f; done`. Use the address after `Overzicht:` that `me dev` shows: like the server, the seats serve only `mini-engine.js` and `mini-engine.d.ts`.',
      ].join('\n'),
    }),
  },
};
