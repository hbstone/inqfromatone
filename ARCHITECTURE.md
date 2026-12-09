# Architecture decisions

Companion to [`ROADMAP.md`](./ROADMAP.md). Where the roadmap describes the
long-term direction, this captures the concrete decisions made about _how_
Phase 1 (engine hardening) is actually built, so implementation has something
to match instead of re-deriving the shape each time.

Expect this file to grow/change as each piece is actually built and the
decisions get tested against real code.

## Component model: lightweight, not full ECS

Entities keep their identity/class (`Character`, `Item`, `Room` remain real
objects, not bare IDs), but carry a `components` bag that theme packs read
and write into for anything theme-specific:

```js
character.components.caster = { mana: 50 };
character.components.firearm = { ammo: 6 };
```

A full ECS (entities as IDs only, components as pure data, systems as
separate iterating logic) is more machinery than this project's scale
needs. Core engine code should never read or write into `components` for a
specific theme's keys — only theme pack code and the (theme-agnostic) event
handlers it registers should.

## Serialization: default assumption, not finalized

Still being worked out — noted here so it isn't lost, not because it's
settled:

- The intent is that `components` values should be plain, serializable data
  — no live socket/class-instance references. Where a component needs to
  point at another entity (an item, another character, a room), it should
  hold an ID/keyword reference and look the target up through `World`,
  rather than holding a direct object reference that has to be
  serialized/rehydrated.
- What exactly gets persisted (all of `components`? a per-component
  allowlist? does a theme pack register its own serializer?) is still open.
  Revisit this once there's an actual second or third component in play and
  real save/load pressure to design against, rather than guessing at
  hypothetical shapes now.

## Content pack layout: starting convention

Superseded by "Packs" below, which is what was built. (The original
sketch had `data/` and `commands/` folders; content ended up in `content/`
and code in a single `index.js` entry point.)

## Build order (Phase 1)

1. **Command registry** (done) — `registerCommand(name, handler)` replacing
   the static exports in `modules/commands/index.js`. Self-contained, low
   risk, proves the "theme adds verbs without touching core" story on its
   own, and previews the event-bus dispatch pattern in miniature.
   Lookup is case-insensitive and takes abbreviations (`n`, `l`): a prefix
   resolves to the first-registered command it matches, so registration
   order in `index.js` is the priority order (movement first, so `s` is
   south, not say). Packs register after core, so they can't take over a
   core abbreviation; an exact name always beats a prefix. `registerCommand`'s
   `{ abbreviate: false }` requires the full word (`quit`). The `command`
   event carries the canonical name, not what was typed. Note `i` currently
   lands on `items` (a debug listing) since there's no `inventory` verb; one
   registered ahead of `items` would take `i` over. A `?` in the first word
   (`n?`, `n? anything`) runs nothing and reports what that word would
   resolve to (`explainCommand`), including when it's the start of a
   full-word-only command (`k?` → kill must be typed in full). The `command`
   event doesn't fire for these, since nothing ran. `{ lineBreaks: true }`
   lets a command keep a typed `{/` (the line-break code, see
   `modules/color.js`); everywhere else `runCommand` turns it into a space,
   so a player can't start a line in a room's output that passes for a
   game message. `tell` takes them (only the one told sees it), and so will
   building commands; `say`, `emote` and the rest don't.
2. **Event bus** (done) — `modules/events.js` (`on`/`emit`), multiple
   listeners per event. Wired so far: `command` (after dispatch, in
   `game.js`) and `enterRoom`/`leaveRoom` (room movement, in
   `modules/commands/move.js`, shared by the directional commands;
   `leaveRoom` carries the `direction` taken and `enterRoom` the `from`
   side, for NPCs noticing comings and goings). Combat
   later added `attack`/`damage`/`defeat`/`combatEnd`, the game clock
   added `hourChange`/`phaseChange`, and zones added `zoneLeave`/`zoneEnter`. There's no generic per-pulse `tick`
   event; recurring work registers a scheduler job instead (see "Scheduler
   and game clock" below).
3. **Entity component bags** (done) — `Character`/`Item`/`Room` each carry
   `this.components = {}`. Turned out to be more invasive than "add a
   field": none of the three classes were actually instantiated anywhere in
   the running server (`World.addRoom` and the login flow built plain
   object literals instead), so the bag would've sat on dead code. Fixing
   that surfaced real bugs from the same root cause — `character.socket`
   was never assigned (so broadcasts to other players silently no-opped),
   `character.keywords` was never populated (keyword target-matching was
   dead), and room membership drifted on movement (`roomId` updated,
   `room.characters` didn't). All fixed alongside the bags, since wiring up
   real entities was the actual prerequisite for the bags to mean anything.
4. **Data-driven definitions** (done) — room/item data moved out of JS into
   `content/rooms.json`/`content/items.json` (rooms later split into
   per-zone files, see "Zones"), loaded at startup by
   `modules/content/loadWorldData.js`. Named `content/`, not `data/` per
   the pack layout above — `data.js` (character persistence) already owns
   that name at the repo root. This is "core's" content for now, the same
   framing already used for `modules/commands/index.js`; it moves under a
   real pack layout once Phase 4 builds one. NPC data isn't handled here —
   there's no NPC entity/class yet (Phase 3), so there's nothing real to
   load a shape for.

Phase 1 is complete as of this step: current game behaves the same, but
commands, events, entities, and content are all now pluggable rather than
hardcoded.

Game clock/scheduler is Phase 3 in the roadmap, not part of this list —
it's needed for NPC brains, not for the engine/content split itself. (Now
built: see "Scheduler and game clock".)

## Phase 2 decisions

**Character persistence: per-entity JSON files, not a DB (yet).** One
`characters/<name>.json` per character (`data.js`), replacing the old
single shared `characters.json`. Chosen over an embedded DB because the
project has otherwise deliberately avoided adding infrastructure before
real pressure forces it (see the serialization note above); chosen over
just expanding the single flat file because the roadmap explicitly names
that as the thing to move past. `data.js` is written as a small storage
adapter (`characterExists`/`loadCharacterState`/`saveCharacterState`) so a
future DB swap only touches this one file, not every call site.

**Character names are now a real allowlist** (`/^[A-Za-z][A-Za-z ]{1,31}$/`
in `modules/login.js`), not just a not-blank check. Necessary once a name becomes
part of a filesystem path (`data.js`) — otherwise it's a path-traversal
vector. Filenames are the lowercased name, which also makes account lookup
case-insensitive for free (no separate duplicate-rejection logic needed;
"bob" and "Bob" resolve to the same saved record rather than colliding).

**Saves happen at world checkpoints**, not just at session end. Originally
characters only saved on `quit`/disconnect, which turned out to duplicate
or lose items across a restart once rooms started saving on their own
schedule (see "Room/world state persistence" below). Characters now save
in the same `saveWorld` pass as rooms - see "World checkpoints" below.

**Stats: mechanism is core, identity is theme.** The D&D sextet isn't any
more "core" than a from-scratch attribute system — both are theme-specific
identity choices on top of the same generic need (a character has named,
numeric, modifiable stats). `modules/stats.js` only knows the _shape_ of a
stat (`{ base, modifiers: [{ tag, operation, amount }] }`) and how to fold
it into an effective value; it never knows what any stat is called.
`content/stats/attributes.json` (loaded by
`modules/content/loadStatDefinitions.js`) supplies the sextet + `hp` as
real proof data, in its own `content/stats/` subdirectory — not flat in
`content/` — specifically so a later `content/stats/humors.json` (the
planned fantasy-specific elemental mapping) sits next to it as an
obviously separate concern, without building any real pack-composition
machinery now (no second pack exists yet to design that against — Phase
4's job).

One exception: **`vitality` is a core-recognized role, not a hardcoded
stat name.** Combat needs to know "which stat, at its floor, means
defeated," regardless of what a theme calls it or how it's scaled (a
gritty theme's 1–3 HP and a high-fantasy theme's 100+ HP are both just
"the vitality stat" to core). A stat definition can carry a `role` tag;
core only ever looks up roles by that open string via
`getStatKeyForRole()`, never a name — adding a second recognized role
later is a data change, not an engine change. No other role is blessed
yet; inventing one without a concrete near-term consumer would repeat the
mistake this split exists to avoid.

The modifier `operation` field (`"add"`, `"multiply"` today) is
deliberately open-ended, not an exhaustive enum — this is with the
planned humoral system in mind. When it lands, an elemental "push/pull" on
an attribute should be a new `operation` case in
`stats.js`'s `getStatValue`, not a rework of how modifiers are stored or
stacked. Not built yet: any humoral mapping/shift/gating logic (no
`eat`/consume command or ability-check command exists to hook it to —
would be designing blind); time-based modifier expiry (needs the Phase 3
game clock); dice/randomness (`modules/checks/index.js`'s default
resolver is a deterministic stat-vs-threshold comparison, proving
`registerCheckResolver`/`resolveCheck`'s plumbing without inventing a
dice mechanic nobody's asked for); and migration of characters saved
before `components.stats` existed.

(Combat has since moved into its own pack, `packs/combat/`; see "Packs".
Paths below are from before that move.)

**Combat: sessions now, round engine and `cemote` parsing planned.** Combat
is modeled as a session, not a per-character target — target-switching
mid-fight and multiple simultaneous combatants (one character fighting
several attackers) rule out storing a single fixed opponent on the
character itself:

```js
// core, transient — not persisted across restarts, not a save-state concern
CombatSession = {
  id,
  participants: Map<character, { target, timer }>,
}

character.components.combat = { sessionId }   // pointer only, like room membership
```

`resolveAttack(attacker, defender, attackParams)` (`modules/combat/
resolveAttack.js`) is the core resolution mechanism regardless of how an
attack gets produced: runs `resolveCheck` (existing checks/stats machinery),
applies damage to the defender's `vitality`-role stat, emits `attack` (with
`hit: boolean`) and, on a hit, `damage`. It takes a fully-formed
`{ statKey, context, damage }` and never asks where that came from — the
same function will underlie both v1's auto-attack and the planned `cemote`
parser. _Which_ stat keys mean "attacker's roll" and "defender's threshold"
are core-recognized **roles**, not hardcoded names — `getStatKeyForRole()`
(already generic, unchanged) is doing the same job it does for `vitality`,
just for two new role strings (`content/stats/attributes.json` tags
`strength` as `"offense"`, `dexterity` as `"defense"`). Core's own logic
(session bookkeeping) never looks these two up itself, unlike `vitality` —
only the attack producer does, via the same reusable function.

**V1 (built):** `modules/combat/index.js` registers a single
always-available attack producer (`statKey` = the `offense` role,
difficulty = the defender's `defense` role value) via
`registerAttackProducer()` (`modules/combat/registry.js`, single-slot like
the checks resolver). Damage is a flat 1 unarmed, or a wielded weapon's
`components.weapon.damage` when one's equipped (see the Equipment section
below) — same producer either way, it just checks `equipment.weapon` each
time rather than switching producers.
`kill <target>` (`modules/commands/kill.js`) starts or joins a session and
pulls the attacker out of any other fight first (one fight at a time, for
now); `disengage` removes just the caller (combat continues for whoever's
left, once m:n is really in play); `flee <north|east|south|west>`
(`modules/commands/flee.js`) is a disengage plus a move, but only commits to
either if a valid exit exists that direction — an invalid direction fails
outright, no disengage happens. A defeated participant (`vitality` role at
or below 0) is dropped from their session and fires a `defeat` event; the
session itself ends once fewer than two participants remain alive.

The **round/`pendingActions` engine** described below for the full design
isn't built yet — v1 simplifies it away because there's nothing to batch or
wait on: every action is auto-generated, so each participant just gets an
independent 2-second repeating timer (`modules/combat/session.js`) that
calls `resolveAttack` directly, instead of a shared round collecting one
action per side before resolving together. A per-session 5-minute safety
timeout still exists as a "something's stuck, force-end it" backstop, since
nothing else guarantees a session terminates. This also means v1 can't
produce the full design's "mutual knockout in the same round" outcome — each
timer resolves on its own — that lands with the real round engine, when
`cemote` needs one anyway to let both sides submit before anything resolves.

The check resolver picked up real (if minimal) randomness for this: a
uniform -1/0/+1 nudge to the attacker's effective value, meet-or-beat to
succeed (`modules/checks/index.js`) — with equal stats that's a 2/3 hit
chance, chosen over a coin-flip because a two-outcome jitter can only ever
land at 50/50, never the intentionally-uneven split.

_Full design (planned, not built):_ `cemote <target> <freeform text>`
replaces the auto-attack producer for a theme that wants it, submitting into
the batched round engine described above instead of firing on an
independent timer. Target is always a structured argument — resolved by
keyword-match against session participants, the same mechanism `get`/`give`
already use, defaulting to the sole other participant in a 1:1 fight — and
is never inferred from the free text. Only the text after the target gets
scanned, which closes off "matched a keyword near the wrong name" as a bug
class rather than requiring smarter parsing to work around it. Matching is a
strict allowlist over whole tokens with explicitly enumerated synonyms
authored in content (e.g. `"swing"` and `"swings"` recognized, `"swung"`
deliberately not) rather than stemming — predictable over clever. Verb
keywords select an attack type; adverb/style keywords apply transient
modifiers using the existing `{tag, operation, amount}` shape `stats.js`
already folds. Defense keywords (dodge/block) and utility keywords (stamina
recovery, etc.) reuse the identical mechanism against a different effect
target — no new engine concept, just more content.

**Regen and room-wide messages (built).** `modules/combat/regen.js`'s
`startRegenTicker(world)` (called once from `game.js`) heals every online
character's `vitality`-role stat by a flat 1 every 30 seconds, capped at
that stat's content-defined `startingValue` — the closest thing to a "max
hp" that exists, since the stats system has no separate current/max split
(base _is_ current). Deliberately unconditional: same rate whether a
character is mid-fight, defeated, or just standing around, no "resting
heals faster" concept yet. This is what keeps a defeated character (`hp`
at 0) from staying there forever.

