# Notes for Claude sessions

ARCHITECTURE.md is the design record and ROADMAP.md the plan; this file is
the short list of things to check while writing code. `docs/solutions/`
holds write-ups of past problems (bugs, best practices, workflow
patterns), by category with YAML frontmatter (`module`, `tags`,
`problem_type`); worth a look when working in an area one covers.

CODING_STANDARDS.md holds the rules code here follows: read it before
writing or reviewing code, and update it when a change sets or retires
one. REVIEW.md holds how review behaves here: read it before reviewing.

After a solved, verified problem, offer once to invoke the `ce-compound` skill at the completion checkpoint when the work corrected a wrong belief about how something behaves: an approach that failed, a review finding that exposed a real defect, or an assumption, document, or first diagnosis that turned out wrong. A naming, style, or preference change does not count. Work that went as first planned does not need the offer. Do not judge whether the lesson deserves a document: `ce-compound` decides whether it qualifies and what holds it (a test, a lint rule, a coding standard, or a learning), and writes nothing when nothing qualifies. Offer at the checkpoint so what it writes can ship in the PR that produced it, and only where the repository treats captured learnings as tracked, committed knowledge.

Write every report, summary, or handoff to the user through the `ce-noslop` skill. This applies when you are the top-level agent writing to the user, not when you are a subagent reporting to its caller. Do not apply it to code, config, verbatim quotes, or text the user asked to post as written.

## Shared helpers: look before writing one

Before writing a small utility (text cleanup, time math, naming someone in
a message, saving a file), check this list and grep for the obvious name.

- **Rule of two.** Write a helper where it's first needed. When a second
  place needs it, move it into a shared module (the first copy, not a new
  one) and add it here. Don't pre-extract things with one caller.
- **Keep this list current** when adding or moving a shared helper.

**Text**

- `modules/text.js`: `normalizeText` (lowercase, punctuation to spaces),
  `wordsOf` (those words minus articles), `endSentence` (a period unless it
  already ends in punctuation), `ARTICLES`.
- `modules/recognition/index.js`: `targetableKeywordsOf` makes the
  keywords a character is targeted by. It splits on spaces only, on
  purpose, so "whiskey-soaked" stays one. Not interchangeable with
  text.js's `wordsOf`.
- `modules/color.js`: `capitalizeFirst` (skips leading color codes),
  `stripColors` (`{/` stays a newline), `escapeColors` (show codes, not
  use them), `lineBreaksToSpaces`. `{{` is a literal `{`: write it in
  help that shows a code.
- `modules/keywordMatch.js`: `keywordMatches` (does a typed token match
  someone's or something's keywords, fuzzily); `hasKeyword(item, wanted)`
  (a whole keyword, for content naming things: scavenge, `carrying`).

**People and messages**

- `modules/utils.js`: `sendTo(character, message)` (no-op for NPCs and the
  disconnected); `isClosed(socket)` before writing to a raw socket.
- `modules/naming.js`: `tellRoom(room, viewer => ...)` for the room, with
  `nameFor(subject, viewer)` for anyone named in it; `findCharacter` and
  `keywordsFor` for what a viewer can type to mean someone.
- `room.others(character)`: everyone else in the room.
- Finding someone online: `World.findOnlineCharacterByKeyword` is fuzzy
  (for `tell`); `modules/connection.js`'s `findInWorldCharacter` is exact
  (for logins). Different on purpose.
- `modules/presence.js`: `presenceOf`, `presenceLine`.
- `modules/notice.js`: `tellRoomNoticing(room, actor, action, render)`
  instead of `tellRoom` for anything someone could do quietly (moving,
  handling items); `noticesIn` + `tellNoticed` when the answers are needed
  for something else too (NPC sightings).
- `modules/commands/say.js`: `formatSpeech` (capitalized, ends a sentence),
  for anything said out loud.
