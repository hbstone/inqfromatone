import { resolveItemToken, formatItemList, previewMatch } from '../itemSearch.js';
import { emit } from '../events.js';
import { findCharacter, nameFor, tellRoom } from '../naming.js';
import { endSentence } from '../text.js';

// `emote <text>` - freeform third-person action text: "Character <text>."
// to everyone, the actor included: an emote is written in the third person
// ("waves."), so the actor sees "Rhaehan waves.", not "You waves.". The
// actor's own name is their real one, or the one they've remembered
// themselves by (recognition's `remember me <name>`). Same trailing-period rule
// as say.js (added only if the text ends in a letter or number, nothing
// else changed) - but unlike say, the text is never capitalized. It isn't
// standing alone in quotes; it's glued straight onto the character's
// name, which already supplies the capital.
//
// Targeting: a token starting with @ names a character (by keyword,
// searched in the room), a token starting with # names an item (by
// keyword, searched in the actor's inventory, then the room floor - same
// order look.js/put.js already search in), including their 2.x/N*x
// qualifiers (see itemSearch.js) - "tosses #half" or "tosses #3*brick"
// both work. Both resolve to the entity's real name (or, for a cardinal
// #, the same grouped "xN" list get/put use) in the broadcast text.
// Matching is fuzzy/substring (see keywordMatch.js) - "@bae" or "#bri"
// work the same as the full keyword would.
//
// Two different failure modes for two different mistakes: an unqualified
// @/# that finds nothing falls back to "someone"/"something" - a typo in
// otherwise-fine freeform text shouldn't nuke the whole emote. A
// qualified # that asks for more than exists (2.pouch with only one
// around, 3*brick with only two) fails the *entire* emote instead -
// nothing broadcasts, the actor just gets the "there aren't N things
// matching..." message - since that's a deliberate, specific request
// that plainly can't be satisfied, not a vague reference to paper over.
// @ has no qualifiers yet (see ARCHITECTURE.md) - only # does.
//
// This is a separate, simpler mechanism from the planned cemote parser
// (see ARCHITECTURE.md's Combat section) - inline references anywhere in
// free text, not a leading structured target argument plus a
// verb/modifier keyword lexicon.
const TARGET_TOKEN = /^([@#])((?:\d+[.*])?\w+)(.*)$/;

// Resolves one token. Returns { text } on success (including the
// "someone"/"something" fallback), { character, trailing } for an @ that
// found someone - named per viewer when the emote is sent, since people
// may know them by different names (see modules/naming.js) - or { error }
// when a qualified # asked for more than exists - the caller aborts the
// whole emote on that.
function resolveToken(token, character, room) {
    const match = token.match(TARGET_TOKEN);
    if (!match) {
        return { text: token };
    }

    const [, sigil, keywordToken, trailing] = match;

    if (sigil === '@') {
        // No ordinal/cardinal for @ yet - plain (fuzzy) keyword only.
        const target = findCharacter(character, room.characters, keywordToken);
        return target ? { character: target, trailing } : { text: 'someone' + trailing };
    }

    const { matches, error } = resolveItemToken(keywordToken, [character.inventory, room.inventory]);
    if (error) {
        return { error };
    }
    if (matches.length === 0) {
        return { text: 'something' + trailing };
    }
    return { text: formatItemList(matches.map(previewMatch)) + trailing };
}

export const emote = (world, args, character) => {
    if (args.length === 0) {
        return 'Emote what?';
    }

    const room = world.getRoomById(character.roomId);
    const resolvedTokens = [];
    for (const token of args) {
        const resolved = resolveToken(token, character, room);
        if (resolved.error) {
            return resolved.error;
        }
        resolvedTokens.push(resolved);
    }

    const textFor = (viewer) =>
        endSentence(
            resolvedTokens.map((t) => (t.character ? nameFor(t.character, viewer) + t.trailing : t.text)).join(' '),
        );

    tellRoom(room, (viewer) => `${nameFor(character, viewer)} ${textFor(viewer)}`, [character]);
    emit('speech', { room, speaker: character, kind: 'emote', text: textFor }); // see modules/npcs/conversation.js

    return `${nameFor(character, character)} ${textFor(character)}`;
};