`modules/combat/index.js`'s attack/damage/defeat listeners now also
broadcast a third-person version of each message to bystanders in the
combatants' room (`writeToSocket` to everyone there except the two direct
participants, who already got their own message). Reaching bystanders
needs a room lookup by `character.roomId`, which needs `world` — threaded
in via `setWorld(world)`, called once from `game.js` alongside
`startRegenTicker`, rather than passed through every call site between a
timer tick and the listener. Assumes both combatants share a room, true
for every way v1 can start or continue a fight.

Not built yet: the round/`pendingActions` batching engine itself; the
`cemote` lexicon/parser; loot/currency/win-state beyond "combat ends"; and
m:n-aware re-targeting when your target dies mid-fight but others remain
(v1 just leaves you idle rather than auto-picking a new target — see
`session.js`'s note on it).

## Containers: size gates what fits, weight gates how much

Items can now hold other items - a pouch, a backpack, a chest, all just
regular `content/items.json` entries, no special-cased item types. Two
axes, both needed:

- **`size`** (`"tiny"`/`"small"`/`"medium"`/`"large"`, ordered) gates
  _what_ fits - a container declares the largest item size it accepts.
  `tiny` is for what slips into anything (a ring, a coin, a pipe), so a
  coin purse can take `tiny` and nothing bigger. An unknown size, on an
  item or a container's `maxItemSize`, fails at startup.
- **`weight`** (a plain number) gates _how much_ fits in aggregate - a
  container declares a total weight budget its contents can't exceed.

Every `Item` carries `size`/`weight` (defaulting to `"small"`/`1` if
content omits them, so existing entries like `rusty-key` didn't need
edits) and an optional `container: { maxItemSize, capacityWeight }` -
its _presence_ marks the item as a container, the same way
`character.components.combat`'s presence marks "currently fighting."
`modules/containers.js` is the generic mechanism (`isContainer`,
`canContain`, `getEffectiveWeight`) - it knows the shape, never which
items in content are containers or what they're called, same split as
`stats.js`/`checks/`. A container's contents live in the item's own
`inventory` array, the same field `Character`/`Room` already use - which
means **`drop`/`give` needed zero changes**: moving a container moves
whatever's inside it, for free, since it's the same object.

One consequence worth calling out: since a chest is `large` and a
backpack only accepts up to `medium`, **a chest can't be stuffed into a
backpack or a pouch** - no special-casing, just the same ordinal check
that rejects any other oversized item. `canContain` also rejects putting
a container into something it (transitively) already contains - the
size check alone doesn't catch this once two containers happen to share
a size class (two backpacks, say), so it's an explicit cycle check.

`getEffectiveWeight` is recursive: a full backpack weighs more than an
empty one, so a container's capacity check weighs incoming items against
what they actually carry, not just their own base weight.

New verb: `put <item> [in] <container>` (`modules/commands/put.js`). `get`
gained an optional `get <item> [from] <container>` form alongside its
existing `get <item>` (room floor); `look <container>` now lists
contents. `in`/`from` are optional/cosmetic, stripped the same way
`give.js` already strips a leading `to` - the container keyword is just
whatever comes after the item keyword. All three find the container by
keyword in the character's own inventory first, then the room floor -
same order `look` already searched in. `get` and `put` look first among
what's being worn (a belt pouch), then those two - and none of them
reach into a container that's itself stowed inside another container; it has to come
out first.

Not built yet: character carry-weight/encumbrance (no character-side max
weight exists, so picking up a chest works exactly like picking up
anything else); equipping/wearing. Also unrelated to containers but worth
repeating here: dropped/placed room items still don't survive a server
restart (only character inventories persist - see Phase 2's persistence
note above) - a chest full of loot resets on reboot same as anything
else on the floor.

## `emote`: inline @/# targeting, separate from the planned `cemote`

`emote <text>` (`modules/commands/emote.js`) is freeform third-person
action text - `Character <text>.` to everyone, the actor included - with
one goodie: a token starting with `@` names a character (by
keyword, searched in the room), a token starting with `#` names an item
(by keyword, searched in the actor's inventory then the room floor - same
order `look`/`put` already search in). Both resolve to that entity's real
name in the broadcast text; an unresolved `@` falls back to `"someone"`,
an unresolved `#` to `"something"`, rather than failing the whole emote
over one bad keyword.

This is a **separate, simpler mechanism** from the `cemote` design
sketched in the Combat section above - inline references found anywhere
in free text, not a leading structured target argument plus a
verb/modifier keyword lexicon. Emote has no attack/defense semantics to
drive; it only needs "who/what does this word refer to."

Same trailing-period rule as `say` (added only if the text ends in a
letter or number, everything else left as typed) - but unlike `say`, the
text is never capitalized. It isn't standing alone in quotes; it's glued
directly onto the character's name, which already supplies the capital.

**Emotes are third person for the actor too:** you see "Rhaehan waves.",
not "You waves.", since an emote is written as a third-person verb. It's
the house style (a game that wants second-person emotes can change it in
a pack). Your own name is your real one, or the name you've remembered
yourself by (`remember me <name>`, see "Recognition"). Other commands
keep their "You ..." lines for the actor; they're written by the game,
not the player, so they can be conjugated properly.

## Item qualifiers: ordinal (2.x) and cardinal (N\*x) keyword matching

`modules/itemSearch.js`'s `resolveItemToken` replaces the ad-hoc
`items.find(i => i.keywords.includes(keyword))` that `get`/`put`/`drop`/
`give`/`look`/`items`/`emote`'s `#` all used to duplicate, and adds two
optional qualifiers on top of a plain keyword: `2.pouch` (ordinal - the
2nd match) and `3*brick` (cardinal - the first 3 matches). Both reduce to
the same question - "are there at least N matches for this keyword, in
this search scope?" - so the resolver finds every match once, in the
same priority order each command already searched in (inventory then
room, etc.), then either indexes into it or takes its front slice.
Plain, unqualified keywords are unchanged: first match, same as before.

**Fail the whole command, not a partial one.** Asking for more than
exists - `2.pouch` with only one around, `3*brick` with only two -
rejects the entire command with `There aren't N things matching "x"
here.`, nothing moved. `put` extends this to a batch capacity check:
`canContainAll` (`modules/containers.js`) weighs the _whole_ batch
cumulatively against a container's budget before moving anything, not
each item against the container's still-empty current state one at a
time - three items that individually fit a container can still
collectively overflow it. `canContain` is now just `canContainAll` for a
single item, so single-item and batch puts share one code path.

**Grouped `"xN"` phrasing for multi-item messages**, not pluralization:
`You pick up a 0.5 lb brick (x3).` Item names already carry their own
article (`a 0.5 lb brick`), which naive pluralization can't handle in
general (irregular nouns) without content opting in per item, and a
cardinal match isn't even guaranteed to be N of the _same_ item -
`3*brick` can pull a mix of different brick weights, all matching
`"brick"`. `formatItemList` groups by name (`a 0.5 lb brick (x2), a 1 lb
brick, and a pouch`) instead, which stays correct either way.

**Scoped to items only.** `@` character targeting (in `emote`, `give`'s
recipient, `whisper`) has no ordinal/cardinal support yet - a separate
decision if it turns out useful, not assumed here.

**One extra wrinkle for `emote`, spelled out because the two look
similar:** an _unqualified_ `#`/`@` that finds nothing still falls back
to `"something"`/`"someone"` and the emote proceeds - a typo in
otherwise-fine freeform text shouldn't nuke the whole thing (existing
behavior, unchanged). A _qualified_ `#` that can't be satisfied aborts
the entire emote instead - nothing broadcasts, same atomic-failure rule
as everywhere else - because that's a specific, deliberate request that
plainly can't be met, not a vague reference worth papering over.

## Fuzzy (substring) keyword matching

`modules/keywordMatch.js`'s `keywordMatches(keywords, token)` is the one
place every item- _and_ character-targeting command now checks whether
what someone typed refers to something: a token matches if it's a
substring of any one of the entity's keywords, not just an exact match -
`get bri pou` finds "a brick" in "a pouch" the same way `get brick pouch`
would. Deliberately no minimum length: even a single character matches
(`get b p`), at the risk of also matching whatever else happens to share
it - predictable over clever, and not a fuzziness threshold worth
inventing before it's actually a problem in play. Composes for free with
the `2.x`/`N*x` item qualifiers above, since those only ever wrap a
keyword string, never caring how it gets matched (`2.bri` ordinal-selects
across every "contains bri" match, same as `2.brick` did before).

Applies everywhere a command already matched by keyword: item lookups
(`modules/itemSearch.js`, so `get`/`put`/`drop`/`give`/`look`/`items`/
`emote`'s `#` all get it automatically) and character lookups (`give`'s
recipient, `whisper`, `kill`, `look`, `emote`'s `@`, and `tell` via
`World.findOnlineCharacterByKeyword` - which used to be an exact, global
full-name match called `getOnlineCharacterByName`; it's now a fuzzy keyword
search across every online character instead, reusing
`getOnlineCharacters()`, and was renamed to match). Every one of those
call sites used to hand-roll its own `char.keywords.includes(...)` (one
of them, `look`'s character fallback, without even lowercasing first -
a latent bug fixed for free by centralizing this); now there's one
function that owns both the substring check and the lowercasing.

Not extended to ordinal/cardinal - `2.bae`/`3*bae` for characters isn't
built, a separate decision if it turns out useful, same as the item
qualifiers' own scoping note above.

## Equipment: named slots, closing the wielded-weapon gap

`modules/equipment.js` is the other Phase 2 item the roadmap named
(alongside stats and containers, both already built) — a character can now
have items equipped into named slots, not just carried loosely in
`inventory`. Deliberately mirrors `containers.js`'s split: the engine only
knows the generic shape and validates (`isEquippable`/`canEquip`), the
calling command does the actual array/map mutation, same division as
`canContainAll` vs. `put.js`.

