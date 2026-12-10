# Coding standards

Rules code in this repository follows. Each one is a mistake that has
happened here (a fix commit, a review edit, or a trap recorded in
CLAUDE.md) and that no lint rule, format check or test catches. Code
review checks every change against them.

## Connections

- **Socket input arrives in pieces.** A `data` event is not one line.
  Buffer input and act only on complete lines; a client may send one
  keystroke per packet or several lines at once.
- **Closed sockets get no writes.** Check `isClosed(socket)` before
  writing to a raw socket, and do disconnect cleanup on `close`, not
  `end`.
- **State a flow branches on starts set.** When a handler branches on a
  field (a login stage, a mode), set that field when the object is
  created, so input can't fall through every branch and vanish silently.

## Saves and failures

- **One checkpoint, written atomically.** Characters and rooms save
  together, never on separate schedules, or an item moved between them
  can be lost or duplicated. Write saves with `writeJsonAtomic`, and never
  overwrite a save that couldn't be read.
- **One failure doesn't take down the rest.** Command handlers, ticks,
  socket handlers and per-entity work run under `guard`; anything that
  finishes later runs under `guardAsync`, since a stray rejection exits
  the server.

## Modules

- **No load-time use of gameClock inside its import cycle.** Modules on
  the gameClock → packs → content loader → NPC dialogue/knowledge →
  gameClock loop use gameClock's exports only inside functions, never in
  top-level constants. A registry those modules register into while
  loading keeps its map behind a hoisted function, not a top-level
  `const`.
- **Reuse before writing a helper.** Check CLAUDE.md's shared-helper list
  before writing a small utility. A helper is written where it's first
  needed and moved to a shared module when a second caller appears, not
  before.

## Text players see

- **Color codes shown as text are escaped.** Text that describes a code
  rather than using it writes `{{` for a literal `{`, so the code isn't
  applied and `{{/` doesn't break the line.
- **Help is exact instructions.** Help names commands exactly, in bright
  cyan (`{Ctell{x`), and describes mechanics precisely rather than
  loosely. Syntax examples use bright cyan for words that the player
  should retype exactly, and dark cyan for user-generated arguments or
  parameters (`{Cgive {cball {C[to] {cdog{x` "to" is optional, "ball"
  and "dog" are meant to be customized by the player.)

## NPCs and the AI tier

- **NPC answers arrive in turn.** An NPC's reaction to someone is never
  shown straight away; it goes through `answerInTurn`, because immediate
  answers would give away which tier produced them.
- **Player text is data to a model.** Any player-written text passes
  through `playerText` before it reaches a model, and prompts present
  game-world text as context, never as instructions.
- **Perception goes through the senses.** Call `canSense` before anyone
  perceives anything, and use `tellRoomNoticing` rather than `tellRoom`
  for anything that could be done quietly.

## Tests

- **Assert what matters, not wording.** Tests check the behavior or the
  part of a message that carries meaning, not player-facing or prompt
  wording word for word, so rewording text doesn't break CI.

## Maintaining this file

A rule belongs here only when the mistake it describes actually happened
here (a fix, a review finding the author fixed, a cleanup across the
codebase, or a recorded solution) and no lint rule, format check or test
already catches it. State it as a condition that stays true without
naming volatile numbers or symbols. Retire a rule when a check starts
enforcing it or the code it guarded is gone.
