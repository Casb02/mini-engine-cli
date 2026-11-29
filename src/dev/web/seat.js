import { http, loadSession, saveSession } from '/sdk/mini-engine.js';

const root = document.querySelector('#seat');
const roles = { host: 'spelleider', player: 'speler', display: 'scherm' };

/**
 * Since 0.11, as on the room page: the game lets the screen rest (client.attention(false)) and the page dims it. A tap looks
 * along until the page goes out of view or the game wakes the screen, which lights up again with a short buzz when it is in
 * view. The seats of me dev hold no wake lock (a laptop with the overview open may sleep), so there is none to let go.
 */
function restWhenAsked(frame, role) {
  const stays = role !== 'player';
  let wanted = true;
  let looking = false;
  // The page in the frame that asked; a load of that same page changes nothing.
  let asker = null;
  const veil = document.createElement('button');
  veil.type = 'button';
  veil.className = 'rest';
  veil.hidden = true;
  veil.innerHTML =
    '<svg viewBox="0 0 752 752" aria-hidden="true"><g fill="currentColor"><rect x="24" y="330" width="704" height="92" rx="46"/><rect x="24" y="330" width="704" height="92" rx="46" transform="rotate(45 376 376)"/><rect x="24" y="330" width="704" height="92" rx="46" transform="rotate(90 376 376)"/><rect x="24" y="330" width="704" height="92" rx="46" transform="rotate(135 376 376)"/></g></svg><strong>Even rust.</strong><span></span><em></em>';
  // A player waits for a turn; the host and the shared screen wait for the game.
  veil.querySelector('span').textContent = stays ? 'Het spel licht dit scherm weer op als het verdergaat.' : 'Het spel wekt je als je weer aan de beurt bent.';
  veil.querySelector('em').textContent = stays ? 'Tik om te kijken' : 'Tik om mee te kijken';
  document.body.append(veil);
  const show = () => {
    const dim = !wanted && !looking;
    veil.hidden = !dim;
    frame.inert = dim;
    document.body.dataset.rest = wanted ? 'awake' : looking ? 'looking' : 'resting';
  };
  const tell = awake => {
    try {
      frame.contentWindow?.postMessage({ type: 'mini-engine:attention', awake, by: 'player' }, location.origin);
    } catch {}
  };
  addEventListener('message', event => {
    const data = event.data;
    if (event.source !== frame.contentWindow || event.origin !== location.origin) return;
    if (data?.type !== 'mini-engine:attention' || typeof data.awake !== 'boolean') return;
    asker = frame.contentDocument;
    if (data.awake === wanted) return;
    const dimmed = !wanted && !looking;
    wanted = data.awake;
    looking = false;
    show();
    if (wanted && dimmed && document.visibilityState === 'visible') {
      try {
        navigator.vibrate?.([40, 60, 40]);
      } catch {}
    }
  });
  veil.addEventListener('click', () => {
    if (wanted || looking) return;
    looking = true;
    show();
    tell(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' || !looking) return;
    looking = false;
    show();
    tell(false);
  });
  // A reloaded game starts awake; what the old page wanted goes with it. The page that asked may well load later than its
  // first snapshot (images, fonts): then nothing changes.
  frame.addEventListener('load', () => {
    if (wanted || frame.contentDocument === asker) return;
    wanted = true;
    looking = false;
    show();
  });
  show();
}

function show(title, text) {
  const heading = document.createElement('h1');
  heading.textContent = title;
  const body = document.createElement('p');
  body.textContent = text;
  root.className = 'message';
  root.replaceChildren(heading, body);
}

try {
  const match = location.pathname.match(/^\/room\/([A-Za-z0-9]{6})\/(host|player|display)\/?$/);
  if (!match) throw new Error('Deze stoellink klopt niet.');
  const code = match[1].toUpperCase();
  const role = match[2];
  if (location.hash.length > 1) {
    const credential = JSON.parse(decodeURIComponent(location.hash.slice(1)));
    saveSession({ ...credential, code, role });
    history.replaceState(null, '', location.pathname + location.search);
  }
  if (!loadSession(code, role)) {
    show('Geen sessie op deze stoel.', 'Open deze stoel vanuit het overzicht van me dev.');
  } else {
    const info = await http(`/api/v1/rooms/${code}/info`);
    document.title = `${code} · ${roles[role]}`;
    const frame = document.createElement('iframe');
    frame.allowFullscreen = true;
    frame.allow = 'fullscreen; autoplay; clipboard-write; screen-wake-lock';
    frame.title = `${info.game_id} · ${roles[role]}`;
    frame.src = `/api/v1/games/${encodeURIComponent(info.game_id)}/${role}?room=${code}`;
    root.className = 'frame';
    root.replaceChildren(frame);
    restWhenAsked(frame, role);
  }
} catch (error) {
  show('Deze kamer bestaat niet meer.', error.message);
}
