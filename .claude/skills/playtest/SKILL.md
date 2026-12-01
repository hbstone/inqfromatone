---
name: playtest
description: Run the MUD for real with scripted players and see what each one saw, using throwaway saves. Use to check a change in the running game (prompts, room messages, NPC answers, timing), not only in unit tests, or when asked to run, playtest or try something in game.
---

# Playtest

`scripts/playtest.js` starts `server.js` on a spare port with a throwaway saves folder (`MUD_SAVES_DIR`), logs scripted players in as new characters, runs a scene's steps, and prints each player's screen with timestamps (prompts included), then the server's console output. Real saves under `saves/` are never touched; the throwaway folder is deleted afterwards.

```
node scripts/playtest.js scripts/playtests/prompt-redraw.json
node scripts/playtest.js <scene.json> --ai
```

## Writing a scene

Write new scenes to the scratchpad unless the user wants one kept; `scripts/playtests/` holds a few reusable examples. The format is documented at the top of `scripts/playtest.js`:

- `players`: name -> `{ shortdesc, description, password }`, all optional. They log in in order and start in the game's starting room.
- `steps`: `{ "as": "Alice", "do": "say hi" }` sends a line and waits for its prompt; `{ "wait": 3000 }` lets time pass (late NPC answers, other players' actions, NPC behaviors).
- `game`: as for `GAME` (default `"default"`).

## Things to know

- **The AI tier is off by default**, even if `MUD_ANTHROPIC_API_KEY` is set, so a playtest costs nothing. `--ai` turns it on and also prints the AI log (outcome per question). It spends the user's API budget: ask before using it.
- **Time of day is real time** (the game clock follows the wall clock), so NPC routines depend on when you run it: the starter groundskeeper is in the courtyard by day and asleep in the storeroom at night. Check the transcript before concluding something is broken.
- Commands run at least 0.5s apart per player (input pacing), and the Claude tier allows one question per player every 15s; leave `wait`s accordingly.
- Each line of the transcript is what that player's terminal received, `>>>` marks what the script typed, and a bare `>` is a prompt.
- Known: `emote` shows the actor "You waves." (documented wart in `modules/commands/emote.js`).