- `modules/npcs/dialogue.js`: an NPC's reaction to someone, for any verb
  that addresses one (`ask`, `sayto`, `give`): `answerFor`, `hearTold`,
  `hearGiven` pick it; `answerInTurn` shows it a moment later, in the
  NPC's queue (`modules/npcs/answerQueue.js`; `audience` for who gets
  it, if not everyone). Never show an NPC's answer straight away: timing
  would give the tiers away. `answerLines(npc, answer, viewer, asker)`
  renders it (pass the asker: they alone get the out-of-character "try
  again" note when the NPC can't answer yet).

**Movement**

- `modules/commands/move.js`: `movePlayer` (the one place rooms change,
  with all the events and messages), `OPPOSITES`.
- `modules/npcs/routine.js`: `firstStepToward` (pathfinding by exits).

**Items**

- `modules/itemSearch.js`: `resolveItemToken` (`2.key`, `3*arrow`),
  `itemDisplayName`, `formatItemList`; `itemTokenFor(items, item)`, the
  token that finds exactly that item, for typing on someone's behalf (an
  NPC's action or behavior).
- `modules/stacking.js`: `addItem`, `takeMatch`, `moveMatches`.
- `modules/containers.js`: `canContain`, `canContainAll`,
  `getEffectiveWeight`. `modules/equipment.js`: `canEquip`, `isEquippable`.

**Stats and checks**

- `modules/stats.js`: `getStatValue`, `initStat`, `adjustBaseStat`,
  `setModifier`, `removeModifier`.
- `modules/content/loadStatDefinitions.js`: `getStatKeyForRole` (find "the
  offense stat" without naming it), `getStatDefinition`.
- `modules/checks/registry.js`: `resolveCheck`.

**Time**

- `modules/gameClock.js`: `getGameTime` (day/hour/minute/phase),
  `gameMinutes` (one running count, for "how long ago"),
  `MINUTES_PER_DAY`, `getPhaseStartHour`.
- `modules/scheduler.js`: `every`, `after`.

**Files**

- Content and config: `modules/content/readJson.js`'s `readJson(path,
what)`, which names the file in errors.
- Saves: `modules/atomicWrite.js`'s `readJsonFile` (missing means null)
  and `writeJsonAtomic`; folders from `modules/saveDirs.js`
  (`charactersDir`, `roomsDir`, `npcsDir`, `logsDir`).

**Content**

- `modules/content/keys.js`: `KEY_PATTERN`, `assertValidKey` (also used
  for pack and game names).
- `modules/content/mergeByKey.js`: `mergeByKey`, `sourceName`;
  `assertUniqueKeys`.
- `modules/content/loadWorldData.js`: `resolveRoomRef`, `resolveItemRef`
  (relative ids in content), `roomRefFrom` (the other way, for writing
  content), `withEdit` and `withRoomEdits` (in-game building over
  content; null removes a field).
- Saves vs content files: `writeJsonAtomic(file, data, { indent: 4,
finalNewline: true })` for a pack's file (building's export).

**Hooks for packs**

- `modules/events.js`: `on`, `emit`. Anything said or done out loud
  emits `speech` (`{ room, speaker, kind, text, parts, to }`) so NPCs can follow
  the conversation (`modules/npcs/conversation.js`).
- Registries: `registerCommand` (`lineBreaks: true` only for text that
  isn't shown to a room), `registerBehavior` (NPCs; options
  `validate` for its settings at load, `collects` if it can leave the NPC
  carrying things),
  `registerCheckResolver`, `registerQuitBlocker` (`modules/commands/quit.js`),
  `registerCondition` (`modules/conditions.js`, with `whenHolds` and
  `validateWhen` for anything content can make conditional).
- `modules/creation.js`: `registerCreationStep` (a pack's question at
  character creation; `needed` to also ask returning characters). Events
  `characterCreated` (new, before the first save), `characterEntering`,
  `characterLeaving`.
- `pack.settings`: a pack's tunables, defaults in its `pack.json`,
  changed per game in `games/<name>.json`. Use it rather than a constant
  a game might want different.
- `modules/npcs/switchboard.js`: `setHigherTier`, `route` (escalated
  topics).
- `registerNoticeRule` (`modules/notice.js`, one per game) and
  `registerPromptStatus` (`modules/promptStatus.js`).
- `modules/packs/context.js`: what a pack's `index.js` is handed.

**Odds and ends**

- `modules/guard.js`: `guard` (one failure doesn't take down the rest),
  `guardAsync` for anything that finishes later (a stray rejection exits
  the server).
- `modules/commands/runCommand.js`: `runCommand(world, character, input,
{ allowed })`, a typed line run as anyone, player or NPC, no socket
  needed.
- `modules/npcs/behaviors.js`: `pick` (random choice, testable).
- `modules/npcs/relationships.js`: `subjectKey` (who someone is to an
  NPC), `adjustSentiment`, `seesAndRemembers` (would this NPC notice what
  was done in front of it), `acquaintanceOf`, `willShare` (would a
  discreet NPC tell this asker about someone).
- `modules/npcs/knowledge.js`: `howLongAgo` ("just now", "earlier
  today").
- `modules/npcs/brainContext.js`: `playerText` before any player-written
  text goes to a model; `brainContext`/`renderBrainContext` for what an
  NPC knows and would share.
- `modules/senses.js`: `canSense(character, sense)` before anyone
  perceives anything; `registerSenseLayer` for states that change senses.
- `modules/commands/emote.js`: `emoteParts` (quoted is said, the rest
  done) and `perceivedEmote(parts, { sees, hears })` for anyone who might
  get only part of an emote. An emote isn't sight-only.

**Tests**

- `tests/helpers.js`: `fakeSocket`, `makeCharacter(name, props)`,
  `lastMessage`; `nextAnswer()` lets NPC answers arrive, and
  `npcReply(command, world, args, character)` runs `ask`/`sayto`/`give`
  and returns the answer.
- To see a change in the running game: `pnpm playtest <scene.json>` (the
  `playtest` skill), with throwaway saves and the AI tier off by default.

**Single-use for now; promote on a second caller:** `bareName` in
`packs/western/lib/tip.js` (an item name minus a/an/the/some), and the
shuffle inside `modules/npcs/behaviors.js`.

## Adding a verb

Give it a help topic: a `.txt` in `help/` (core) or the pack's
`content/help/`, listing the verb under `commands:` (see ARCHITECTURE.md's
"Help"). `tests/help.test.js` fails until you do.

Writing or editing help: a conversational tone is fine, but help is
instructions, so be exact about mechanics. Name the commands rather than
describing them ("in `say` or `emote`", not "in what you say or do"), and
show every command named in the prose in bright cyan: `{Ctell{x`. A code
shown as text, not used, is escaped: `{{/`.

## Known traps

- **Import cycle through gameClock.js.** gameClock → packs/game.js → the
  content loader → NPC dialogue/knowledge → gameClock. Modules in that
  loop can use gameClock's exports inside functions, but not at load time
  (top-level constants); that throws "Cannot access ... before
  initialization". A registry that loop's modules register into while
  loading (conditions.js) keeps its map behind a hoisted function, not a
  top-level `const`.
- **Windows:** Python's `open()` defaults to cp1252 here, so pass
  `encoding='utf-8'`. Put long edit scripts in a file rather than an inline
  shell heredoc. Files written with Write/Edit are formatted by a hook
  (`.claude/hooks/format-edited.js`); anything changed by a shell command
  still needs `pnpm format` before committing.