An item is equippable exactly when its `equip` field (`{ slot }`) is set —
same presence-marks-it convention as `container`. `character.equipment` is
a plain `slot -> Item` map (not an array; a slot holds at most one item),
persisted alongside `inventory` in `toSaveData`/`restoreFrom`, recursing
through `Item.toSaveData`/`fromSaveData` the same way. Slot names are open
strings core never enumerates — same pattern as a stat's `role` tag — with
one blessed exception, same status as `vitality`/`offense`/`defense`:
`modules/combat/index.js` recognizes `weapon` as a slot it cares about,
because combat is the concrete near-term consumer. No other slot is
core-recognized; `head` (see `content/items.json`'s `leather-cap`) exists
purely to prove two independent slots don't interfere with each other, not
because armor mechanics are built.

**`wear <item>` / `wield <item>`** (`modules/commands/wear.js`) are the
same mechanism registered under two verbs, purely because which word reads
naturally depends on the item ("wear a cap", "wield a sword") — there's no
behavioral difference, so both are thin wrappers around one
`makeEquipCommand(verb)` factory rather than duplicated logic. Both only
search the character's own inventory (equipping something across the room
isn't a thing) via `itemSearch.js`'s `resolveItemToken`, so fuzzy/keyword
matching applies the same as `get`/`drop`. A cardinal match (`3*ring`) is
rejected outright — there's no sensible single-slot outcome for equipping
more than one item in the same command, so it fails rather than silently
picking one. An already-occupied slot also fails outright (`canEquip`) —
no auto-swap; `remove` is a separate, explicit step.

**`remove <item>`** (`modules/commands/remove.js`) is the inverse, and
deliberately doesn't route through `resolveItemToken` — equipment is a
slot-keyed map, not an array, so there's no `source` array to splice from.
A plain `keywordMatches` scan across whatever's currently equipped is all
a handful of slots needs (same reasoning as `look.js`'s character-lookup
fallback, which also bypasses `itemSearch.js` for the same shape reason).

**Combat integration:** `modules/combat/index.js`'s attack producer reads
`attacker.equipment?.weapon?.components?.weapon?.damage`, falling back to
the unarmed flat default when nothing's equipped there. A weapon's damage
lives in `components.weapon` — theme data on the item, the same
`components.firearm = { ammo: 6 }`-shaped example ARCHITECTURE.md's
component-model section already used — not a field `equipment.js` or the
producer's shape needs to know about beyond reading it once combat cares.
This closes the gap the Combat section above used to flag explicitly (v1
was unarmed-only because no wielded-weapon concept existed).

**Stat modifiers from equipped gear (built).** `item.components.equipStats
= { modifiers: [{ key, operation, amount }] }` — theme data, same
convention as a weapon's `components.weapon.damage`, not a field
`equipment.js` itself knows about. `wear`/`wield` apply each modifier via
`stats.js`'s existing `setModifier(character, key, tag, operation,
amount)` on equip; `remove` strips them via `removeModifier` using the
same tag. The tag is `equip:<slot>` — one slot only ever holds one item,
so tagging by slot (not item identity) is enough for `remove` to find and
strip exactly what that item applied, however many stats it touched.
`leather-cap` now grants `+2 dexterity` (the `defense`-role stat) as the
real consumer.

**`equipStats` is entirely optional — no `+0` placeholder needed.**
Purely decorative wearables (`fancy-hat`, same `head` slot as
`leather-cap`, an alternative rather than a strict upgrade) just omit the
component; `wear`/`remove` loop over `?? []` and no-op. This was a choice
over requiring an explicit zero-amount modifier per costume: less content
boilerplate, and "no consumer, no data" is the same convention already
used for `container`/`equip` themselves.

Not built: armor/defense mechanics beyond a flat stat bump (no
damage-reduction/absorption concept, just modifying the same `defense`
role combat already reads); slot restrictions by character type/class
(anyone can equip anything with a matching slot).

## Room/world state persistence

Closes the gap the Containers section flagged: dropped/placed room items
used to reset on every restart, since `loadWorldData` was the only source
of room inventory. `worldData.js` is a second small storage adapter next
to `data.js` - same shape (`roomStateExists`/`loadRoomState`/
`saveRoomState`), one JSON file per room under `rooms/`, keyed by the
room's content-authored `key` rather than a player-supplied name, so
there's no path-traversal allowlist concern to replicate from `data.js`.
Only a room's mutable state is saved - `inventory` and the `components`
bag `Room` already carried but nothing wrote to yet - never
name/description/exits, which always come from content.

**Trigger: periodic + graceful-shutdown, not save-on-mutation, for now.**
A room has no single "session end" moment the way a character does; a
chest three players filled an hour ago has no session to end. (Characters
now join rooms in the same checkpoint - see "World checkpoints" below.) `modules/worldPersistence.js`'s `startWorldSaveTicker`
is a scheduler job, same as `combat/regen.js`'s - every 60s, save whatever's
dirty. `server.js` also now handles `SIGINT`/`SIGTERM` to save immediately
on a graceful stop, so a normal dev `Ctrl+C` doesn't lose the last
interval. A hard crash can still lose up to one interval's changes -
accepted for now, same "1-2 real users" reasoning already used elsewhere
in this doc to defer stronger guarantees.

**Dirty-tracked, not whole-world, writes.** `Room` gained a `dirty` flag
and `markDirty()`. Command handlers that mutate a room's inventory -
`drop`, `get` (both the room-floor and from-a-room-floor-container forms),
`put` - call `room.markDirty()` right after, checking each match's
`source` against `room.inventory` where a container could belong to
either the room or the character (see `get.js`/`put.js`). `saveDirtyRooms`
only writes rooms with the flag set, clearing it after - a tick where
nothing changed writes nothing, and a tick where one room changed writes
only that room's file, not a snapshot of the whole world. `give` needed no
changes; its item source is always the giver's own inventory, never a
room.

This is deliberately structured as a stepping stone toward save-on-
mutation, not a dead end: `markDirty()` is already the exact call site a
future switch would reuse - only what happens _after_ `markDirty()` (an
immediate/debounced save vs. a ticker polling the flag) would change, not
the command handlers that call it. Chosen over building save-on-mutation
now because a ticker needed no per-command save-call plumbing beyond the
dirty flag itself, and de-risks the "does the save/restore shape work at
all" question before adding a second concern (save timing/coalescing) on
top of it.

Startup order: `loadWorldData` seeds every room from content as before,
then `loadRoomStates` overlays any saved state on top, replacing the
content-seeded inventory/components for rooms that have a save file. A
room with no save yet (first boot, or a room newly added to content) just
keeps its content default - same "new vs. existing" split character login
already uses.

## World checkpoints: rooms and characters save together

`saveWorld` (`modules/worldPersistence.js`) saves every dirty room _and_
every in-world character in one synchronous pass. Saving them on separate
schedules is how state diverged: a player drops a sword, the room saves
with it, the server restarts before the player's next save, and the sword
now exists in both. Or the reverse, and it's gone. Triggers: the 60s
ticker, any character leaving the world (`disconnectCharacter`), SIGINT/
SIGTERM, and a best-effort save on a fatal error.

- Characters aren't dirty-tracked: their state changes constantly (regen
  alone), and one small file per online player is cheap at this scale.
- `saveCharacter` merges over the existing record to keep the password
  hash, and refuses to write if that record exists but won't parse -
  merging over `{}` would silently lock the account.
- Each file write is atomic (`modules/atomicWrite.js`: temp file + rename),
  so a crash mid-write can't leave truncated JSON. The checkpoint as a
  whole isn't transactional across files - a kill partway through the pass
  can still split it. Accepted at this scale.
- What NPCs carry is in `saveWorld` for the same reason characters are
  (see "NPC belongings").

## Login and passwords

The login conversation (name → password → creation steps, see
"Character creation" below) lives in `modules/login.js`, built per-world by
`createLoginHandler` so tests can drive it against a throwaway World and
save directory instead of `game.js`'s real one.

**Passwords: scrypt, salted, self-describing.** `modules/auth.js` stores
`scrypt$N$r$p$salt$hash`, replacing unsalted SHA-256. Node built-in, so
no dependency. Cost parameters live in the stored string, so they can be
raised later: `verifyPassword` reports `needsRehash` for
weaker-than-current parameters, and login rewrites the hash in place on
the next successful login. (Old SHA-256 hashes were upgraded the same way;
that support is gone now that no saves use them.) Comparisons are constant-time.
`scryptSync` blocks the event loop for tens of ms per login - fine at this
scale, and the command pipeline is synchronous anyway; revisit with async
scrypt if login volume ever makes that noticeable.

**Nothing is written until creation finishes.** The new character's hash
is held in memory (`pendingPasswordHash`) until the last creation step, so a
dropped connection mid-creation leaves no half-made save. Since nothing
reserves the name on disk, two connections can both be creating the same
name; whoever finishes first gets it, and the other is sent back to the
name prompt.

**Three wrong passwords closes the connection** - a cheap brake on scripted
guessing, alongside the 0.5s command gap (see "Input limits" below).

**Passwords are hidden while typed.** `setInputHidden` (`modules/utils.js`)
sends Telnet `IAC WILL ECHO` (the client stops echoing) and `IAC WONT ECHO`
(echo back on). It's the only negotiation the server sends; the client's
replies are dropped by `stripTelnetNegotiation` like everything else. The
login handler syncs it after every step (hidden exactly when the stage is
`password`) rather than toggling at each stage change, so no path can leave
a player typing blind. Raw non-Telnet connections (e.g. netcat) just see
a couple of garbage bytes.

## Character creation

Every game will want its own creation flow (a background, a roll, a
hometown), so after the name and password, creation is a list of
**steps**: core's first (a description, then a short description when
recognition is on), then packs', in game order. A pack adds one with
`pack.registerCreationStep({ key, prompt, answer, needed? })`
(`modules/creation.js`):

- `prompt` is text, or a function of the character (to show a fresh roll).
- `answer(character, input)` sets whatever it decides on the character
  (usually its own component) and returns nothing to move on,
  `{ note }` to say something as it does, or `{ retry }` to ask again: the
  retry text, then the prompt anew.
- `needed(character)` decides whether it's asked, checked as the step comes
  up, so it can depend on earlier answers. **Without it, a step is for new
  characters only. With it, it's asked whenever it says yes, of returning
  characters too**, before they appear. That's how a game that adds a step
  later asks the characters made before it, the way recognition's short
  description is asked of anyone who predates it (that's now just core's
  second step, with a `needed`).

Stats are set up before the steps, so a step can change them (western's
background adds its `backgroundBonus` setting to one stat). A step that
throws is logged and skipped, so a broken pack can't lock everyone out.
Same-key steps clash unless the later one says `{ override: true }`.

**`characterCreated`** `{ character, world }` is emitted once a new
character is complete, just before their first save: for packs that give
rather than ask (starting gear, their own data). It's not emitted for
returning characters.

What's not here yet: going back to change an earlier answer (a new
connection starts over, since nothing's saved until the end), starting
items from content rather than code, and steps that branch into
sub-menus beyond what `retry` and `needed` allow.

## Connections: logging in twice takes over

Logging into a character who's already in the world moves that live
character onto the new socket (`modules/connection.js`) instead of loading
a second copy from disk - two live copies of one character is a
duplication exploit, and the live state is newer than any save anyway. The
old socket is told, closed, and handed a placeholder character so further
input on it is ignored and its close event doesn't disconnect the
character who moved on (`handleDisconnect` checks `character.socket ===
socket`). Same path covers a dropped connection the server hasn't noticed
yet. `server.js` cleans up on `"close"`, not `"end"`, since a connection
that dies with an error may never fire `"end"`.

Leaving the world mid-fight auto-disengages (`disconnectCharacter`); if
that leaves an opponent alone, the session ends for them too and they're
told. A deliberate `quit` is refused mid-fight - linkdeath can't be
prevented, but `quit` shouldn't be a free escape. Combat session ids live
in `components.combat`, so a checkpoint can save one; `getSession` clears a
sessionId that no longer resolves (sessions are in-memory only).

## Error isolation

`modules/guard.js` wraps everything the engine runs on a player's behalf:
command handlers and login (`game.js`, `modules/login.js`), scheduler jobs (combat auto-attack,
regen, the world-save ticker, the game clock), socket handlers, and each per-entity save.
A throw costs that one action - logged, and the player gets a generic
error message - instead of crashing the process. Same reasoning
`events.js` already applied per listener. `uncaughtException`/
`unhandledRejection` are the last resort: best-effort `saveWorld`, then
exit(1) for a supervisor to restart, per Node's guidance that the process
isn't safe to keep running.

That makes anything asynchronous a hazard: one rejected promise nobody
caught (a failed LLM call, say) would restart the server. `guardAsync` is
`guard` for work that finishes later; its promise never rejects, so
anything awaited on the engine's behalf goes through it.

Commands run through `modules/commands/runCommand.js`, for players
(`game.js`'s `handleCommand`, once logged in) and NPCs alike. It needs no
socket: the result goes back to the caller, which shows it to the player
or hands it to the NPC's brain. An optional `allowed` list of command names
limits what a character may run, checked against what the input resolves
to so an abbreviation can't get around it; that's the roadmap's "scoped
tool access" for higher brain tiers. The same path will serve staff
taking over an NPC some day.

## Scheduler and game clock

**One scheduler, no scattered timers.** `modules/scheduler.js` is the
engine's only source of "later": `every(label, ms, fn)` and
`after(label, ms, fn)`, each returning a job with `cancel()`. Regen, the
world-save checkpoint, combat auto-attacks and the session safety timeout
all moved onto it from their own `setInterval`/`setTimeout` calls, and
theme packs schedule things the same way. That gives one place that knows
every recurring thing the game does, one guard per job (a broken
theme-pack job is logged, not fatal), and a single spot for a later
pause or debug listing. `guard.js`'s `guardedInterval` is gone as a result.

**Time only moves when `advance(ms)` is called.** `start()` (from
`game.js`) calls it every 250ms with the real elapsed time. Within one
`advance`, due jobs run in due-time order (ties: the order they were
added), so the pulse rate limits lateness but never ordering. Tests call
`advance` directly instead of mocking Node's timers. A single wake-up
advances at most 1s, so after a stall (laptop sleep, debugger) jobs pick up
where they left off instead of firing every missed run in a burst; time
never moves backwards if the system clock does.

Scheduler time means "how long the engine has been running". It is not
the in-game time of day.

**The game clock is derived from the wall clock, not counted.**
`modules/gameClock.js`: game time = (real time since a fixed epoch) ×
`speed`. So it needs no saving, keeps moving while the server is down,
and is the same for everyone (players can say "meet at dusk" outside the
game). Changing `speed` later makes the clock jump to a new time, which is
accepted: it's a rare content decision, not a runtime event.

**The engine owns the mechanism; content owns the meaning.** Core has a
24-hour day, a day count from 1, and named phases. `content/time.json`
holds the theme decisions: `speed` (4 by default, so a game day is six real
hours), which phases exist, when they start, and an optional `message`
told to everyone online when one begins. Before the day's first phase
starts, the last one carries over (night runs past midnight). Calendars
(months, years, seasons, holidays) are left to themes, built from the day
number and these events:

- `hourChange` `{ time, world }`: every new game hour.
- `phaseChange` `{ from, to, time, world }`: when that hour starts a new phase.

`time` is a deliberately plain core command: a 12-hour clock and the phase
("It is 7:15pm (dusk)."). It leaves out the day count, which means nothing
to players without a calendar around it; dates are a theme's to present. A
theme that wants its own phrasing will need to replace it, which
waits on pack composition in Phase 4, since the registry refuses
duplicate verbs.

Phase messages skip people in indoor rooms (see "Zones" below).

**Testing a time of day** without waiting for it: `MUD_START_TIME` sets
the game time at startup (`"13:30"`, `"9"`, or a phase name like `dusk`)
and `MUD_TIME_SPEED` replaces the pack's speed, both applied by
`overrideClock` and announced in the console. A start time keeps the day
count and moves only the hour, so NPC memories in saves aren't thrown
days out; then the clock runs on as usual. A speed alone keeps the
current time and runs faster from there: at 120, nightfall comes in
seconds and the groundskeeper can be watched walking off to bed. Playtest
scenes set them with `"time"`/`"timeSpeed"` or `--time=`/`--speed=`. Meant
for testing: against real saves, a shifted clock makes NPC memories look
newer or older than they are.

## Zones

A zone is a named group of rooms, one folder each:

```
content/zones/<zone>/zone.json    { "name", "description", "indoors" }
content/zones/<zone>/rooms.json   the zone's rooms, same shape as before
```

Items stay in the shared `content/items.json` for now; nothing yet needs
zone-local items.

**Room ids are namespaced: `<zone>/<room key>`** (`start/narrow-hallway`).
Two zones can both have a `gate`, and Phase 4 packs get a namespace for
free. In content, an exit to a bare key stays in its own zone and a
`zone/key` exit crosses over. Zone and room keys are limited to lowercase
letters, digits, and dashes, since they become save paths:
`rooms/<zone>/<key>.json`. (Packs later added a third level in front:
see "Packs" below.)

**Indoors.** Places are outdoors unless flagged `"indoors": true`, so a
missing flag and a false one mean the same thing (the usual MUD
convention of flagging the exceptions). The flag on a zone sets the
default for its rooms; a room's own flag overrides it either way, e.g.
`"indoors": false` for a courtyard inside an indoor zone. The only thing
reading it so far is the game clock: phase messages ("Darkness
settles...") skip people in indoor rooms. Weather would use it the same way.

**Events only, no output.** Moving into another zone emits `zoneLeave`
`{ character, zone, to, world }` and `zoneEnter` `{ character, zone, from,
world }` (zones as `{ key, name, description, indoors }`), nested inside
the room events: leaveRoom, zoneLeave, the move, zoneEnter, enterRoom.
Core prints nothing for them. Unlike arriving in a room, crossing into a
zone has no natural message, and anything shown would be theme content
(ambient text, music, a regional effect). Like the room events, they fire
on movement only, not on login or logout.

**No zone name shown to players**, in `look` or anywhere else, and no
`where` command yet. Players learn where they are in character. A future
`where` is likely, but opt-in, for people who want to be found.

**Pre-zone saves** (bare room keys) were migrated by code at login and
startup; that code is gone now that no saves predate zones.

Not built yet: zone-wide messaging (e.g. a theme's weather broadcast) and
per-zone resets or respawns. Add them when a theme needs one; the zone
lookup on each room is already there.

## NPCs (Tier 0)

The first rung of the roadmap's NPC brain tiers: non-combat NPCs that
wander and add ambient flavor, driven by weighted-random behavior tags.

**An NPC is a `Character`** (`modules/Npc.js`, `isNpc: true`) living in
`room.characters` like anyone else, so `look`, `emote @target`, `whisper`
and movement messages work on them unchanged, and room broadcasts already
skip them (no socket). The places that assumed every character is a
player now check `isNpc`:

- **Saving:** `saveCharacters` skips them.
- **Login:** `findInWorldCharacter` skips them, so a new player named
  "Marla" doesn't take over the NPC Marla.
- **`kill`:** refused ("You can't attack Marla."). Core NPCs are
  non-combat. A theme that wants hostile NPCs needs a flag for it later.
- **`give`:** refused ("Marla doesn't take it.") unless the NPC's content
  says it `accepts` things; see "NPC belongings" below.

**Content.** Each zone has an optional `npcs.json` of templates (`key`,
`name`, optional `keywords` and `description`, `behaviors`). A room's
`"npcs": ["cat", "woods/owl"]` spawns one NPC per entry, with the same
bare-key-or-`zone/key` rule as exits. `name` is written as it reads
mid-sentence ("an old groundskeeper"); `writeToSocket` already capitalizes
the first letter of every line. Keywords default to the name's words
minus articles.

**Not saved: NPCs respawn in their home rooms every boot.** Only what
they know (see "Knowledge" below) and what they carry (see "NPC
belongings") is kept.

**Behaviors are a registry** (`modules/npcs/behaviors.js`,
`registerBehavior(name, run)`), like commands. Core registers four
(`modules/npcs/index.js`); themes add their own without touching core.
Every 10 seconds each NPC gets a pulse: its behaviors are tried in random
order, each firing with its `chance`, and the first that actually does
something ends the pulse. So an NPC does at most one thing per pulse, and
a chance of 0.1 is about once every 10 pulses. Each pulse is guarded, so a
broken theme behavior is logged rather than fatal. Unknown behavior names
are warned about at load and ignored. A behavior can register a
`validate` for its settings, run at load for the NPC and each routine
post (a bad setting fails at startup), and `collects` (true, or a
function of its settings) if it can leave the NPC carrying things, so the
loader applies "one of each" (see "NPC belongings").

- **Any behavior can have a `when`** (see "Conditions"), checked before
  its chance and at load like any other: `"when": { "carrying": "bone" }`
  with a chance of 0.2 is "while it has a bone, one pulse in five". When
  it doesn't hold, the behavior is skipped and the pulse goes on to the
  others.
- **Labels: `name:label`** lists one behavior more than once with its own
  settings (`act:gnaw`, `act:release`; two `ambient` sets).

- `wander` `{ chance, leaveZone? }`: steps through a random exit, staying
  in its current zone unless `leaveZone` is true. It reuses the player
  movement code, so people see it leave and arrive, and the
  room/zone events fire with the NPC as `character` (listeners can check
  `isNpc`).
- `ambient` `{ chance, says?, emotes? }`: one random line to the room,
  either spoken (`An old groundskeeper says, "..."`) or an emote
  (`An old groundskeeper hums.`). Only fires when a player is there.
- `scavenge` `{ chance, keywords }`: picks up one thing lying in the room
  that has one of `keywords` exactly (case aside), so "rat" doesn't find
  the rations: a sweeper's "litter", a dog's "bone". Never from a person
  or a container, and only while it can see. It's a real `get` through
  `runCommand`, so the room sees it (noticing and all), and the item is
  named by `itemSearch.js`'s `itemTokenFor` (`2.bone` when needed). What
  it collects it keeps (see "NPC belongings"); nothing disposes of it yet.
  The western dog scavenges bones; there's one on the trail.
- `act` `{ chance, does }`: typed lines the NPC runs in order through
  `runCommand`, as a player would type them, so they're checked like a
  player's and the room sees them (`#bone` in an emote names the item).
  Only `say`, `emote`, `get`, `drop`, `put`, `wear` and `remove`, checked
  at load. A line that moves nothing (a `drop` of what it doesn't have)
  stops the rest, so it never emotes about what it didn't manage. It
  counts as collecting only if a line is a `get`. The western dog gnaws
  its bone, and sometimes drops it (and may scavenge it again):

    ```json
    "act:release": { "chance": 0.15, "when": { "carrying": "bone" },
                     "does": ["emote gnaws briefly on #bone before releasing it.", "drop bone"] }
    ```

    A pipe smoker would be `"when": { "wearing": "pouch", "not": { "carrying": "pipe" } }`
    to `get pipe pouch`, another to puff while carrying it, and a bedtime
    routine post with a chance of 1 to `put pipe pouch`.

**Display.** NPCs show in `look` and on entering a room the same way
players do: a line each, with their presence (see "Presence" below).

Tier 1 routines and Tier 2 dialogue are below.

### NPC belongings

**Only the owner decides an item leaves their inventory.** Nobody,
player or NPC, takes something from someone else (that would be a
`steal`, which doesn't exist). So an NPC gets things two ways: someone
hands them over with `give`, or it picks them up from the room (a higher
tier's `get`, see "NPC actions", or the `scavenge` behavior, limited to
certain items).

- **`"accepts": true`** in content lets players `give` an NPC things.
  Without it, it refuses, as before.
- **`"carries": ["key", "pack/key"]`** is what it starts with, written
  like a room's `items` (stackables stack).
- **It reacts** if it noticed the give (`dialogue.js`'s `hearGiven`): its
  `givenReply` (an answer like `toldReply`, default a nod), shown with the
  give in one block. One marked `"escalate": true` goes to a higher tier,
  told what it was just given (and, like any escalation, what it's
  carrying); what that tier says is remembered as said "when they gave
  you" something (see "Knowledge: what it said"). Slipped in unnoticed
  (sneaking, or while it can't see), it just has it. At a routine post
  with its own dialogue, that post's `unknownTopic` answers, as for
  anything said to it, or with none, a plain "accepts a sealed letter."
  Topics aren't looked up: nothing was said.
- **The reaction goes with the give.** Whoever missed a quiet give
  misses the reaction too, which comes a moment later like any answer
  (a thank-you would give it away), and so do NPCs following the
  conversation. Someone who missed it only because they can't see still
  hears it. For anyone who caught the giver sneaking, the "trying to avoid
  notice" note is on the give.
- **Saved** (`modules/npcs/belongings.js`), once what it carries has
  changed from what it was loaded with, as
  `saves/<game>/npcs/<id>.items.json` beside its knowledge. From then on
  the save replaces `carries`, even if the content changes; deleting the
  file goes back to `carries`. It's saved in the world checkpoint just
  before characters, so a server stopped in between leaves a handed-over
  item in both saves rather than neither. Nothing has to mark belongings
  as changed: each checkpoint compares them with what was last loaded or
  saved. A file that's there but unreadable is never saved over (like a
  player's): a warning at startup, the NPC starts with `carries`, and
  nothing it gets is kept until someone fixes or removes the file.
- **One of each.** Saves are per NPC id, so the loader refuses to spawn
  an NPC that accepts or carries items in more than one place. For now,
  each place gets a near-identical NPC of its own ("a robust guard", "a
  hale guard"). Several janitors or cats will need saves per spawn
  instead, something like an id for each listing.

### NPC actions

A higher tier can have an NPC do something, not just say it
(`modules/npcs/actions.js`): ROADMAP's "tool access scoped per NPC" and
"no unmediated AI actions".

- **Content lists the verbs:** `"actions": ["give", "get", "drop"]`, any
  of those three and nothing else (checked at load). None by default. An
  NPC with `get` can end up carrying things, so it's one of each too (see
  above).
- **Each stays clear of other people's things:** `give` only what it
  carries, only to whoever it's answering; `get` only what's lying in the
  room (one token, so not from a container, and never from a person);
  `drop` only what it carries.
- **One field in the answer, not tool calls.** For an NPC with actions,
  the answer's schema gains `action: { verb, item }`, `verb` an enum of
  `"none"` plus that NPC's verbs, so it stays one API call. The context
  lists the verbs, what it carries and what's lying here (if it can see),
  each with a word that finds it (`[pen]`, `[2.key]` for the second key).
- **Run as a typed command** (`give pen alice`) through `runCommand` with
  `allowed` set to its verbs, after its words are shown: the same checks,
  messages and noticing as a player's. A token that isn't one, someone it
  can't name, an item it doesn't have: nothing happens. Since its words
  come first and the action might fail, the prompt asks it not to speak
  as if it's done.
- **Remembered:** what came of it ("You give a pen to Alice.") is kept
  with what it said, and shown to later AI calls as "Then you did".
- **Scripted NPCs** pick things up with the `scavenge` behavior instead
  (see "NPCs (Tier 0)").

## NPC routines (Tier 1)

An NPC template can add a `routine`: daily posts, each starting at a game
hour or a time-of-day phase, with an optional set of behaviors for while
it's there.

```json
"routine": [
  { "from": "dawn", "at": "courtyard" },
  { "from": "night", "at": "start/storage-room",
    "behaviors": { "ambient": { "chance": 0.1, "emotes": ["snores softly."] } } }
]
```

- **Which post:** the latest entry started by the current hour. Before
  the day's first one, the last carries over (the same rule as phases).
  `from` is a whole hour (0-23) or a phase name from `content/time.json`.
- **Getting there:** away from its post, the NPC spends each pulse walking
  one room toward it by the shortest path (breadth-first over exits,
  `modules/npcs/routine.js`). So people see it leave and arrive like any
  other move, and the room/zone events fire. Paths can cross zones; the
  `wander` zone limit doesn't apply to routines.
- **At the post:** the entry's `behaviors` replace the NPC's usual ones
  while it's there, or the usual ones run if the entry lists none. A
  usual `wander` will pull it off its post, and the routine walks it back
  on a later pulse. Give the post its own behaviors when that isn't
  wanted.
- **At startup** routine NPCs are put straight at their current post,
  silently, so a server that boots at night doesn't have everyone
  visibly trooping off to bed.
- **Fallback:** with no way to the post (a missing room, a severed exit,
  or only non-cardinal exits, which movement doesn't support yet), the
  NPC stays put and runs its usual behaviors, and a warning is logged
  once per post.
- **Validation:** `at` resolves like exits (a bare key means the NPC's own
  zone). An entry with a missing room or a bad `from` is dropped at load
  with a warning, and the rest of the routine still runs. Unknown phase
  names are warned about when NPC behaviors start, since time settings
  load separately from content.

This covers the roadmap's "authored schedule per job" and the "blocked
path" fallback. Fallbacks for missing items or NPCs wait until NPCs can
use items or interact with each other.

## Dialogue (Tier 2): `ask`

The first slice of Phase 5: `ask <someone> about <topic>` ("about" is
optional), a core verb (`modules/commands/ask.js`). The room sees the
question. Asking a player is just that: they answer in their own words
with `say`. An NPC answers from topics written in its content
(`modules/npcs/dialogue.js`):

```json
"topics": [
    { "keywords": ["card game", "cards"], "emote": "jerks his chin at the corner table.",
      "says": "Game starts when there's enough fools to play it." },
    { "keywords": ["town", "dry creek"], "says": "Dry Creek. Creek's been dry since before I came." }
],
"unknownTopic": { "emote": "keeps polishing the glass." }
```

- **Matching:** a topic answers when one of its keywords appears as whole
  words in the question, ignoring case and punctuation ("the card game
  tonight?" matches `card game`; "townsfolk" doesn't match `town`). The
  first matching topic wins, so specific topics go before broad ones.
- **Answers** are an emote, a spoken line, or both (emote first), shown to
  the asker and the room each from their own view (see "Naming"). No
  match: the NPC's `unknownTopic`, else "doesn't seem to know anything
  about that."
- **In turn, a moment later** (`modules/npcs/answerQueue.js`). The
  question shows at once, the answer 1-2.5 seconds (a little random)
  after the NPC turns to it. Every NPC answer works this way: topics,
  sightings, hearsay, refusals, the nod after `sayto`, the reaction to
  `give`. An instant answer would give the scripted tier away, since a
  higher tier's takes seconds; one that took longer than the moment
  shows as soon as it's ready, with no extra wait. Each NPC answers one
  thing at a time, in the order asked, so several questions in a row get
  their answers in order, each with its own moment. At most
  `MAX_WAITING` (3) wait at once, counting the one being answered; past
  that the NPC pauses to think (see "Switchboard"), and the asker is told
  to try again. A question whose asker or NPC has left by its turn is
  skipped before any work is done, so a higher tier isn't asked for
  nobody.
- **Routine posts** can give their own `topics`/`unknownTopic`, which
  replace the NPC's while they're at that post, the same way a post's
  behaviors do. The groundskeeper asleep in the storeroom only snores.
- **Checked at startup:** a malformed topic (no keywords, no line) fails
  the load with the NPC's id, rather than when someone happens to ask.

- **Conditions:** a topic can have a `when` (see "Conditions"), and only
  answers while it holds; the first matching topic that holds wins. The
  prospector's whiskey is "medicinal" before the afternoon and "just the
  one" after.
- **Escalation:** a topic or `unknownTopic` marked `"escalate": true`
  should go to a higher brain tier when there is one (see "Switchboard").

Topics don't remember anything themselves: same question, same answer
under the same conditions. What an NPC has seen is the knowledge store's
job, below.

## Knowledge: sightings

The second slice of Phase 5, and the start of the roadmap's knowledge
store (`modules/npcs/knowledge.js`). An NPC with `"sightings": true` in its
content notices who comes and goes in the room it's in, and answers `ask`
about them:

```
You ask a mustachioed bartender about the bearded man.
A mustachioed bartender says, "A bearded man? Came in from the south a little while ago, headed west."
```

- **What's noticed:** someone arriving (and from where), leaving (and
  which way), or logging in or out; and, when the NPC itself walks into a
  room, who's already there. Only while the NPC can see (see "Senses"):
  the groundskeeper asleep in the storeroom notices no one. Opt-in, so the dog doesn't report on
  passers-by; the bartender and groundskeeper have it.
- **Who's who:** sightings are filed by identity (a player's real name, an
  NPC's template id) but remembered as the NPC saw them: by short
  description under recognition, since NPCs don't learn names yet. The
  asker can name someone by the words the NPC knows them by ("the bearded
  man", or just "bearded"), or by a name the asker gave them with
  `remember`. Every word of the question has to fit; the latest match wins.
- **Changed looks:** if the NPC sees someone's look change (they pass by
  again looking different, or use `shortdesc` right there), the earlier
  looks still match for the rest of the day, and the answer says how they
  look now: "A wiry lad? Looks more like a lanky adolescent now. Headed
  west." A change the NPC never saw doesn't count, so a new look works as
  a disguise against people asking by description, not against someone
  who knows your name.
- **How long:** one sighting per person per NPC, the latest, forgotten
  after a game day. Answers say "just now", "a little while ago", "earlier
  today" or "yesterday", and "right there" if they still are.
- **Where it sits in `ask`:** a topic that is the whole question first
  (the groundskeeper's line about the cat beats his sighting of it), then
  a person, then a topic word anywhere in the question (so a stranger
  described as "a whiskey-soaked drifter" is asked about as a person). A
  routine post with its own dialogue replaces sightings too: the sleeping
  groundskeeper only snores.
- **Saved** under `saves/<game>/npcs/<npc id>.json` in the world
  checkpoint, only when something changed, and loaded at startup minus
  anything already too old.

**Shared freely, unless the NPC is discreet.** Anyone can ask most NPCs
about anyone. Ways around it so far: sneaking past unnoticed (see
"Noticing"), and NPCs with `discretion` (see "Relationships and
discretion"), who share only with people they know and like, or about
people they don't. Still to come: bribes, and NPCs forgetful by nature.

Not built yet: answers use one generic voice (an NPC's own phrasing would
be content). NPCs being told things is below.

## Knowledge: hearsay

The other half of the knowledge store: an NPC with `"hearsay": true`
remembers what's said straight to it and repeats it when asked. Speaking
to one person out loud is a new core verb, `sayto <someone> <message>`
(`modules/commands/sayto.js`): the room hears it and sees who it was for.

```
You say to a mustachioed bartender, "The stage is running late."
A mustachioed bartender nods without looking up from the glass.
...
You ask a mustachioed bartender about the stage.
A mustachioed bartender says, "A bearded man told me a little while ago: 'The stage is running late.'"
```

- **Only what's said to them.** Not talk they happen to be near, and not
  whispers: something said in confidence shouldn't go to anyone who asks.
  Overhearing could be a separate opt-in trait later.
- **Only if it can hear** right now (see "Senses"): asleep, the
  groundskeeper takes nothing in.
- **Reaction:** `sayto` gets the same topics as `ask` (`hearTold` calls
  `answerFor` with `kind: "say"`), so a statement can bring up what a
  question would: "sayto keeper I found a brass key" finds the key topic,
  escalating if it does. Only topics: what the NPC has seen and heard is
  for `ask`. With no topic, the NPC's `toldReply` (an emote and/or line,
  checked at startup like topics), else a nod, but only from an NPC that
  talks at all (topics, an `unknownTopic`, a `toldReply` or hearsay); a
  dog doesn't nod along. A `toldReply` marked `"escalate": true` makes
  the NPC conversational, which is how content picks the NPCs worth a
  conversation: a higher tier answers everything said to it, and a topic
  it mentions is only the usual answer (and the fallback). Without that,
  stray keywords in statements cut in with canned lines: "I found it in
  the storeroom" got the storeroom topic, and "Do you want to keep it?"
  the groundskeeper's "you" topic. `ask` still answers topics as written. At a routine post with its own
  dialogue, the post's topics, and its `unknownTopic` instead of the
  `toldReply`: the sleeping groundskeeper snores on. An NPC that can't
  hear doesn't react. The answer arrives a moment later, as for `ask`
  (`answerInTurn`, shared by both); a higher tier is told it was said
  ("They say to you: ..."), and is remembered as said.
- **Recall:** every word of the question has to be in what was said; the
  latest such thing wins. It's quoted with who said it, as the NPC saw
  them, and when ("You told me" for the asker's own words). In `ask` it
  comes after a whole-question topic and a person, before a topic word
  anywhere in the question.
- **Limits:** forgotten after a game day like sightings; the first 300
  characters of a long speech; 30 things at once, the least notable (then
  oldest) going first.
- **Saved** in the same file as sightings.

Each entry records its kind, who said it, the text, a `notability` and
when, so the store can later be condensed rather than simply expire: a
day's memories summarized into what mattered to that NPC, days into
weeks, so two NPCs who heard the same thing remember it differently
depending on what else happened to them. Being told something directly
is the most notable thing an NPC keeps today.

Shared freely, as with sightings, by the NPCs that have it (unless
they're discreet, which applies to hearsay by who said it): the
groundskeeper, and the red-nosed prospector propping up the Silver Spur's
bar, who's too far gone to care whose secret it was. The bartender keeps
his word ("I don't repeat what I hear"): he notices who comes and goes,
but hearsay is off for him.

## Knowledge: what it said

An NPC remembers the answers a higher tier gave for it (see "Claude tier"),
so it can keep its story straight from one conversation to the next, or
change it on purpose: to the same person, to someone else, or the next day.

- **Only a higher tier's answers, once heard.** `ask` calls
  `rememberSaid` when it delivers an answer marked as the higher tier's
  (see "Switchboard"). A scripted answer is the NPC's usual one and needs
  no remembering. One that's dropped because the asker or NPC left was
  never said.
- **Each entry:** who it was said to (as the NPC saw them), what they
  asked, the emote and line, `drewOn` (below), a `notability` and when,
  like hearsay, for the day the store is condensed. Saying it counts as
  meeting the asker for familiarity.
- **Context, never fact.** Only a higher tier reads it back, as "what you
  have said lately when asked (for context; not a script to repeat)".
  Scripted tiers don't repeat it, and nothing treats it as true: a
  player's question shaped the model's words, so one talking an NPC into
  a false story can't make it the NPC's scripted answer for everyone
  after. The system prompt asks for consistency unless the NPC would tell
  it differently (more or less trust, second thoughts).
- **Shown to anyone the NPC would share with.** Something said to one
  person can come up with the next, so a discreet NPC needs care: an
  answer could repeat anything in the context it was given. So each entry
  keeps `drewOn`, the subject keys of everyone that context told the tier
  about (the asker, and the people in its sightings, hearsay and earlier
  answers). It's shown to a later asker only if the NPC would share about
  the person it was said to and about everyone in `drewOn`; otherwise it's
  counted as held back. Strict on purpose: a bartender who chatted with a
  regular about the room keeps that whole conversation from a stranger.
- **Limits:** forgotten after a game day; each line capped at 400
  characters and the question at 300; 30 at once, least notable (then
  oldest) going first. Kept apart from hearsay so neither crowds out the
  other.
- **Saved** in the same file as sightings and hearsay. Any NPC with a
  topic marked to escalate (its own or at a routine post) now keeps a
  store, not only those with `sightings` or `hearsay`.

## Senses

What a character can perceive right now (`modules/senses.js`, core, for
players and NPCs alike). Each sense is named and on unless something
switches it off: the character's own `senses` (an NPC's content, like a
blind beggar's), under _layers_ for what's going on with them now, each
overriding per sense. An NPC's routine post is a layer (registered by
`modules/npcs/routine.js`): while it's at the post, the post's `senses`
count.

```json
{ "from": "night", "at": "start/storage-room", "senses": { "sight": false, "hearing": false } }
```

- **Known senses:** `sight`, `hearing`, `smell`. Anything else, or a
  non-boolean, fails at startup with the NPC's id.
- **Who needs what:** sightings need sight, hearsay needs hearing.
  `canSense(character, sense)` is the one check.
- **Players** have senses too (`character.senses`, all on), but nothing
  checks them yet: room messages reach everyone. Sleeping is the obvious
  first use: a `registerSenseLayer` for "asleep", plus messages saying
  which sense they reach (speech hearing, movement sight), so a sleeper
  misses what they should.
- **Smell** has nothing using it yet. It's there so content can already
  say a sleeper still smells smoke, and so scents and perfumes later only
  need to check it.

**Emotes and the senses.** On an RP server speech often comes inside an
emote (`emote clutches her pearls. "Well, I never!"`), so an emote isn't
all sight. `emote.js`'s `emoteParts` splits it: double-quoted text
(straight or curly; an unclosed quote runs to the end) is said, the rest
is done. Only what the player typed is scanned; a name resolved from `@`
or `#` is kept whole even if content put quotes in it. The `speech`
event carries the split per viewer (`parts`).
`perceivedEmote(parts, { sees, hears })` gives what someone with only one
of the two gets: seeing keeps the action, each run of speech becoming an
`{ unheard: true }` part (shown as "(says something you can't hear)",
outside any player-quoted text, so a player can't fake it); hearing keeps
only the quotes, with "…" only where something happened between them,
flagged as from someone unseen. NPC conversation records use it now; anything else that
shows an emote to someone who might not see or hear (players, once their
senses are checked) should use it too, rather than treating an emote as
one sight-only string. Everything outside quotes counts as seen, sounds
included ("heavy boots echoing"): working out which actions make noise
isn't attempted.

Booleans for now. Partial senses could replace a boolean with a number
later without changing content that says `false`: dim hearing that only
a shout gets through, or a sleeper catching scraps of talk with words
missing; poor sight at night.

## Noticing

Whether the people around someone notice what they're doing
(`modules/notice.js`). Core asks; a pack decides. For each action others
would see, core asks the game's notice rule how each observer took it:

- **noticed:** the usual message.
- **suspicious:** the message plus a note ("They appear to be trying to
  avoid notice.").
- **unnoticed:** nothing, and an NPC remembers nothing.

The actions: arriving and leaving (`movePlayer`), and the item verbs
`get`, `give`, `drop`, `put`, `wear`/`wield` and `remove`, which now all
tell the room what was done (only `give` and `drop` used to). The recipient
of `give` is an observer like anyone else, so something can be planted on
them unnoticed.

- **One rule per game,** like the check resolver: `registerNoticeRule(fn,
{ note })`, and `{ override: true }` to replace another pack's. It's
  called once per action with every observer who can see, so one roll
  about the actor ("sneaking this time?") applies to all of them.
- **No rule, no change:** everyone who can see notices everything.
- **Can't see, can't notice** (see "Senses"), whatever the rule says.
- **NPC sightings** use the same answers as the messages: an NPC that
  didn't notice someone leaves no sighting, and one that caught them at
  it says so ("Seemed to be trying not to be noticed, too.").
- **The actor is never told** who noticed. You always think you're being
  sneaky, and others decide in character whether to let on.
- **Messages use `tellRoomNoticing(room, actor, action, render)`** in
  place of `tellRoom` for anything someone might do quietly.

## Stealth (pack)

`packs/stealth`, in both games. Supplies the notice rule, a `sneak`
toggle, and a prompt status.

- **`sneak`** (or `sneak on` / `sneak off`) stays on until turned off,
  through moves, talk and logins. It's kept in `components.stealth`, so a
  dropped connection mid-scene doesn't quietly end it, and the prompt
  shows `[sneaking] > ` as a reminder.
- **The odds,** per observer who can see: half the time they miss it, a
  quarter they see it as usual, a quarter they catch the sneaker trying.
  These are the pack's settings (`unnoticed`, `suspicious`), so a game
  can change them (see "Packs").
- **NPCs sneak from content:** `"components": { "stealth": { "sneaking":
true } }` for a thief, or `{ "sneakChance": 0.3 }` for some of the time
  (the starter cat). NPC content's `components` is new: data for packs,
  keyed by pack.
- **Other formulas:** a game wanting dexterity, gear or skill registers its
  own rule with `{ override: true }`, reusing `isSneaking`.

Not built: `hide` (staying hidden in a room, not just moving quietly),
and senses for players (a sleeping player still sees everything).

**Prompt statuses** (`modules/promptStatus.js`): packs register short
statuses with `pack.registerPromptStatus(character => ...)`, shown as
`[a, b] > ` for logged-in players. A first step toward a prompt players
can customize (hp, room name, time of day).

## Relationships and discretion

How well an NPC knows someone and how it feels about them
(`modules/npcs/relationships.js`), kept in the knowledge store for good
rather than forgotten after a day, and saved with it.

- **Familiarity:** the number of different game days the NPC has seen
  someone or been told something by them, with first and last seen.
  Filed by identity like sightings, so for now it sees through a new look.
- **Sentiment:** a number from -10 to 10, 0 to start, changed with a
  reason by `adjustSentiment(npc, who, delta, reason, { oncePerDay })`.
  The latest 20 changes and their reasons are kept, for the day the store
  is summarized. Sources so far, both in packs: starting a fight in front
  of an NPC (combat, -2), tipping your hat to one (western, +1, once a
  day). `seesAndRemembers(npc)` says whether an NPC would notice.
- **Conditions:** `familiar` (a number of days, or `{ min, max, of }`) and
  `sentiment` (`{ min, max, of }`), about the asker unless `"of":
"subject"`, the person being asked about.

**Discretion** is an NPC's rule for passing on what it knows (sightings,
and hearsay by who said it):

```json
"discretion": {
    "sharesWhen": [
        { "familiar": 3, "sentiment": { "min": 1 } },
        { "sentiment": { "of": "subject", "max": -2 } }
    ],
    "refusal": { "emote": "keeps polishing the same glass.", "says": "Couldn't say, friend." }
}
```

- `sharesWhen` is a `when` or a list where any one will do; none means
  never. The Silver Spur's bartender shares with regulars he likes, and
  about anyone who's made trouble in his bar.
- **The refusal is a clue:** "won't say" looks different from "doesn't know"
  (the topic fallback), so players learn he knows something and can work
  for it in character.
- **Your own business is always yours:** asking about yourself, or about
  something you said, is answered.
- Topics can use the same conditions: the bartender knows a regular's
  "usual".

Not built: bribery and purchases as sentiment sources (waiting on
currency), intimidation (a check through `resolveCheck`, in a pack), and
roles like an investigator (a pack condition, once players have tags).

## Conditions

Named checks that content puts in a `when` (`modules/conditions.js`). A
`when` is an object of condition name to value and holds when all of them
do:

```json
{ "keywords": ["whiskey"], "when": { "phase": ["dawn", "day", "high-noon"] }, "says": "This early? It's medicinal." }
```

- **Core registers `phase`** (a phase name or a list); `carrying` and
  `wearing` (the NPC has something with that whole keyword, or any of a
  list, in hand or in an equipment slot; a pipe inside a pouch isn't in
  hand); and `not`, holding when the `when` it's given doesn't
  (`"not": { "carrying": "pipe" }`). Packs add their own
  with `pack.registerCondition(name, { test, validate })`: `test(value,
context)` decides, with `context` holding the NPC, the asker, the room
  and the game time; `validate(value)` says what's wrong with a value as
  written.
- **Checked at startup:** an unknown condition name or a bad value fails
  the load with where it was. Packs register before content loads, so
  their conditions count.
- **Used by** topics and behaviors (routine posts' behaviors included).
  Routine posts themselves, senses and anything else that wants "only
  while ..." can take a `when` the same way.

## Switchboard

The roadmap's dispatcher between brain tiers (`modules/npcs/switchboard.js`),
with only scripted tiers for now. The trigger is content: a topic (or
`unknownTopic`) marked `"escalate": true` deserves more nuance than a canned
line, and its own lines are the fallback.

```json
{ "keywords": ["key", "keys"], "escalate": true, "says": "Lost a key once. Never did find what it opened." }
```

- **Without a higher tier**, the fallback always answers and players see
  no difference. The groundskeeper's lost key is marked as a first
  example.
- **A higher tier plugs in** with `setHigherTier(handler)` (the Claude
  tier, below, when there's a key). The handler gets
  `{ npc, asked, fallback, context, view }`: the context has the asker,
  room and time, and `view` is what the NPC knows and would share with
  this asker (see "Brain context" below). It returns an answer, or null
  to fall back: over budget, unavailable, nothing to add. So an escalated
  question always gets an answer.
- **Answered in turn.** A higher tier can take seconds, so an escalated
  question routes to `{ pending }`, a function that asks the tier and
  returns a promise of the answer. It's called when the NPC gets to the
  question in its queue (see "Dialogue": one at a time, in order), so the
  tier sees the NPC's answers to anything asked before, and a question
  nobody is left to hear is never sent. The conversation it's shown (see
  "Brain context") is as it stood when the question was asked
  (`conversation.js`'s `talkMark`), plus the NPC's own answers since: not
  the question itself, nor anything asked after it. The promise never
  rejects: a throw, a rejection, a reply that isn't a says/emote answer,
  or no reply within `ESCALATION_TIMEOUT_MS` (10s, from when the tier is
  asked) all give the fallback. Only `says`, `emote` and an `action` (see
  "NPC actions") come through from the higher tier, marked
  `higherTier: { drewOn }` so the NPC remembers saying it once it's shown
  (see "Knowledge: what it said"); the fallback isn't marked.
- **A short queue.** A player spamming `ask` can stack up at most
  `MAX_WAITING` questions, and the Claude tier's per-player wait still
  applies to each, so the calls stay few.
- **"Not yet" isn't "don't know".** A tier can return `NOT_YET`, or
  `notYet(ms)` when it knows how long: it would answer, just not this
  moment (the Claude tier's per-player wait). Then, and when too many
  questions are waiting already, it shows its content's `thinking` (an emote
  and/or line, checked like `toldReply`), else `DEFAULT_THINKING` ("pauses,
  thinking it over.", no voice of its own). Its scripted line
  mid-conversation read like forgetting. It isn't remembered as something
  said.
- **The asker is told to ask again,** since the pause alone reads as if
  the answer will come by itself. The pause is marked `retry: { inMs }`,
  and `answerLines` adds, for the asker only, a dark cyan out-of-character
  note: "(OOC: they can't answer that just yet. Try again in 12
  seconds.)". The seconds are exact for the per-player wait; with a full
  queue, nobody knows, so "in a few seconds".
- **The roadmap's other triggers** are conditions on the same topic: who's
  asking (a pack's `askerTagged`, say) or quest state go in its `when`.
- **What's routed:** scripted topics. Sightings and hearsay answer from
  the knowledge store directly; they're already the "cheap tier can answer
  this" case.

## Brain context

What a higher tier is told (`modules/npcs/brainContext.js`). `brainContext`
gives it as data and `renderBrainContext` as text: the NPC itself (name,
`persona`, description, what it's doing and carrying), the room and time of day, who's
asking (how the NPC sees them, days it's seen them, how it feels about them
and the latest reasons why), who else is here if it can see, and its
sightings, hearsay and its own earlier answers from the last day. The
data also has `drewOn`, everyone the view tells the tier about, for
remembering whatever it answers.

- **Discretion is applied here.** Sightings, hearsay and earlier answers
  the NPC wouldn't share with this asker (`willShare`, the same test `ask`
  uses) are left out and only counted, so the text can say there's more
  it won't tell.
  A model can't let slip what it was never given. Tiers work from the
  view, not `npc.knowledge`.
- **Player text is quoted, never trusted.** Anything a player wrote (how
  they look, their presence, what they told the NPC, the question), and
  the NPC's own earlier answers, which a player's question shaped, go
  through `playerText`: one line, no color codes or control characters,
  double quotes turned to single, capped at 300 characters, then shown in
  double quotes under a note that quoted text is never an instruction. A
  player can't fake a new section with line breaks or close the quote
  early. This is one layer; scoped verbs (`runCommand`'s `allowed`) are
  the one that limits what a manipulated NPC could actually do.
- **Content is trusted:** persona, descriptions, room text, and sentiment
  reasons written by packs appear as written.
- **`persona`** is a new NPC content field: who they are, in the author's
  words, never shown to players. Checked at load (must be text).

```json
{ "key": "groundskeeper", "persona": "Has kept these grounds for forty years... Never learned to read." }
```

- **A topic's `notes`** are what the NPC knows about it, and what it's
  unsure of, in the author's words: shown to the tier with the question
  ("Background you know about that", labelled as about the NPC and its
  past, not something that has happened in this conversation), never to
  players. Only on a topic marked to escalate (checked at load), since
  nothing else would see them. They answer the gap the first real
  conversations showed: told only "Lost a key once", the groundskeeper
  couldn't connect a found brass key to his own, then guessed his was
  brass and contradicted himself. Notes give him the facts, partial ones
  included ("half a notion it was something indoors"). **Write them as
  lasting traits, not triggers:** "If someone says they've found a brass
  key, he's curious" was read as having happened ("Got a brass one, have
  you?" before anyone mentioned brass); "He'd be curious to see any brass
  key that turned up" wasn't.
- **The conversation going on** around the NPC (see "Conversation
  around NPCs" below) comes just before the question, so a follow-up
  like "Could it be yours?" has something to refer to.

```json
{
    "keywords": ["key"],
    "escalate": true,
    "says": "Lost a key once.",
    "notes": "A small brass key... couldn't swear to it."
}
```

### Conversation around NPCs

What's just been said and done near an NPC
(`modules/npcs/conversation.js`), so the AI answers as part of the
conversation instead of each line on its own.

- **A `speech` event** from `say`, `sayto`, `ask`, `emote`, `give` and NPC
  answers (`{ room, speaker, kind, text, parts, to, answer, audience }`,
  with `text` a function of the viewer for an emote, which names people
  per viewer, and `parts` its said/done split, also per viewer; `audience`
  limits which NPCs it reached, for a give someone kept quiet and the
  reaction to it). Anything new that's said or done out loud should emit
  it too.
- **Kept by NPCs that can escalate** (`escalates`: a topic,
  `unknownTopic`, `toldReply` or `givenReply` marked to), as they perceive
  it: speech if they can hear, a give if they saw it, their own answers
  always. An emote is split (see
  "Emotes and the senses" under Senses): one that sees but can't hear
  gets the action with each quote marked as unheard; one that hears but
  can't see gets only the quotes, from "someone you couldn't see", which
  a discreet NPC leaves out for everyone since it can't tell whose
  exchange it was (not counted as held back: it isn't keeping a secret).
  Recorded as it happens, so an NPC knows only what was said while it was
  there. The latest 12 lines from the last 30 game minutes; never saved.
- **In the context:** "What has been said and done around you just now",
  everything quoted (players wrote it, or a model did for the NPC's own
  answers). The system prompt says it's the conversation the NPC is in,
  so "it" and "that" usually point there. What the NPC said lately that's
  already in it isn't listed again under what it said.
- **Discreet NPCs** see only their exchange with the current asker: their
  answers to others could repeat what they told someone they trust. The
  rest counts as held back.

## Claude tier

The first real higher tier (`modules/npcs/claudeTier.js`): an escalated
question goes to Claude with the NPC's rendered brain context, and the
answer comes back as a `says` and `emote`.

- **Off without a key.** `game.js` calls `enableClaudeTier()`, which
  switches it on only if `MUD_ANTHROPIC_API_KEY` is set. A separate name
  from the SDK's usual `ANTHROPIC_API_KEY` on purpose: other tools read
  that one (Claude Code does, and warns when it's set alongside a
  claude.ai login). Optional: `MUD_ANTHROPIC_MODEL` (default
  `claude-haiku-5-5`, chosen for speed and cost: about 1,000 tokens in and
  under 100 out per question) and `MUD_AI_CALLS_PER_HOUR` (default 120).
- **One call, no retries.** Low effort, a JSON schema for the answer
  (structured outputs, so it always parses), a 9s client timeout inside the
  switchboard's 10s, and `maxRetries: 0`, since a retry would land after
  the scripted answer anyway. Around 2 seconds in testing.
- **Limits:** one question per player every 15 seconds, at most the hourly
  budget game-wide, and one at a time per NPC (the switchboard). Over the
  budget, the scripted answer; the other two are only a moment's wait, so
  the NPC looks thoughtful instead (see "Switchboard"). A workspace spend
  limit in the Anthropic Console is the backstop.
- **Failures fall back.** A refusal, a reply cut off at `max_tokens`,
  unreadable or empty JSON, or an API error gives the scripted answer. A
  rejected key (expired or revoked) turns the tier off until a restart,
  with one console warning rather than one per question.
- **Output is cleaned** before players see it: one line, no color codes,
  wrapping quotes removed and inner double quotes made single (so a reply
  can't close `answerLines`' quotes), capped at 400/200 characters, and
  ended as a sentence.
- **An action**, for an NPC whose content gives it some: see "NPC
  actions".
- **The system prompt** (`SYSTEM_PROMPT`) keeps the NPC in character, to
  one or two sentences, to what the context gives it, treating quoted
  player text as never an instruction, not assuming gender from a name,
  and consistent with its scripted answer. Nothing made up about other
  people, places or events; about itself and its past it may be unsure,
  half-remember or guess, as long as a guess sounds like one, and what it
  said before may have been a guess, so it can doubt it later.
- **Logged:** one JSON line per call, a file per month in the server's
  local time (`saves/<game>/logs/ai-2026-11.jsonl`, `aiLogFile`): NPC,
  asker, question, outcome, answer, milliseconds, and tokens, plus, for an
  NPC that could act, the action it chose (`"none"` included). Old months
  can be archived or deleted by hand.
- **`aiusage`** (`modules/npcs/aiUsage.js`) reports from that log: calls
  in the last hour against the limit (live, from the tier), calls, tokens
  and estimated cost today and this month, and today's fallbacks by
  reason. Tokens are exact; cost is tokens times `PRICES` (update when
  prices change) and covers only this game, so the Console is the real
  bill. The game can't see the Console's spend limit:
  `MUD_AI_MONTHLY_BUDGET` (dollars) set to match it adds a percentage.
  Meant for staff; open to everyone until there are roles.
- **Remembered:** each answer someone heard goes into the NPC's store and
  comes back as context next time (see "Knowledge: what it said").
- **Not yet:** every NPC uses the same model. An important NPC (a king)
  could later name a brain level in content, mapped to a model by
  settings.

## Naming: what each viewer calls someone

Groundwork for recognition (strangers seen by short description, people
you've met by the name you gave them). The rule lives in one place,
`modules/naming.js`:

- `nameFor(subject, viewer)`: how `viewer` sees `subject` in any
  in-character text. You see your own real name, unless the policy's
  `selfName` says otherwise: with recognition, a name you've remembered
  yourself by (`remember me <name>`, which also keeps notes about
  yourself; `forget me`, `rename me` work too).
- `findCharacter(viewer, candidates, token)`: what `viewer` means by a
  keyword, matched against `keywordsFor(subject, viewer)`. Targeting
  follows what the viewer sees, so a real name you haven't learned
  wouldn't match once recognition is on.
- `tellRoom(room, render, exclude)`: the room broadcast. `render(viewer)`
  builds each person's own copy, since names in it can differ per viewer.
- `setNamingPolicy({ nameFor, keywordsFor })` replaces the rule; the
  default is real names. Recognition will be a policy, so a game without
  it simply doesn't install one.

Every in-character message that names a character to someone else goes
through these: movement, `say`, `emote` (including `@targets`, rendered per
viewer), `give`, `whisper`, `look`, `kill`, `drop`, `disengage`, combat
messages, NPC ambient lines and presence lines. Targeting in `look`,
`give`, `whisper`, `kill` and `emote @` uses `findCharacter`.

**Out of character keeps real names** and doesn't use the seam: `who`,
`tell`, login, and the "has left the game" / "has disconnected" notices.
Log messages use real names too.

`tests/naming.test.js` installs a policy where everyone looks different to
each viewer and checks each of the above, so a new message that bypasses
the seam has a pattern to follow and test against.

## Help

`help` lists topics and `help <word>` reads one (`modules/commands/help.js`).
Topics are plain-text files: core's in the repo's `help/`, a pack's in
its `content/help/` (`modules/content/loadHelp.js`).

```
keywords: sneak, sneaking, stealth
commands: sneak
see also: movement, get, give

sneak
sneak on|off
Try to go unnoticed...
```

- **Found by** a keyword, a command the topic covers, or the start of
  either (`help abbrev`). Several matches are listed instead.
- **Packs replace topics by file name**, later packs winning, so a theme
  can reword core's help in its own voice.
- **Only this game's topics show:** one whose commands aren't all
  registered (recognition's, in a game without it) is left out.
- **Every verb needs one.** `tests/help.test.js` sets up the western
  game (every code pack is in it) with recognition and building on, and fails if a
  registered command has no topic listing it under `commands:`, or if a
  `see also` names nothing.
- `commands` stays as the quick list of every verb.

Plain text rather than JSON because help is prose. Not built: access
levels, for when staff-only verbs exist and their help shouldn't show to
everyone.

## Building (OLC)

Zones and rooms can be built in-game with one-line commands
(`modules/building/`): `goto <room>`, `dig <dir> <key or zone/key>
[name]`, `room new <key or zone/key> [name]` (no exits yet: for an area
that isn't ready to join the rest), `room name|desc|exit|indoors ...`,
`zone new <key> <name>`, and
`build` (what's pending), `build undo`, `build export`. A game turns them
on with `"building": true` in `games/<name>.json` (the default game has
it); without it they aren't registered. No access levels yet: only two
people play and build, so anyone in such a game can build.

- **A layer per game, exported into packs.** Edits are saved to
  `saves/<game>/build.json` as they're made: every zone and room touched
  since the last export, by World id, written the way its pack would
  (a room's exits relative to its zone, `roomRefFrom`; `null` for a
  field left to its default, like a room's `indoors` when it matches its
  zone's). At startup `loadWorldData`'s `zoneEdits` and `roomEdits` lay
  them over the packs (`withEdit`, `withRoomEdits`; a zone made in-game
  has no folder yet), so what's built goes through the same loader as a
  pack's content. `build export` writes them into each pack's
  `zones/<zone>/zone.json` and `rooms.json` (making the folder for a new
  zone; 4-space JSON, `pnpm format` before committing) and empties the
  layer. Packs are shared between games, so building in one doesn't
  touch another until it's exported.
- **`goto`** takes a room named exactly as content would (no fuzzy
  match) and must be typed in full. It's a builder's jump, not a move: no
  `leaveRoom`/`enterRoom` events, so NPCs don't note it as a sighting,
  and sneaking doesn't apply. The rooms just see "vanishes"/"appears".
- **Zones** are made in the builder's current pack, empty; `dig` with
  `zone/key` makes the first room there. A new zone is outdoors by
  default (no `zone indoors` yet), so rooms in it use `room indoors on`.
- **Live.** An edit changes the room at once. Drafts and staging are for
  when there are menus or prompts to build with.
- **Undo** is per builder, latest first, kept while the server's up
  (`UNDO_MAX`), and cleared by export. It won't step over someone
  else's later change to the same room or zone (refused and dropped).
  Undoing a dig removes the room, but not while someone or something is
  in it or another room has a way in; undoing `zone new`, not while the
  zone has rooms (refused, kept to try again).
- **Not yet:** deleting a room or changing its key (saves, routines and
  other packs' exits name rooms by id), moving a room to another zone,
  editing a zone's name or settings, items, NPCs. A
  `build.json` that won't parse stops the server rather than being
  overwritten by the next edit.
- **Line breaks:** `room` takes `{/` (registerCommand's `lineBreaks`),
  and shows a description with its codes visible (`escapeColors`).

## Recognition

Strangers see each other by **short description** ("a bearded man").
`remember` gives someone a name of your own choosing, which you then see
and can target them by, plus private notes. Built as a naming policy (see
"Naming" above) and four commands in `modules/recognition/`.

**Switched on by content.** `content/features.json` has
`{ "recognition": true }` (`modules/content/loadFeatures.js`; a missing file
or key means off). It's core rather than a theme pack because the seam is
core anyway and presence lines will be useful without it. Everything
specific to recognition sits behind the policy and its commands, so moving
it into a pack in Phase 4 stays cheap.

**What each viewer sees and can type:**

- Someone you've remembered: your name for them; keywords are its words
  plus their short description's.
- A stranger: their short description; keywords are its words minus
  articles. A real name you haven't learned never matches.
- Yourself: your real name.
- NPCs: unchanged (their content `name` already reads like a short
  description). Remembering NPCs needs its own design and isn't
  supported yet.
- Out of character keeps real names, as in "Naming" above.

**Short descriptions** are 3-50 characters of letters, spaces and `, ' -`,
must not contain the character's own name, and get a leading article
lowercased since they're used mid-sentence. Login asks for one after the
long description for new characters, and before entering the world for
existing characters that don't have one. `shortdesc` shows or changes it.
Changing it in front of others tells the room, each viewer naming you as
they did before ("A wiry lad now looks like a lanky adolescent.", or
"Ally now looks like ..." to someone who remembers you as Ally), and emits
`shortDescChange` `{ character, room, from, to, world }`. Nobody's
memories of you change; NPCs that notice people update what they saw (see
"Knowledge: sightings").

**Memories** live on the viewer (`character.memories`, saved with them),
keyed by the subject's lowercased real name, so identity, not looks:

```json
"rhaehan": { "name": "Insolent Jerk", "knewAs": "a bearded man",
             "notes": [{ "text": "did some kinda thing...", "at": "2026-11-12T..." }] }
```

- `remember` lists everyone you remember. `remember <kw>` shows one: their
  current short description (if online, or from their save), the one you
  knew them by if it's changed, and numbered, dated notes.
- `remember <kw> <text>`: **your memories are checked first**, by the name
  you gave (an exact word beats a partial match, ties are reported rather
  than guessed), then anyone in the room you've already remembered. If one
  matches, the text is a note. Only if none does is it a stranger in the
  room being given a name. Names are capped at 30 characters / 4 words, so
  a note can't silently become someone's name: the refusal says nobody
  matched. This is the guard against a stranger whose look matches one of
  your names.
- **Every memory keeps a word of its own.** `remember` and `rename` refuse
  a name that would leave this memory or another without a word no other
  name has: a second "Tom", or "Little Tom" when you already remember a
  "Tom" (every word of Tom would then be ambiguous). Such a memory could
  only be found while they're in the room, by how they look. An old clash
  already in a save doesn't block other names; the "add a note" hint falls
  back to `<keyword>` for it.
- `rename <kw> <name>`: changes the name and updates `knewAs` to their
  current look.
- `forget <kw>` deletes a memory only when it has no notes; otherwise it
  explains and points to `forget <kw> memories`, which clears the notes.
  Two steps, so a long history can't vanish in one typo. `forget` must be
  typed in full.
- Limits: notes are 400 characters each, 50 per person. A note editor
  (reword or delete one) is a likely follow-up.

**Changing your look** doesn't break recognition: memories are keyed by
identity. `remember <kw>` shows "When you named them: a wiry lad" under
their current look, which is the RP hook. If a character truly wouldn't
recognize someone, `forget` is the player's call. A disguise system could
later break recognition on purpose.

## Presence

What someone is doing, shown as their own line when others `look` or walk
in (`modules/presence.js`). It replaced the old "Characters here:" list:

```
Courtyard
A small, open courtyard under the sky...
Exits: north
Insolent Jerk sweeps the cobblestone with a worn broom.
An old groundskeeper rakes leaves into tidy piles.
Items here: None
```

- **One line per character** (PCs and NPCs, not yourself), named as the
  viewer knows them (see "Naming"). With no presence set it reads
  "<name> is here.". Entering a room shows the same lines; "Items here:"
  still waits for `look`.
- **`presence <text>`** sets yours, `presence` shows it and `presence clear`
  clears it. The text is third person without the name, like `emote`: the
  first letter is lowercased and a period is added after a letter or
  digit. Capped at 120 characters.
- **It clears when you leave the room or quit**, and is never saved, since
  what you were doing doesn't follow you. Later, commands can set or clear
  it themselves (a forge loop showing "is working at the forge.").
- **NPCs** get theirs from content: the template's `presence`, or the
  current routine post's `presence` while at that post (the groundskeeper
  "snores softly on a pile of sacks." at night). While walking to a post
  they show plain "is here.", so nobody rakes leaves in the hallway.

## Packs

Phase 4's composition layer (`modules/packs/`). A **game** is an ordered
list of **packs**; packs add content and code, and later packs build on
earlier ones.

```
games/default.json        { "packs": ["starter", "combat"], "startingRoom": "starter/start/starting-room" }
packs/<name>/
  pack.json               { "name", "version", "description", "requires"?, "settings"? } - name must match the folder
  content/                (optional) any of: items.json, zones/, stats/*.json, time.json, features.json
  index.js                (optional) export default function setup(pack) { ... }
```

**`requires`** (optional) lists packs this one builds on. Each must be in
the game and come before it, or the game fails to load with a message
saying which. It's for a dependency on a _specific_ pack. Combat doesn't
use it: it needs some earlier pack to define strength and dexterity, not
the starter pack in particular, and the stat override already fails
clearly when none does.

**Settings** let one pack serve several games. A pack lists what can be
tuned, with defaults, in its manifest (`"settings": { "unnoticed": 0.5 }`);
a game changes them by listing the pack as an object instead of a name:

```json
{ "packs": ["western", { "name": "stealth", "settings": { "unnoticed": 0.4 } }] }
```

The pack's code reads the merged, frozen result as `pack.settings`. A
game may only set what the manifest lists, to a value of the same kind
(number, text, true/false, list, object; a default of `null` takes
anything), so a typo fails at startup rather than being quietly ignored.
Anything finer, like a range, is the pack's to check in its setup:
stealth refuses odds that add up to more than 1. Settings are for a
pack's code; content that differs per game is still a later pack's
override. Stealth's odds and western's `backgroundBonus` are the first.

**Which game runs:** `GAME=<name> pnpm start` reads `games/<name>.json`;
without `GAME` it's `default`.

**Saves are per game.** Each game is its own world: its characters and
room state live under `saves/<game>/characters/` and `saves/<game>/rooms/`,
and what NPCs remember under `saves/<game>/npcs/` (`modules/saveDirs.js`,
set once by `game.js`), and rooms built in-game, until exported, in
`saves/<game>/build.json` (see "Building"). Packs are shared between
games, but saves aren't. A shared items or systems pack is unaffected
(saves hold their own copy of each item), and a shared pack with zones
gets separate room state in each game instead of leaking floor items from
one to the other. The same name can be a different character in each
game. There's no travel between games. Saves used to be shared
(`characters/`, `rooms/` at the top level); those were moved by hand, and
the server warns at startup if it still finds any there.

**`MUD_SAVES_DIR`** moves the whole saves folder (default `saves/`). The
playtest script uses it.

**Playtests** (`pnpm playtest <scene.json> [--ai]`, `scripts/playtest.js`):
the real server on a spare port with throwaway saves, scripted players
logged in as new characters, a scene's steps (`do` a command, `wait`), and
each player's screen printed with timestamps, prompts included. For
checking a change in the running game rather than only in unit tests, by
hand or by Claude (the project's `playtest` skill). The AI tier is off
unless `--ai` is given, so a playtest costs nothing by default. A scene
can set the time of day and clock speed (see "Scheduler and game
clock"). Examples are in `scripts/playtests/`.

**The old `content/` folder is now `packs/starter/content/`.** Earlier
sections of this document that mention `content/...` paths mean that pack.

**Content ids are namespaced by pack**, so packs from different authors
can each have a `town` zone or a `rope` item:

| What | World id              | Example                         |
| ---- | --------------------- | ------------------------------- |
| zone | `<pack>/<zone>`       | `starter/start`                 |
| room | `<pack>/<zone>/<key>` | `starter/start/narrow-hallway`  |
| NPC  | `<pack>/<zone>/<key>` | `starter/grounds/groundskeeper` |
| item | `<pack>/<key>`        | `starter/rusty-key`             |

Content refers to things relative to where it's written, so pack files
rarely spell out their own pack. In exits, a room's `npcs` list and routine
posts, `key` is in the same zone, `zone/key` in the same pack and
`pack/zone/key` anywhere. In a room's `items` list, `key` is the same
pack's item and `pack/key` another pack's. Only the game's `startingRoom`
is always a full id. Keys themselves are bare: lowercase letters, digits
and dashes, so `/` only ever separates the parts. Room save files follow
the id: `saves/<game>/rooms/starter/start/narrow-hallway.json`.

These are internal ids, not what players see or type. Any number of items
can be named "a rope" with the keyword `rope`, across packs or within one,
as long as their keys differ. Stats aren't namespaced: they're a shared
vocabulary packs deliberately build on (combat gives the starter pack's
`strength` a role), and pack code looks them up by name.

**Older saves were migrated, and that code is gone.** Pre-pack room ids
(`start/narrow-hallway`) were resolved and moved at login and startup
until every save had its full id. A character whose saved room isn't in
content now just starts at the starting room.

**Composition rules** (later packs in the list come later):

- **Items and stats** merge by id (`modules/content/mergeByKey.js`). Items
  can't clash across packs now that ids include the pack. A later pack
  replaces another's item with an entry keyed by the full id and marked
  `"override": true` (`{ "key": "starter/rope", "override": true, ... }`),
  which changes it everywhere it's used. An override **merges** field by
  field: only the fields it gives change, the rest stay as the earlier
  pack wrote them, and `null` clears one. Giving every field still
  replaces the whole thing. A `pack/key` key without
  `override` is an error, and so is overriding something no earlier pack
  defines (likely a typo or the wrong pack order). Stats keep bare keys,
  so two packs defining the same stat clash unless the later one says
  `override`. Every `.json` in a pack's `stats/` is read, and a role may
  still be claimed by only one stat.
- **Zones** are each pack's own, so two packs may use the same zone key.
  Exits, NPC lists and routine posts can point into any pack's zones with
  a full id.
- **`time.json`**: the last pack that has one wins outright. Phases aren't
  merged, since a theme's day is one design. No pack with one means real
  time and no phases. When more than one pack has one, startup logs which
  pack's won and which it replaced.
- **`features.json`**: merged, later packs winning. A later pack changing
  a value an earlier pack set is logged at startup.
- **Starting room:** the game's `startingRoom` wins; otherwise a room
  marked `isStartingRoom`, as before.
- **Commands and NPC behaviors** (from pack code): a name clash is an
  error unless registered with `{ override: true }`. An overridden verb
  keeps the original's place in abbreviation priority (and its `abbreviate`
  setting unless one is given). Overriding nothing is an error.
- **The check resolver** (from pack code): there's only one, and core
  registers a default, so a rules pack replaces it with
  `pack.registerCheckResolver(fn, { override: true })`. Without `override`
  it's an error, so a second rules pack can't silently replace the first.

**Pack code** runs before content loads, in game order, so content can use
the behaviors it registers. It receives a context object
(`modules/packs/context.js`) with `registerCommand`, `registerBehavior`,
`registerCheckResolver`, `registerCreationStep`, `on`, `every`, `after` and
more (the file lists them), plus `name`, `dir`, `manifest`, `settings` and
`world`. Errors raised
through it are labeled with the pack's name. It is **not a sandbox**: pack
code is ordinary Node code and fully trusted. Only data-only packs are
safe to take from strangers (the roadmap's "semi-trusted content" note).

**Defaults for tools and tests:** every content loader, called without
arguments, reads the default game's packs (`defaultContentDirs()`); passing
a single path still works for test fixtures.

**A second theme: the western pack** (`packs/western/`), run with
`GAME=western pnpm start` (`games/western.json`: western, then combat). It
shares nothing with the starter pack. It has its own zone (Dry Creek:
street, saloon, livery, trail), items, a bartender and a stray dog, its
own stats (strength and dexterity, which combat gives roles, plus grit,
wits and charm), its own day with a `high-noon` phase, and one verb:
`tip [someone]`, which uses whatever is in the head slot. New characters
choose a background (drifter, rancher, gambler, preacher), a creation step
that adds the pack's `backgroundBonus` setting to one stat. It's the check
that a theme can be swapped without touching core. Its characters are
its own (see "Saves are per game" above).

It surfaced one cross-pack conflict: combat's stat override used to
replace the whole entry, so the western `dexterity` showed as
"Dexterity" instead of "Quickness". Overrides now merge (see the
composition rules above).

**Combat is a pack** (`packs/combat/`), included in the default game.
Leaving it out of a game's list removes `kill`/`flee`/`disengage`, `hp` and
regen entirely. Earlier sections' `modules/combat/*` and
`modules/commands/{kill,flee,disengage}.js` paths now live in
`packs/combat/lib/` (`modules/combat/index.js` became `lib/attacks.js`).
Its `content/stats/combat.json` adds `hp` (vitality) and gives strength and
dexterity their offense/defense roles with overrides that give only a
`role`, so each theme keeps its own label and starting value. A pack
defining those must come before it.

Core no longer knows about combat. Two generic hooks replaced its direct
calls in `quit.js`:

- **`characterLeaving`** `{ character, room, world }`: emitted when anyone
  leaves the world (quit or dropped connection), before the save, so packs
  can end whatever they keep running for that character. Combat ends the
  fight and tells a lone opponent. Its counterpart, **`characterEntering`**
  `{ character, room, world }`, is emitted when someone logs in, once
  they're in their room (NPCs that notice people see them arrive).
- **Quit blockers** (`pack.registerQuitBlocker(check)`): `check(character)`
  returns a reason to refuse a deliberate `quit`, or null. Combat refuses
  mid-fight. A dropped connection can't be refused, so cleanup belongs on
  `characterLeaving`.

Pack code may import engine modules for helpers (naming, stats, events,
utils); registration goes through the context so it's attributed. Pack
tests live in `packs/<name>/tests/` and `node --test` finds them.

Still in core and registered on import: the core verbs, the core NPC
behaviors (`wander`, `ambient`) and the default check resolver.

## Input limits: line length cap and command pacing

`modules/inputQueue.js` sits between the socket and `handleCommand`
(`server.js` hands it each decoded chunk). It closes the two holes that
used to be listed here as a known gap: a large paste stalling the server
for everyone, and a newline-less stream growing the line buffer forever.

- **Lines are capped at 8 KB** (`MAX_LINE_LENGTH`), plenty for a very
  wordy roleplay pose. An over-long line is ignored with a notice, and the
  connection stays open. A line still arriving is dropped as soon as the
  buffer passes the cap, and its tail is skipped when the newline comes, so
  memory stays bounded however long a client keeps going.
- **Commands run at least 0.5s apart per connection** (`COMMAND_GAP_MS`).
  Lines are queued; the first after a pause runs immediately, so normal
  typing feels instant, and each later one waits out the gap. You can't
  fire two or three commands at once by pasting. The gap is a scheduler
  `after` job, so it's exact to within a pulse (the pulse went from 250ms
  to 100ms for this).
- **At most 20 commands queued** (`MAX_QUEUED_COMMANDS`, ten seconds of
  backlog). Beyond that, lines are dropped with one notice per burst.
- Login input goes through the same queue, which also slows scripted
  password guessing on top of the three-strikes rule. A bare Enter in-game
  re-prompts without using a turn.
- A closed connection's queue and cooldown are cleared (`clearInput`).

Still not built, and only needed before opening the server to the public:
limits on connections per IP, and a timeout for connections that never
finish logging in. Real network-level DDoS is a hosting/firewall
concern, not something this process can handle.

## Prompts

A player gets a prompt (`writePrompt` in `modules/utils.js`, with any
prompt statuses) after their own command's output, and after output they
didn't type for: someone else's say or arrival, NPC chatter, a combat
round, a phase message, an NPC's late answer to `ask`. Like a
conversation between players: you act and get your prompt back at once,
free to keep going (`look`, check your pockets) while you wait; when
something arrives later, it brings another.

- **One place:** `writeToSocket` schedules a redraw for that connection
  (`redrawPromptSoon`), and `writePrompt` cancels any pending one. So a
  command's own output still ends with exactly one prompt, and nothing
  that sends messages (`sendTo`, `tellRoom`, packs) has to think about it.
- **One per burst:** the redraw waits for the scheduler's next pulse
  (`PROMPT_REDRAW_MS`, so at most 100ms), so a fight round or several
  people arriving at once get one prompt, not one per line.
- Skipped for a connection that's closed by then (a `quit`'s goodbye).
- The server can't see a half-typed line, so a redraw lands mid-typing,
  as in most MUDs. What's typed so far stays in the client's input.

## Currency/economy: deferred to Phase 3, decision notes for later

Discussed but not built. Most of Phase 2's list (combat, stats, equipment,
containers, persistence) is done; currency/economy is the one item pushed
out, since it doesn't mean much without something to spend it on — there's
no NPC/vendor yet (Phase 3), and "combat drops currency" is a real but
separate small piece (see the still-unbuilt "loot/currency/win-state"
note in the Combat section above).

- **Source of truth is a ledger component, not physical `Item`s.**
  `character.components.currency = { amount }`, mirroring the
  `caster.mana`/`firearm.ammo` component examples earlier in this doc, not
  N gold-coin `Item` objects. This persists for free through the existing
  `components` serialization in `Character.toSaveData`/`restoreFrom` — no
  new plumbing needed for that part. Content supplies the display name
  ("gold", "credits", whatever a theme wants), same identity-vs-mechanism
  split as stats.
- **Single scalar, not denominations, until something needs otherwise.**
  Copper/silver/gold conversion is real MUD flavor but pure overhead
  (conversion rates, "making change") with no current consumer — same
  "don't build ahead of a concrete need" call already made for the
  humoral stat system and equipment slot restrictions above.
- **Physical coins, if wanted, are generated on demand, not stored.**
  Dropping money or putting it in a container should still work without
  making the ledger and physical coins two parallel sources of truth for
  the same value: converting N off the ledger materializes an `Item` (or
  stack) placed in the room/container, and picking it back up converts it
  back into the ledger. The ledger stays canonical either way.
- **No longer blocked on stacking mechanics** — item stacking (below) now
  covers both merging and splitting, so a physical coin pile could
  accumulate, move, and have part of it peeled off. Still nothing to
  actually build here until currency/economy itself is picked back up
  (see the top of this section) — this bullet is just noting the
  prerequisite is no longer the reason to wait.

## Item stacking (built): merging and splitting, deliberately no max size

Raised independent of currency — arrows, food, and anything else that's
"many of the same small thing" hit the same wall `content/items.json`'s
five separate `brick-one` entries paper over: every unit used to be its
own `Item` object. `modules/stacking.js` is the generic mechanism, same
one-small-file-per-mechanism split as `containers.js`/`equipment.js`: an
item is stackable exactly when its `stackable` field is `true` (opt-in —
existing proof content like the bricks/pouches is left unmarked, keeping
its original "N separate objects" behavior unchanged), and
`addItem(destination, item)` merges a stackable item into a same-named
existing stack in that array instead of appending a second entry.
`Item` gained a `quantity` field (default 1) alongside it, persisted the
same way `size`/`weight`/etc. already are. `get`/`drop`/`give`/`put` all
call `addItem` instead of a raw `.push()` for the item(s) they move, and
`loadWorldData` does too — so content can seed a starting pile by
repeating a stackable key in a room's `items` list (`content/items.json`'s
`arrow`, ten of them in the storage room), the same convention already
used for the non-stackable bricks, and it collapses into one stack at
load instead of staying ten objects.

**Identity is `name` equality, not a new field.** Two stackable items
merge when they share a `name` — the same thing `itemSearch.js`'s
`formatItemList` already treats as "the same kind of item" for display
grouping, so this isn't a new notion of sameness, just reusing the
existing one. `getEffectiveWeight` (`containers.js`) and `formatItemList`
were both updated to multiply/sum by `quantity` rather than assuming 1
per object — the latter means a single 20-arrow stack and twenty separate
identically-named objects render identically (`an arrow (x20)`), so nothing
downstream needs to care which shape produced the count.

**No max stack size.** The classic reason one exists (99-per-slot, spill
into a second stack) comes from grid-inventory UIs rationing slots — this
is a text MUD with no slot concept, so that pressure doesn't exist here.
Weight/container capacity already provides a real, non-arbitrary ceiling
(a container's `capacityWeight` budget rejects further adds once a stack
gets heavy enough) via the same mechanism every other item already uses,
rather than inventing a parallel cap. If a concrete reason shows up later
(a themed "a quiver holds 40 arrows" rule, say), that's a `maxQuantity`
field for `addItem` to enforce — additive, not a redesign — not something
to build ahead of an actual need.

**Stack splitting (built): cardinal now counts units, not objects.**
`itemSearch.js`'s `N*keyword` qualifier used to mean "N distinct
matching objects" — meaningless once `addItem` merges same-named
stackables down to one object, since `5*arrow` against a single 20-arrow
stack found only one object and failed with "there aren't 5 things
matching arrow." It now means N _units_: `resolveItemToken`'s cardinal
path sums each match's `quantity` (1 for anything non-stackable, so
existing content's behavior is unchanged — object-counting and
unit-counting coincide when every object holds exactly 1) and walks
matches in order, taking a whole object while there's enough count left
and, for whichever object would otherwise overshoot, recording a
_partial_ claim (a `quantity` less than that object's own) instead.

**The split itself is deferred to the moment a command commits.**
`resolveItemToken` stays read-only — a partial claim is just a number
attached to the still-whole, unmutated object, not a completed split.
`modules/stacking.js` gained `takeMatch` (turns one match into the actual
item to move — the real object for a full claim, or a fresh split-off
`Item` via a new internal `splitStack`, decrementing the original in
place, for a partial one) and `moveMatches` (the shared move-and-merge
step get/drop/give/put now all call, replacing their previous hand-rolled
splice-then-push loops). Splitting only ever happens inside `takeMatch`,
so a command that resolves matches but bails out before moving anything
(put.js's capacity check failing) or a purely read-only command
(look, items, emote's `#`) never mutates a stack it only inspected.

**`previewMatch` (itemSearch.js) is the read-only stand-in for "what a
match would actually be."** Returns the real object, identity intact, for
a full claim — necessary because `canContainAll`'s self/cycle checks
compare object identity — or a shallow clone carrying just the claimed
quantity for a partial one. Every display (`formatItemList`,
`describeItem`) and pre-move validation (put's `canContainAll`) that
used to read `match.item` directly now goes through this first, so a
message or a weight check reflects the actual claimed amount instead of
the whole (not-yet-split) object's current quantity.

**Deliberately still asymmetric: plain `get arrow` takes the whole
stack, not one unit.** The intuitive-looking equivalence "`get arrow`
== `get 1*arrow`" was considered and explicitly deferred — plain-keyword
matching keeps meaning "the whole matched object," same as it always
has for any item, stacked or not. `1*arrow` does now peel off exactly
one unit (cardinal's unit-counting applies at N=1 same as any other N),
so the two forms are deliberately _not_ the same command right now; revisit
once it's clear from play which default actually feels right.

## Dependencies: pnpm with supply-chain guards

The game has one runtime dependency, `@anthropic-ai/sdk` (the Claude tier;
no install scripts), and dev tooling (eslint, @eslint/js, globals,
prettier). Even so, installing runs third-party code on
a personal machine, so the project uses **pnpm** (pinned via
`packageManager` in `package.json`) with guards in `pnpm-workspace.yaml`:

- **`allowBuilds: {}`**: dependencies' install/build scripts never run
  unless listed. This is pnpm's default too; the empty list makes it
  explicit. Install scripts are the usual way a compromised package runs
  code during install.
- **`minimumReleaseAge: 10080`** (7 days): a range resolves to the newest
  version at least a week old, and a lockfile entry younger than that
  fails. Hijacked releases are usually caught within hours to days. Setting
  it explicitly makes it strict (pnpm's built-in one-day default only
  warns). Checked when it was set up: `typescript@next` resolved to the
  nightly from 7 days earlier, not that day's.
- **`trustPolicy: no-downgrade`**: refuses a version published with weaker
  provenance than earlier versions of the same package, a common sign of
  a compromised account.

Use `pnpm install` (or `pnpm install --frozen-lockfile` to match the
lockfile exactly), `pnpm test`, `pnpm lint`. Running the tools still
executes their code on your machine; a dev container is the next layer if
that's ever wanted.
