<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-donker.png">
  <img alt="Miniengine✱ CLI" src=".github/assets/banner-licht.png" width="100%">
</picture>

# Mini Engine CLI

Met de Mini Engine CLI maak, test en publiceer je je eigen partygames voor Mini Engine: een spel maken met `me init`, het op je eigen computer spelen met `me dev` (ook met telefoons op je wifi), controleren met `me doctor`, nieuwe versies uploaden, wisselen tussen versies en de game aan- of uitzetten.

Documentatie: [docs.miniengine.nl](https://docs.miniengine.nl/publiceren/cli.html). De routes die de CLI gebruikt, staan bij [API: ontwikkelaars](https://docs.miniengine.nl/api/ontwikkelaars.html).

De commando's heten `me` en `miniengine` (hetzelfde programma). Werkt met Mini Engine 0.3 of nieuwer; achievements en eigen sets in `manifest.json` hebben Mini Engine 0.5 nodig, afbeeldingen in eigen sets Mini Engine 0.8, de ruimte voor afbeeldingen per account beheren Mini Engine 0.8.1, privégames en uitnodigingen Mini Engine 0.9, timers en het sjabloon `quiz-regels` Mini Engine 0.10, rustende schermen en verzegelde enveloppen Mini Engine 0.11, en wat er in de doos zit (`contents`) Mini Engine 0.13.2.

## Installeren

Je hebt Node.js 22 of nieuwer nodig. De CLI heeft geen andere afhankelijkheden.

```sh
npm install -g https://github.com/Casb02/mini-engine-cli/archive/refs/heads/main.tar.gz
```

Dat is de nieuwste versie van `main` als archief. Het werkt zonder git, ook op Windows. Heb je git, dan doet `npm install -g github:Casb02/mini-engine-cli` hetzelfde. Blokkeert PowerShell op Windows scripts (het uitvoerbeleid), typ dan `npm.cmd` en `me.cmd`.

Werk je met een AI-agent zoals Codex of Claude Code? Op [docs.miniengine.nl/start-met-ai.html](https://docs.miniengine.nl/start-met-ai.html) staat één opdracht om te plakken: de agent installeert de CLI, vraagt naar je idee en je stijl en zet het eerste spel klaar.

Of vanuit een checkout van deze repository:

```sh
npm install -g .
```

Controleer met `me --version`.

## Snel aan de slag

```sh
mkdir quizavond && cd quizavond
me init
```

`me init` stelt een paar vragen, elk met een standaard, dus Enter, Enter, Enter werkt ook:

- de titel, en het id op de server dat daaruit volgt (aan te passen);
- het startsjabloon: `stemmen`, `quiz`, `buzzer`, `beurten`, `leeg` of `quiz-regels`;
- het aantal spelers;
- wie de kamer maakt: *Iedereen doet mee*, *TV* of allebei;
- het uiterlijk: MiniEngineUI met een thema, of eenvoudig;
- de taal van het spel: Nederlands of Engels;
- of de AI-skills voor Claude Code erbij moeten, als ze nog ontbreken.

Daarna zie je wat er klaarstaat en vraagt `me init` of je het meteen wilt proberen. Dan start `me dev` en opent je browser met de spelleider en twee spelers naast elkaar. Je hebt daarvoor geen dev key nodig.

Om te publiceren heb je wel een dev key nodig. Die krijg je van wie de Mini Engine-server beheert waar je naar publiceert. `me setup` loopt de server, je dev key en de skills met je langs; `me doctor` laat zien of alles klaarstaat. Daarna:

```sh
me game upload                                # eerste versie, meteen actief en zichtbaar
me game upload --private                      # of eerst alleen voor jou en wie je uitnodigt
```

Pas daarna de game aan, verhoog `version` in `manifest.json` en upload opnieuw:

```sh
me game upload --activate
```

### Startsjablonen

| Sjabloon | Wat | Laat zien |
| --- | --- | --- |
| `stemmen` | Iedereen stemt ja of nee op één vraag; elk scherm toont de stand. | De wachtrij van de host, een host die meespeelt, een gedeeld scherm |
| `quiz` | Meerkeuzevragen op tijd, punten en een eindstand. | Geheime antwoorden in `host_state`, `data.json`, eigen sets (een vragenlijst, met een plaatje per vraag als je wilt), een achievement |
| `buzzer` | Wie drukt het snelst na het signaal? | `client.realtime` met de `ts` van de server; de host beslist eerlijk |
| `beurten` | Om de beurt dobbelen; een 1 kost je de punten van die beurt. | Beurten, spelers die weggaan, overslaan na 30 seconden offline |
| `leeg` | Een kaal begin: lobby, start, één voorbeeldzet en een einde. | Het kleinste rondje van actie naar host naar state |
| `quiz-regels` | De quiz, met de spelregels als één definitie (vanaf Mini Engine 0.10). | `defineGame` uit de SDK: pure spelregels, `runGame` als scheidsrechter en `testGame` in de tests (met een kopie van de SDK in `types/`: `mini-engine.js`, en `mini-engine-test.js` met `testGame`). `me game upload` en `me doctor` waarschuwen als de server ouder is |

Elk sjabloon is een werkend spel met `host_modes: ["playing", "tv"]`, spelregels in `assets/logic.js` met tests in `tests/logic.test.mjs`, alle woorden in `assets/texts.js`, een icoon, een README, `jsconfig.json` en `.meignore`.

Zonder vragen, bijvoorbeeld in een script:

```sh
me init quizavond --yes --template quiz --title "Quiz bij Dani" --players 2-8
```

## Commando's

Elk commando heeft `--help`, bijvoorbeeld `me game upload --help`.

### Inloggen

| Commando | Doet |
| --- | --- |
| `me auth [--server URL] [--token KEY]` | Vraagt je dev key (onzichtbare invoer), controleert hem bij de server en slaat hem op. Zonder terminal leest hij één regel van stdin. |
| `me auth status` | Laat zien met welke account, server en sleutel je werkt. |
| `me auth logout` | Haalt de dev key uit je configuratie. De sleutel zelf blijft geldig tot de beheerder hem intrekt. |

### Games

| Commando | Doet |
| --- | --- |
| `me game list` | Je games met actieve versie, status (aan, uit of geblokkeerd), of ze privé zijn en aantal versies. |
| `me game new <slug> [--dir MAP] [--template NAAM]` | Maakt een werkend spel vanuit een SDK-sjabloon in `./<slug>`, zonder vragen. Standaard de stemgame, in het Engels en eenvoudig opgemaakt; `--title`, `--players`, `--modes`, `--look`, `--theme` en `--lang` werken als bij `me init`. |
| `me game upload [map] [--activate] [--private] [--dry-run]` | Pakt de map in en uploadt hem als nieuwe versie. Met `--private` is de game privé voordat de versie live kan gaan (zie [Privégames](#privégames)). |
| `me game versions <id>` | Alle versies met grootte, hash en of een lopende room ze gebruikt. |
| `me game activate <id> <versie>` | Maakt een versie actief. Zo zet je ook een oudere versie terug. |
| `me game enable <id>` / `me game disable <id>` | Toont of verbergt de game. Lopende rooms spelen door. |
| `me game private <id>` / `me game public <id>` | Maakt de game privé (alleen jij en wie je uitnodigt, kunnen hem starten) of weer openbaar. |
| `me game invite <id> <gebruikersnaam>...` | Nodigt accounts uit die je privégame mogen starten, ook zonder dev key. |
| `me game uninvite <id> <gebruikersnaam>` | Trekt een uitnodiging in. Lopende rooms spelen door. |
| `me game invites <id>` | Wie je voor een game hebt uitgenodigd. |
| `me game delete-version <id> <versie>` | Verwijdert één oude versie. |
| `me game prune <id> [--keep N] [--yes] [--dry-run]` | Verwijdert alle versies behalve de actieve en de nieuwste N (standaard 3). Versies die een lopende room gebruikt, blijven staan. |
| `me game delete <id> [--yes]` | Verwijdert de hele game met alle versies. |

`me game prune` en `me game delete` vragen om bevestiging. Zonder terminal (in een script) is `--yes` verplicht.

### Lokaal testen

| Commando | Wat |
| --- | --- |
| `me dev [map]` | Start een lokale, nagebootste engine voor je game en opent een overzicht met de spelleider, het scherm en de spelers naast elkaar. |
| `me dev --players 4 --set bord.json` | Met vier spelers, en met `bord.json` als eigen set in plaats van `data.json`. Afbeeldingen voor die set staan in `media/` naast `bord.json`. |
| `me dev --lan` | Ook telefoons op hetzelfde wifi doen mee, via het adres dat `me dev` toont. |

### AI-skills

De CLI bevat de skills uit de Mini Engine SDK voor Claude Code: `build-mini-engine-game`, `design-mini-engine-game-ui` en `mini-engine-ui` (MiniEngineUI, de rustige stijl van de demospellen als kant-en-klare kit).

| Commando | Doet |
| --- | --- |
| `me skill list` | Toont de meegeleverde skills. |
| `me skill install [naam…] [--project \| --path MAP] [--force]` | Installeert in `~/.claude/skills`, met `--project` in `./.claude/skills`, of in een eigen map. Een bestaande skill met andere inhoud wordt alleen met `--force` overschreven. |

### Begin hier

| Commando | Doet |
| --- | --- |
| `me init [map]` | Nieuw spel met een paar vragen, en daarna meteen `me dev`. |
| `me init [map] --yes --template quiz …` | Hetzelfde zonder vragen; `--json` voor scripts, `--dev` start `me dev` zonder te vragen. |
| `me setup` | Server, dev key, skills en een eerste game, met vragen. |
| `me setup --server URL --token KEY --no-skills --game SLUG` | Hetzelfde zonder vragen. `--yes` kiest overal de standaard. |
| `me doctor [map]` | Controleert Node.js, de CLI, de server, je dev key, de skills en het spel in deze map, met per probleem één oplossing. |

`me init` maakt het spel in de map waarin je staat als die leeg is (verborgen bestanden zoals `.git` tellen niet mee), anders in een nieuwe map met het id als naam. Zonder terminal, of met `--yes` of `--json`, vraagt het niets en gebruikt het je opties en verder de standaard: stemmen, MiniEngineUI, Nederlands, *Iedereen doet mee* en TV, en de ontbrekende AI-skills erbij. Met `--interactive` stelt het de vragen ook zonder terminal, met de antwoorden op stdin.

`me doctor` toont een lijst met ✓ en ✗, en onder elke ✗ wat je kunt doen:

```
✓ Node.js 22.12.0
✓ CLI 0.11.1 is de nieuwste versie
✓ Server https://miniengine.nl (standaard) is bereikbaar, Mini Engine 0.6.1
✗ Geen dev key voor https://miniengine.nl; uploaden kan nog niet. Spelen met me dev lukt wel.
    Vraag een dev key aan wie de server beheert en log in met: me auth
✓ AI-skills staan in ~/.claude/skills
✓ Spel quizavond 0.1.0 in .: 20 bestanden, 196,4 KiB, klaar om te uploaden

1 ding om op te lossen.
```

In een map met `manifest.json` doet doctor dezelfde controles als `me game upload --dry-run`, en kijkt hij of de pagina's alleen bestanden uit het spel laden en of de afbeeldingen in `data.json` in het spel staan. Ben je ingelogd, dan meldt hij ook of deze versie al op de server staat. Zonder internet slaat hij de controle op een nieuwere CLI over. De exitcode is 1 als er iets op te lossen is.

### Beheer

Voor wie de server beheert, met het admintoken (`MINI_ENGINE_ADMIN_TOKEN` van de server, opslaan met `me admin login`). `me admin --help` toont alle beheercommando's. `me admin games` toont alle geüploade games met eigenaar, status en in de kolom PRIVÉ of ze privé zijn; ook een privégame kun je blokkeren. Deze gaan over de ruimte voor afbeeldingen:

| Commando | Doet |
| --- | --- |
| `me admin accounts [zoekterm]` | Accounts met beheerder, games en gamelimiet, en in de kolom AFBEELDINGEN hoeveel MB het account gebruikt van de ruimte die het heeft, zoals `12,3 van 250 MB`. |
| `me admin account media <gebruikersnaam> <MB\|standaard>` | Geeft een account 0 tot 1048576 MB voor afbeeldingen. `standaard` zet het terug naar wat de rol geeft. Meer dan 0 kent ook een open aanvraag van dat account toe. |
| `me admin media requests` | De open aanvragen voor ruimte, oudste eerst, met id, bericht en wat het account nu gebruikt. |
| `me admin media grant <id> <MB>` | Kent een aanvraag toe: het account krijgt die ruimte (1 tot 1048576 MB). |
| `me admin media reject <id>` | Wijst een aanvraag af; de ruimte blijft zoals ze was. |

Minder ruimte geven dan een account al gebruikt mag: de afbeeldingen die er staan blijven staan en werken in sets, alleen nieuwe uploads weigert de server dan (409 `quota_media`). Met `--json` krijg je het antwoord van de server.

## Lokaal testen met me dev

Je hebt geen engine nodig om je game te testen:

```sh
cd mijn-spel
me dev
```

`me dev` controleert eerst `manifest.json` zoals `me game upload` dat doet en start dan een kleine server die de engine nabootst voor games met `runtime: "host"`: kamers, spelers en klaar zijn, state met versies, acties naar de spelleider, realtime, achievements, timers en game-data (of een eigen set met `--set`). In de browser zie je de spelleider, het tv-scherm en de spelers naast elkaar. Elke stoel draait op een eigen poort, dus elke speler heeft een eigen sessie, net als op een eigen telefoon. Met **Speler toevoegen** schuift er iemand aan, met **Nieuwe kamer** begin je opnieuw. Is `default_host_mode` `"playing"`, dan speelt de spelleider mee zoals op de echte engine: hij heeft een eigen stoel die altijd klaar staat, en elke snapshot heeft `host_player_id`. Net als de engine sinds 0.10 stuurt `me dev` een client die daarom vraagt (de SDK doet dat sinds 0.8) alleen wat voor hem veranderde: een klein `presence`-frame als iemand verbindt, wegvalt of zich klaarzet, een `version`-frame als zijn rol alleen een nieuwe versie ziet, en niets als zijn projectie gelijk bleef. Zie [het websocketprotocol](https://docs.miniengine.nl/api/websocket.html#alleen-wat-jou-raakt).

Pas je iets aan in de map, dan laden de stoelen opnieuw en blijft de kamer bestaan. Een fout in het manifest zie je in het overzicht en in de terminal. Gekregen achievements verschijnen in de terminal, en ook elke timer die afloopt. De kamer krijgt de `default_host_mode` uit het manifest; wil je lokaal TV of een aparte spelleider proberen, zet die dan even als standaard. Alles staat alleen in het geheugen; stoppen doe je met Ctrl+C.

Timers (`client.timers`, sinds Mini Engine 0.10) lopen in `me dev` op de klok van je computer, met dezelfde regels als de engine: alleen de spelleider zet ze (1 seconde tot 7 dagen), de deadline staat in `room.timers` van elke snapshot, en bij afloop krijgt de spelleider een `timer`-bericht, opnieuw bij elke nieuwe verbinding tot de SDK het bevestigt, ook als zijn tabblad even weg was. De ack op een `ping` heeft `ts`, dus `client.clock` werkt ook lokaal. Omdat alles in het geheugen staat, verdwijnen timers als je `me dev` stopt; het overleven van een herstart test je op een echte server. `me dev` volgt de regels van de timers zelf, maar niet die van de server eromheen: kamers verlopen er niet (dus ook niet na 72 uur zonder activiteit), een volle server laat er geen stille kamer gaan, en de HTTP-routes voor timers hebben er geen limiet per minuut.

Het overzicht en elke stoel bedienen dezelfde adressen als de server, zoals `/api/v1/rooms` en `/room/CODE/ROL`. Zo kan een script met Playwright een hele kamer bespelen; de skill `build-mini-engine-game` levert daarvoor `scripts/play.mjs`.

### Geheimen die uitlekken

De meest gemaakte fout in een eigen spel is een waarde uit `host_state` of `data.json` die in `public_state` of bij een andere speler belandt, zodat iedereen het antwoord al ziet. `me dev` kijkt daarom na elke `set_state` of een geheim te zien is voor wie het niet hoort te zien. Is dat zo, dan meldt de terminal het:

```
Lek: host_state.answer → public_state.round.hint
  Dani, Sander en het scherm zien "Venus" terwijl het nog geheim is. Hoort het zo, zet dan de regel hierboven in .meleaks.
```

In het overzicht krijgen de stoelen die het zien een rode rand, met het pad en de waarde die die stoel ziet. In een tv-kamer is de pagina van de spelleider het gedeelde scherm, dus die wordt ook rood. Een spelleider die meedoet of alleen leidt, mag alles zien. Elk lek komt één keer in de terminal. Na een herlading (ook van alleen `.meleaks`), in een nieuwe ronde en bij **Nieuwe kamer** begint dat opnieuw, en een lek met een andere waarde meldt `me dev` ook opnieuw: zo zie je of je oplossing werkt.

Een melding moet bijna altijd kloppen. Daarom kijkt `me dev` alleen naar velden met een geheime naam, en mist hij liever een lek dan dat hij vals alarm geeft.

Wat geheim is:

- Een tekst in een veld met een geheime naam in `host_state`, `player_states` of `data.json` (of de set van `--set`). In een lijst tellen de naam van de lijst en de namen eronder.
- Een geheime naam heeft een van deze woorden: `answer`, `antwoord`, `solution`, `oplossing`, `secret`, `geheim`, `geheime`, `word`, `woord`, `correct`, `juist` of `juiste`; in `host_state` en `player_states` ook `rol` of `role`. Is een rol in je spel openbaar (wie er tekent), dan geeft dat één melding die je in `.meleaks` toestaat. `me dev` knipt een naam in woorden bij hoofdletters (camelCase), `_`, `-` en cijfers: `correctAnswer`, `juiste_antwoord`, `geheimeRol` en `answer2` tellen, `geheimwoord` niet.
- Met `option`, `keuze`, `choice`, `hint` of `tip` erin telt een naam niet, behalve als `correct`, `juist` of `juiste` erin staat (`correctOption`, `juisteKeuze`). `right` en `goed(e)` tellen alleen naast zo'n woord of naast `answer` of `antwoord` (`rightChoice`). `answers` en `antwoorden` zijn meestal de keuzes en tellen niet.
- Een heel getal met een geheime naam naast één lijst met teksten maakt die keuze geheim, zoals `correct: 2` naast `answers` in de quiz. Telt de naam iets (`count`, `aantal`, `total`, `totaal`, `score`, `punten`, `points`, `num` of `number`, zoals `correctCount`), dan is het geen keuze.
- Met `geheim <pad>` in `.meleaks` maak je meer velden geheim, zoals `geheim player_states.*.hand`, of de plek in Spyfall: `geheim host_state.locatie` en `geheim player_states.*.locatie`.
- Nooit geheim: teksten met minder dan 4 letters of cijfers, teksten van alleen cijfers, getallen, booleans, spelersnamen en -id's, de kamercode, de instellingen en de titels van het spel en de set.

Wanneer het een lek is:

- Een geheim telt ook in een langere tekst, als hele woorden en zonder op hoofdletters te letten: `Venus` in `Het is venus!`. Een geheim van meer dan 12 woorden telt alleen als de hele tekst gelijk is.
- `public_state` zien alle spelers die het geheim niet zelf hebben, het scherm, en in een tv-kamer de tv.
- In de `player_states` van een andere speler is het geheim van een speler alleen een lek als de tekst over de eigenaar gaat: onder zijn id of naam, naast een veld `id` (of `player`, `player_id`, `speler`, `speler_id`) met zijn id, of in een zin met zijn naam. Heeft die andere speler hetzelfde geheim, zoals twee weerwolven, dan is het gedeeld.
- Een geheim van de spelleider of uit `data.json` mag de spelleider aan één of meer spelers geven. Krijgt elke speler het (twee of meer), dan is het niet meer geheim en meldt `me dev` het.
- Een heel item in een lijst van twee of meer, naast een item dat geen geheim van dezelfde eigenaar is, verraadt niets: de keuzes bij een vraag, de rollen in dit spel, de anonieme antwoorden in Fibbage. Een zin in een lijst is geen keuze.
- Alleen op het moment dat een tekst geheim wordt, vergeleken met de `set_state` ervoor. Een geheim in `host_state` of `player_states` is dan nieuw op die plek, voor die eigenaar. Een geheim veld van een record in een lijst (een vraag met antwoord, in `data.json` of in `host_state`) wordt geheim zodra het record voor het eerst te zien is, herkend aan een tekst van dat record die nergens anders staat; het antwoord van een vraag die niet te zien is, is toeval. Een woord uit een voorraad in `data.json`, zoals `secretWords`, wordt geheim zodra het in `host_state` of `player_states` komt.
- Stond de tekst in de `set_state` ervoor al op dezelfde plek in `public_state`, dan was hij al openbaar.
- Lukt de controle van een `set_state` niet binnen 50 ms, dan slaat `me dev` hem over en zegt dat één keer per kamer. Bij de volgende `set_state` controleert hij de overgeslagen eerst, zodat een lek vlak daarna niet wegvalt.
- Staat er na drie `set_state`s wel tekst in `host_state` of `player_states`, maar geen enkel veld met een geheime naam, dan zegt de terminal één keer per kamer hoe je ze markeert.

Wat `me dev` daardoor niet ziet:

- velden zonder geheime naam, zoals `hand`, `kaarten`, `locatie`, `code` of wat spelers schreven; maak ze geheim met `geheim` in `.meleaks`;
- geheime getallen, want die zijn niet te onderscheiden van een score;
- een geheim dat pas in een latere `set_state` te zien is, zoals een hint halverwege een ronde, want dat lijkt op een onthulling;
- een geheim van de spelleider dat bij een deel van de spelers belandt.

Eén vals alarm blijft mogelijk: komt een antwoord pas bij de onthulling in `host_state`, zonder de vraag ernaast, dan lijkt dat op een lek. Zet de vraag in hetzelfde object, of sta het toe in `.meleaks`.

Met een bestand `.meleaks` in de map van je spel stuur je de controle bij. Net als `.meignore` wordt het niet geüpload.

```
# Het thema is geheim, maar de titel mag het noemen.
host_state.geheim_thema → public_state.titel
# Spyfall: de plek is geheim, de spion krijgt hem niet.
geheim host_state.locatie
geheim player_states.*.locatie
geheim player_states.*.hand
geheim data.json:vragen[].uitleg   # een opmerking mag ook achter een regel
```

- Een regel met `→` (of `->`) staat een lek toe; kopieer hem uit de melding. `*` is een speler of één sleutel, `[]` elke plek in een lijst, en een pad geldt ook voor alles eronder. Een `*` als hele kant is elk pad.
- `geheim <pad>` maakt een veld van `host_state`, `player_states` of `data.json` geheim.
- `#` begint een opmerking, behalve tussen aanhalingstekens in een sleutel zoals `["a#b"]`.
- Na een wijziging leest `me dev` het bestand opnieuw, zonder de stoelen te herladen. Een fout erin zie je net als een fout in het manifest.

### Slechte wifi nabootsen

Een avond met haperende wifi test je met één schakelaar: **Chaos** rechtsboven in het overzicht. Elke stoel krijgt dan een paar kleine knoppen onder zijn naam:

| Knop | Bij | Wat er gebeurt |
| --- | --- | --- |
| **Op slot** | elke stoel | De verbinding valt meteen weg, zonder `closed`-bericht. Twintig seconden lang wacht een nieuwe verbinding van die stoel; daarna gaat ze door en is de stoel vanzelf terug. Het overzicht telt af (*Offline, nog 14 s.*) en de pagina is zolang niet te bedienen. Nog eens drukken haalt hem meteen van slot. |
| **Stil** | elke stoel | De verbinding blijft open, maar twintig seconden lang gaat er niets heen of terug, ook geen ping. De spelleider ziet de stoel dus nog als verbonden. Daarna komt wat bleef hangen alsnog aan, in volgorde. |
| **Vertraging** | elke stoel | Elk bericht van en naar die stoel komt 800 ms later aan, per richting, in dezelfde volgorde. Aan en uit. |
| **Dubbele actie** | spelers | De volgende actie komt twee keer aan, als een tweede tik: de kopie heeft een eigen `request_id` en, als de actie er een had, een eigen `action_id`. De client krijgt twee acks. De engine ontdubbelt acties voor een browserhost niet, dus je host moet dit zelf aankunnen. Ontdubbel niet op `request_id`: dat is een teller per client, die na een herlaad opnieuw begint en bij twee spelers gelijk kan zijn. |
| **Verversen** | spelleider | Het tabblad van de spelleider ververst en haalt de sessie uit de browser, zoals bij F5. |
| **Vertrekken** | spelers | De speler verlaat de kamer, ook midden in het spel, zoals met `leave`. |

**Op slot** en **Stil** zijn twee kanten van een telefoon die op slot gaat. Valt de verbinding weg, dan merkt de engine dat meteen. Blijft ze half open, dan merkt de echte engine een stille telefoon pas na 45 tot 60 seconden, als de heartbeat het opgeeft; tot dan ziet je host de speler als verbonden. Met **Stil** test je dat tweede geval.

Het gebeurt op de websocket van die stoel, in een eigen laag tussen de stoel en de nagebootste engine (`src/dev/chaos.mjs`); de engine merkt er niets van. Een stoel is zijn sessie, dus ook een stoel in een eigen tabblad of een telefoon met `--lan` doet mee. Acties via de HTTP-API (`POST /api/v1/rooms/CODE/actions`) gaan er niet doorheen. De terminal zegt wat er gebeurt en wanneer een stoel weer verbonden is. Na elke storing werkt de stoel weer gewoon, en **Chaos** uit zet alles terug zonder `me dev` opnieuw te starten. Een speler die vertrok (ook via je spel) haal je in de lobby terug met **Weer laten meedoen** op zijn plek; tijdens het spel kan dat alleen als later aansluiten aan staat, en anders na **Nieuwe kamer**. Een telefoon die vertrok, doet opnieuw mee via de aanmeldpagina.

Met Chaos aan staan onder de balk ook de budgetmeters van de kamer: de state tegen 64 KiB (`public_state`, `host_state` en `player_states` samen, zoals de engine telt) en de realtime-berichten per seconde tegen 60, van de drukste verbinding. Die meting loopt altijd, maar met Chaos uit blijft het overzicht stil. Weigert de engine een `set_state` met `state_too_large`, of stuurt een verbinding meer dan 60 realtime-berichten in één seconde, dan waarschuwt de terminal één keer per soort per kamer en verschijnen de meters ook met Chaos uit:

```
Kamer HWKRTZ: Dani stuurde meer dan 60 realtime-berichten in één seconde. De engine staat 60 per seconde per verbinding toe; bij aanhoudend verkeer daarboven raakt de buffer van 120 leeg en gooit hij berichten weg (rt.throttled).
```

Een script doet hetzelfde met `POST /__me/chaos` op het overzicht, bijvoorbeeld `{"kind":"switch","on":true}` en dan `{"kind":"lock","seat":"player-1","ms":1500}`. `seat` is `host`, `display` of `player-1`, `player-2` … in de volgorde van het overzicht. `kind` is `lock`, `silence`, `delay`, `double`, `leave` of `refresh`, met `on` (`true` of `false`) voor aan of uit; `ms` (een geheel getal van 100 tot 120000) kiest bij `lock` en `silence` een andere duur. `refresh` meldt alleen dat de spelleider ververst; herladen doet het overzicht. Weer laten meedoen is `POST /__me/rejoin` met `{"seat":"player-1"}`, ook met Chaos uit. Het antwoord is steeds de stand van het overzicht, zoals `GET /__me/state`.

### Afbeeldingen in een eigen set

Een veld `{ "type": "string", "format": "image" }` in een set-schema is een afbeelding. Op de server uploadt een speler die in de set-editor; in de set staat dan `"/media/<id>"`, en de game toont hem met `<img src="…">`. Uploaden op de server vraagt ruimte, die bij het account hoort (vanaf Mini Engine 0.8.1): een account met een dev key heeft 250 MB, een beheerder 1 GB en ieder ander niets. Wie (meer) ruimte wil, vraagt die aan op de set-pagina van de site; een beheerder kent die aanvraag toe of wijst haar af, en kan de ruimte per account zetten (zie [Beheer](#beheer)). Is de ruimte op, dan weigert de server nieuwe uploads met 409 `quota_media`. Lokaal test je zo'n set met `--set`: zet de afbeeldingen in een map `media/` naast het set-bestand en noem ze in de set met `/media/<naam>`:

```
sets/
  dieren.json      { "vragen": [{ "vraag": "Wie is dit?", "plaatje": "/media/kat.png" }] }
  media/
    kat.png
```

```sh
me dev --set sets/dieren.json
```

`me dev` controleert de set zoals de engine dat doet, met deze regels voor een afbeelding:

- Een naam heeft alleen letters, cijfers, `.`, `_` en `-` en begint niet met een punt; het bestand staat in `media/` en is een PNG, JPEG, WebP of GIF (herkend aan de inhoud, niet aan de naam) van hoogstens 10 MiB.
- `/media/<id>` met het id van een upload op de server (32 tekens `0-9a-f`) mag ook. Die afbeelding staat niet op je computer, dus lokaal zie je hem niet.
- Een lege tekst is geen afbeelding. Een afbeelding die niet in `required` staat, mag je weglaten.

`me dev` serveert `/media/<naam>` op het overzicht en op elke stoel (ook die van telefoons met `--lan`), met het juiste `Content-Type`, `X-Content-Type-Options: nosniff` en `Content-Security-Policy: default-src 'none'; sandbox`, net als de server. Onbekende namen geven 404. De pagina's van de game mogen afbeeldingen van hun eigen adres laden (`img-src 'self'`), dus `<img src="/media/kat.png">` werkt zonder meer. De server verkleint uploads tot hoogstens 1920 pixels en 1 MiB; `me dev` serveert je bestand zoals het is.

In de eigen `data.json` van de game (de inhoud zonder gekozen set) is een afbeelding een bestand in het spel, zoals `assets/vragen/1.png`: een pad onder `assets/`, zonder `..`. De game laadt het via `/games/<id>/assets/…`, net als zijn scripts. Heeft `data.json` de vorm van een soort set, dan waarschuwt `me dev` (en meldt `me doctor`) als zo'n afbeelding geen pad in `assets/` is of niet in het spel staat.

Met `me dev --lan` doen ook telefoons op hetzelfde wifi mee. `me dev` toont dan een adres zoals `http://192.168.1.20:3171/join`, en in het overzicht een QR-code. Een telefoon opent dat adres, kiest een naam en krijgt een eigen stoel; het overzicht toont die stoel zonder scherm. Alleen die aanmeldpagina en de stoelen van de telefoons staan op het netwerk, en een telefoon kan daar alleen wat een speler nodig heeft. Het overzicht, **Nieuwe kamer**, **Speler toevoegen** en de andere stoelen blijven op je eigen computer (`127.0.0.1`). Er doen hoogstens 8 telefoons tegelijk mee; bij **Nieuwe kamer** gaan hun stoelen dicht en doen ze opnieuw mee via hetzelfde adres. Iedereen op het netwerk kan de aanmeldpagina openen, dus gebruik `--lan` alleen op een netwerk dat je vertrouwt.

`me dev` is een nabootsing. Hij volgt het protocol van de engine en de tests van de CLI draaien hem met dezelfde stappen als de echte engine, maar test je game voor een avond met vrienden ook een keer op een echte server, bijvoorbeeld met `me game upload --private`: dan zien alleen jij en wie je uitnodigt hem.

## Uploaden

`me game upload` leest `id` en `version` uit `manifest.json`. Elke upload is een nieuwe versie, dus verhoog `version` (letters, cijfers en `. + _ -`, maximaal 64 tekens).

Niet meegestuurd worden:

- bestanden en mappen die met een punt beginnen (`.git`, `.env`, `.DS_Store`)
- `node_modules`, op elke diepte
- de map `tests/` in de hoofdmap van de game
- patronen uit `.meignore`

`.meignore` heeft één patroon per regel. `*` past binnen één map, `**` over mappen heen, een `/` aan het eind betekent alleen mappen, en een patroon met een `/` erin geldt vanaf de hoofdmap. Regels die met `#` beginnen zijn commentaar. `me init` en `me game new` zetten `jsconfig.json` en `types/` er alvast in, omdat die alleen voor je editor zijn.

```
*.psd
ontwerp/
assets/**/*.wav
```

Symlinks worden geweigerd. Voordat er iets verstuurd wordt, controleert de CLI de limieten van de server: maximaal 4096 bestanden, 2 MiB per bestand, 10 MiB in totaal, paden tot 255 bytes en 32 niveaus diep. Ook controleert hij dat de game `runtime: "host"` gebruikt, dat `host_modes` een of meer van `"playing"`, `"tv"` en `"moderator"` bevat (`"hostless"` is alleen voor ingebouwde games) met `default_host_mode` daarin, dat een eventueel `icon` klopt (zie hieronder), dat `contents` klopt (zie [Wat er in de doos zit](#wat-er-in-de-doos-zit)), dat er geen `private` in het manifest staat (zie [Privégames](#privégames)) en dat `host.html` en `player.html` (en `display.html` als `has_display` aan staat) bestaan. Met `--dry-run` zie je wat er mee zou gaan.

De eerste versie van een nieuwe game wordt meteen actief: hij staat dan voor iedereen op de startpagina van die server, tenzij je uploadt met `--private`. `me game upload` zegt dat er na de eerste upload bij, met het adres om een kamer te maken. Latere versies worden alleen actief met `--activate` of `me game activate`. Een room houdt de versie waarmee hij begon, ook als je intussen een andere versie activeert; zo'n versie staat in `me game versions` als in gebruik en kan pas weg als de room klaar is. Per account kun je 10 games hebben en per game 10 versies bewaren; ruim oude versies op met `me game prune`.

Na een geslaagde upload van een actieve versie toont de CLI waar je de game start: `<server>/home/new/<id>`. Bij een server ouder dan 0.5 is dat nog `/demo/new/<id>`.

### Privégames

Vanaf Mini Engine 0.9 kan een game privé zijn: alleen jij en de accounts die je uitnodigt, zien hem op de site als ze zijn ingelogd, en alleen zij kunnen er een room mee maken. Zo maak je een game voor jezelf en je vrienden. Meedoen blijft open: iedereen met de code, de link of de QR-code doet mee, ook zonder account.

```sh
me game upload --private                      # nieuwe game, meteen privé
me game invite quizavond dani @sander         # vrienden uitnodigen, ook zonder dev key
me game invites quizavond                     # wie is uitgenodigd
me game uninvite quizavond sander             # uitnodiging intrekken
me game public quizavond                      # later toch voor iedereen
```

- Met `--private` is de game privé voordat de versie live kan gaan, dus een nieuwe game is nooit, ook niet even, voor iedereen zichtbaar. Een upload zonder `--private` laat een privégame privé. Een game die er al staat, maak je privé met `me game private <id>`.
- Privé hoort bij de game op de server, niet in `manifest.json`. Staat er `private` in het manifest, dan stoppen `me game upload`, `me dev` en `me doctor` met een fout: zo'n upload zou anders gewoon voor iedereen live gaan. Ook de engine weigert een upload met `"private": true` in het manifest zonder `--private`.
- Je nodigt uit op gebruikersnaam, elk account kan het zijn; een `@` ervoor mag. Een game heeft hoogstens 50 uitnodigingen. Maak je de game openbaar, dan blijven de uitnodigingen bewaard en tellen ze weer als hij privé wordt.
- Op de site staat bij een privégame het label Privé. Een privégame kan niet uitgelicht worden; maak je een uitgelichte game privé, dan gaat hij uit de uitgelichte games, en `me game private` zegt dat erbij. Is de game al privé (of al openbaar), dan zegt de CLI dat en verandert er niets.
- Rooms die al lopen, spelen door als je de game privé maakt of een uitnodiging intrekt.
- `me game list` en `me admin games` hebben een kolom PRIVÉ: `ja` of `nee`, en `-` bij een server ouder dan 0.9.

Draait de server een versie ouder dan 0.9, dan stoppen deze commando's en `me game upload --private` met de code `unsupported`, voordat er iets verstuurd is. Weet de CLI de versie niet, dan gaat het verzoek door; een oudere server weigert het dan en publiceert niets. Fouten van de server: `account_not_found` (geen account met die gebruikersnaam), `invite_not_found` (dat account was niet uitgenodigd) en `quota_invites` (de game heeft al 50 uitnodigingen).

### Iedereen doet mee, of TV

Een gezelschapsspel (bord, kaart, dobbel, tekenen) zet `host_modes: ["playing", "tv"]` met `"playing"` als standaard. Het formulier toont dan twee keuzes:

- **Iedereen doet mee** (`playing`, sinds Mini Engine 0.5.1): de maker heeft met dezelfde sleutel ook een stoel, met `player_id` in de credential en `host_player_id` in elke snapshot. Die stoel telt mee voor `max_players`, staat altijd klaar en houdt de start nooit tegen. De hostpagina ziet eruit als een telefoon van een speler, met alleen wat het spel van de maker nodig heeft (Start, Nieuw spel). Hij blijft scheidsrechter: hij stuurt geen acties, maar past zijn eigen zet direct toe met `setState`. Op zijn eigen stoel kan hij ook achievements krijgen.
- **TV** (`tv`, sinds 0.5.2): het apparaat dat de kamer maakt, is de tv. Het toont het spel, heeft geen stoel (`player_id` en `host_player_id` zijn `null`) en speelt niet mee; iedereen speelt op de telefoon. De eigenaar van de tv kan op de eigen telefoon achievements krijgen.

`moderator` (*Ik, als spelleider*) is voor een spel met een leider die niet meespeelt, zoals een quizmaster. Een nieuw spel van `me init` of `me game new` biedt `["playing", "tv"]`; zonder `host_modes` blijft het `["moderator"]`.

### Icoon

Een game kan een eigen icoon meenemen: `"icon": "assets/icoon.svg"`. Voor het uploaden controleert de CLI dezelfde regels als de engine: het pad begint met `assets/` en eindigt op `.svg`, het bestand zit in de upload, is hoogstens 64 KiB en geldige UTF-8, bevat `<svg` en bevat geen `<script`, `<foreignObject`, `javascript:` of `on…=`-attributen (hoofdletters maken niet uit). Maak het vierkant (`viewBox="0 0 48 48"`), met een eigen achtergrond (`rx="12"`), een of twee eenvoudige vormen in de kleuren van je game, zonder tekst, lettertypen of externe verwijzingen.

### Wat er in de doos zit

Sinds Mini Engine 0.13.2 zegt `contents` wat er in de doos zit. Op de pagina van een nieuwe kamer (`/home/new/<id>`) ligt de doos open. De site tekent de eerste vier onderdelen erin, met de regel *In de doos: …* eronder. Zonder `contents` zitten er kaarten in de doos en staat er geen regel.

```json
"contents": ["board", { "kind": "dice", "count": 2 }, { "kind": "pawns", "label": "huizen en hotels" }]
```

- Een lijst van 1 tot 6 onderdelen, het belangrijkste eerst. Een onderdeel is een naam (`"board"`) of een object met `kind` en eventueel `count` en `label`, zonder andere sleutels.
- De tien namen: `phones` (telefoons), `controllers`, `cards` (kaarten), `dice` (dobbelstenen), `board` (speelbord), `pawns` (pionnen), `tiles` (tegels), `money` (speelgeld), `drawing_sheet` (tekenvel) en `timer` (zandloper). Elke naam mag er één keer in.
- `count` is een geheel getal van 1 tot 999: het aantal in de doos. Geef het alleen als het vast is, niet als het van de spelers of de instellingen afhangt.
- `label` heeft 1 tot 24 tekens, zonder regeleinde. Het vervangt de naam in de regel, voor iets specifieks zoals `huizen en hotels`; de tekening blijft die van `kind`.

`me game upload`, `me dev` en `me doctor` controleren dezelfde regels als de engine, met bijvoorbeeld:

```text
Fout: manifest.json: contents[2]: onbekend onderdeel "card". Kies uit: phones, controllers, cards, dice, board, pawns, tiles, money, drawing_sheet, timer.
Bedoel je "cards"?
```

`me dev` geeft het veld in `/api/v1/games` terug zoals de engine: elk onderdeel als object (`{"kind": "board"}`). Een spel van `me init` of `me game new` heeft al een `contents`; pas het aan naar wat er in jouw spel zit. Een server ouder dan 0.13.2 en CLI 0.11.0 negeren het veld.

### Achievements en eigen sets

Sinds Mini Engine 0.5 kan `manifest.json` twee lijsten bevatten:

- `achievements`: hoogstens 50, elk met `id`, `title` en `description`.
- `set_kinds`: hoogstens 4 soorten eigen sets, elk met `id`, `title`, `description` en `schema`.

```json
"achievements": [
  { "id": "eerste-buzz", "title": "Eerste buzz", "description": "Druk als eerste op de knop." }
],
"set_kinds": [
  {
    "id": "bord",
    "title": "Eigen bord",
    "description": "Een eigen bord met categorieën en vragen.",
    "schema": { "type": "object", "additionalProperties": false, "properties": { "titel": { "type": "string", "maxLength": 60 } } }
  }
]
```

Voor het uploaden controleert de CLI de vorm: een `id` heeft 1 tot 48 kleine letters, cijfers, `_` of `-`, begint met een letter of cijfer en komt per lijst één keer voor; een titel heeft 1 tot 60 tekens en een beschrijving 1 tot 160, zonder regeleinden; `schema` is een object. Sinds CLI 0.11.1 controleert hij ook de sleutelregel van Mini Engine 0.13: elke naam in `properties`, in `settings_schema` en in het schema van een soort set (ook binnen `items`), voldoet aan `^[A-Za-z0-9_-]{1,64}$`. Dus `aantal_rondes` en niet `aantal rondes`; de `title` mag wel spaties hebben. Anders stoppen `me game upload`, `me dev` en `me doctor` met bijvoorbeeld `manifest.json: settings_schema, instelling "aantal rondes": een sleutel bestaat uit 1–64 letters, cijfers, _ of -.` Of het schema zelf klopt, controleert de server bij de upload; `me dev` controleert het al met dezelfde regels. Een tekstveld kan een afbeelding zijn met `"format": "image"` (vanaf Mini Engine 0.8); dan horen `minLength`, `maxLength` en `enum` er niet bij. Zie [Afbeeldingen in een eigen set](#afbeeldingen-in-een-eigen-set).

Het overzicht na de upload en `me game upload --dry-run` tonen welke achievements en soorten sets de game heeft. Draait de server een versie ouder dan 0.5, dan krijg je voor het uploaden een waarschuwing: zo'n server negeert deze velden. Gebruikt een soort set afbeeldingen en draait de server een versie ouder dan 0.8, dan waarschuwt de CLI ook: zo'n server weigert dat schema. De upload gaat in beide gevallen wel door.

## Configuratie

De CLI bewaart zijn instellingen in `~/.config/miniengine/config.json` (of `$XDG_CONFIG_HOME/miniengine/config.json`):

```json
{ "server": "https://games.example.nl", "token": "med_…" }
```

Het bestand krijgt rechten `0600` en de map `0700`. Omgevingsvariabelen gaan voor het bestand:

| Variabele | Waarvoor |
| --- | --- |
| `MINIENGINE_SERVER` | Server-URL (standaard `https://miniengine.nl`) |
| `MINIENGINE_TOKEN` | Dev key |

`--server URL` gaat weer voor de omgeving en geldt voor één commando. Bij `me auth` en `me setup` wordt de server ook opgeslagen.

## Scripts

Elk commando kent `--json`. De uitvoer is dan één JSON-object op stdout, ook bij fouten:

```json
{ "error": { "code": "version_exists", "message": "Deze versie bestaat al.", "status": 409 } }
```

Exitcodes: `0` gelukt, `1` fout van de server of de CLI, `2` verkeerd gebruik (onbekend commando, ontbrekend argument, bevestiging nodig), `130` afgebroken.

```sh
export MINIENGINE_SERVER=https://games.example.nl
printf %s "$MINIENGINE_DEV_KEY" | me auth
me game upload ./ja-of-nee --activate --json
```

## Beveiliging

- Een dev key (`med_` gevolgd door 64 tekens) is een geheim: wie hem heeft, kan namens jou games uploaden, wijzigen en verwijderen. Zet hem niet in een repository en deel hem niet in een chat. `--token` komt in je shellgeschiedenis; plakken via `me auth` of stdin voorkomt dat.
- De CLI toont sleutels nooit volledig, alleen als `med_…abcd`.
- Geüploade games draaien op hetzelfde domein als Mini Engine, met hetzelfde vertrouwen als de ingebouwde games. Daarom krijgen alleen uitgenodigde ontwikkelaars een dev key.
- Lekt een sleutel, vraag dan wie de server beheert om hem in te trekken. `me auth logout` haalt hem alleen van je eigen computer.

## Ontwikkeling

```sh
npm test                 # controleert vendor/ en draait de tests (node --test)
npm run sync-vendor      # haalt sjablonen en skills opnieuw uit ../mini-engine-sdk
```

`vendor/sdk/` bevat een kopie van de sjablonen (`bin/`), de SDK (`dist/` en `types/`) en de skills (`skills/`) uit de Mini Engine SDK, in dezelfde indeling als de SDK zelf. Pas die bestanden niet met de hand aan: `scripts/sync-vendor.mjs` kopieert ze uit een SDK-checkout (`--sdk PAD` of `MINI_ENGINE_SDK`) en legt hashes en SDK-versie vast in `vendor/VENDOR.json`. `npm test` faalt als `vendor/` daarvan afwijkt.

De tests draaien tegen een nagebouwde server. `npm run e2e` draait de CLI tegen een echte testserver: uploaden, versies, rooms, aan en uit, privégames en uitnodigingen, opruimen en verwijderen. Het script zegt zelf welke gegevens van die server het nodig heeft. Gebruik het alleen tegen een testserver.
