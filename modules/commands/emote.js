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

// Quoted text in an emote is spoken; the rest is done. Double quotes only,
// straight or curly, so apostrophes ("the dog's bowl") never open one, and
// an unclosed quote runs to the end of the line. Only what the player
// typed is scanned: a resolved @/# name is never split, even if content
// gave it quote marks (a sign reading "Keep Out").
const OPENS = new Set(['"', '“']);
const CLOSES = new Set(['"', '”']);

/**
 * An emote split into what's done and what's said, in order:
 * 'nods. "Sure," and turns away.' ->
 * [{ said: false, text: 'nods.' }, { said: true, text: 'Sure,' },
 *  { said: false, text: 'and turns away.' }]. Empty parts are dropped.
 * @param {string|{ text: string, name?: boolean }[]} emoteText - The text,
 *   or the pieces it was built from (a name: true piece isn't scanned).
 * @returns {{ said: boolean, text: string }[]}
 */
export function emoteParts(emoteText) {
    const pieces = typeof emoteText === 'string' ? [{ text: emoteText }] : emoteText;
    const parts = [];
    let inQuote = false;
    let current = '';
    const flush = () => {
        const trimmed = current.trim();
        if (trimmed) {
            parts.push({ said: inQuote, text: trimmed });
        }
        current = '';
    };
    for (const piece of pieces) {
        if (piece.name) {
            current += piece.text;
            continue;
        }
        for (const ch of piece.text) {
            if (inQuote ? CLOSES.has(ch) : OPENS.has(ch)) {
                flush();
                inQuote = !inQuote;
            } else {
                current += ch;
            }
        }
    }
    flush();
    return parts;
}

export const UNHEARD = "(says something you can't hear)";

/**
 * What someone gets of an emote, given what they can sense. Seeing without
 * hearing keeps what's done, each run of speech becoming { unheard: true }
 * (shown as UNHEARD); hearing without seeing keeps only the speech, with
 * "…" where something happened between two quotes. Anything that isn't in
 * quotes counts as seen, sounds included: telling "boots echoing" apart
 * from "smiles" isn't attempted.
 * @param {{ said: boolean, text: string }[]} parts - From emoteParts.
 * @param {{ sees: boolean, hears: boolean }} senses
 * @returns {{ parts: ({ said: boolean, text: string }|{ unheard: true })[] }
 *   | { heard: string, unseen: true } | null} - parts when they saw it
 *   (all of it if they heard too); heard when only the speech came through,
 *   from someone unseen; null when nothing did.
 */
export function perceivedEmote(parts, { sees, hears }) {
    if (sees) {
        if (hears) {
            return { parts };
        }
        const seen = [];
        for (const part of parts) {
            if (!part.said) {
                seen.push(part);
            } else if (!seen.at(-1)?.unheard) {
                seen.push({ unheard: true });
            }
        }
        return { parts: seen };
    }
    if (!hears) {
        return null;
    }
    let heard = '';
    let gap = false;
    for (const part of parts) {
        if (!part.said) {
            gap = heard !== '';
        } else {
            heard += heard ? `${gap ? ' …' : ''} ${part.text}` : part.text;
            gap = false;
        }
    }
    return heard ? { heard, unseen: true } : null;
}

// Resolves one token into pieces of text. A name (an @ that found someone,
// named per viewer since people may know them by different names - see
// modules/naming.js - or a # item list, or the "someone"/"something"
// fallback) is a name: true piece, which emoteParts never splits. Returns
// { error } when a qualified # asked for more than exists - the caller
// aborts the whole emote on that.
function resolveToken(token, character, room) {
    const match = token.match(TARGET_TOKEN);
    if (!match) {
        return { pieces: () => [{ text: token }] };
    }

    const [, sigil, keywordToken, trailing] = match;
    const named = (name) => (viewer) => [{ text: name(viewer), name: true }, { text: trailing }];

    if (sigil === '@') {
        // No ordinal/cardinal for @ yet - plain (fuzzy) keyword only.
        const target = findCharacter(character, room.characters, keywordToken);
        return { pieces: named((viewer) => (target ? nameFor(target, viewer) : 'someone')) };
    }

    const { matches, error } = resolveItemToken(keywordToken, [character.inventory, room.inventory]);
    if (error) {
        return { error };
    }
    const items = matches.length === 0 ? 'something' : formatItemList(matches.map(previewMatch));
    return { pieces: named(() => items) };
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

    // The emote as pieces for one viewer, the sentence finished.
    const piecesFor = (viewer) => {
        const pieces = resolvedTokens.flatMap((t, i) => [...(i ? [{ text: ' ' }] : []), ...t.pieces(viewer)]);
        const text = pieces.map((p) => p.text).join('');
        const ended = endSentence(text);
        return ended === text ? pieces : [...pieces, { text: ended.slice(text.length) }];
    };
    const textFor = (viewer) =>
        piecesFor(viewer)
            .map((p) => p.text)
            .join('');
    const partsFor = (viewer) => emoteParts(piecesFor(viewer));

    tellRoom(room, (viewer) => `${nameFor(character, viewer)} ${textFor(viewer)}`, [character]);
    // see modules/npcs/conversation.js
    emit('speech', { room, speaker: character, kind: 'emote', text: textFor, parts: partsFor });

    return `${nameFor(character, character)} ${textFor(character)}`;
};
