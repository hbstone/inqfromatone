// What's just been said and done around an NPC: the conversation in
// progress, for a higher brain tier (see brainContext.js), so a follow-up
// like "Could it be yours?" has something to refer to.
//
// Commands emit a "speech" event for anything said or done out loud in a
// room (say, sayto, ask, emote, an NPC's answer). Each NPC there that can
// escalate (see knowledge.js's escalates) notes what it could perceive at
// that moment: speech if it can hear, an emote if it can see. Recorded as
// it happens, so an NPC only knows what was said while it was there.
//
// Only the latest RECENT_MAX lines from the last RECENT_MINUTES game
// minutes are kept, and never saved: it's a conversation, not a memory.
// What lasts is in the knowledge store (hearsay, what it said).
//
// A discreet NPC (content "discretion") is only reminded of its exchange
// with whoever's asking now: its answers to others could repeat what it
// told someone it trusts (see brainContext.js).
import { on } from '../events.js';
import { gameMinutes } from '../gameClock.js';
import { nameFor } from '../naming.js';
import { canSense } from '../senses.js';
import { escalates } from './knowledge.js';
import { subjectKey } from './relationships.js';

export const RECENT_MAX = 12;
export const RECENT_MINUTES = 30;

/**
 * Note one thing said or done in a room, for each NPC there that would
 * want it. Exported for tests; the "speech" event calls it.
 * @param {object} speech
 * @param {object} speech.room
 * @param {object} speech.speaker - Who said or did it (an NPC, for its answers).
 * @param {'say'|'ask'|'emote'|'answer'} speech.kind
 * @param {string|((viewer: object) => string)} [speech.text] - What was
 *   said, asked about or done; a function when it names people per viewer
 *   (an emote).
 * @param {object} [speech.to] - Who it was said to, if anyone (for an
 *   answer, who asked).
 * @param {{ says?: string, emote?: string }} [speech.answer] - An NPC's answer.
 * @param {number} [now] - Game minutes.
 */
export function noteSpeech({ room, speaker, kind, text, to = null, answer = null }, now = gameMinutes()) {
    const sense = kind === 'emote' ? 'sight' : 'hearing';
    for (const npc of room.characters) {
        if (!npc.isNpc || !escalates(npc) || (npc !== speaker && !canSense(npc, sense))) {
            continue;
        }
        const line = {
            by: npc === speaker ? null : { key: subjectKey(speaker), seenAs: nameFor(speaker, npc) },
            kind,
            ...(text !== undefined ? { text: typeof text === 'function' ? text(npc) : text } : {}),
            ...(to
                ? { to: to === npc ? null : { key: subjectKey(to), seenAs: nameFor(to, npc) }, toNpc: to === npc }
                : {}),
            ...(answer?.emote ? { emote: answer.emote } : {}),
            ...(answer?.says ? { says: answer.says } : {}),
            at: now,
        };
        npc.recentTalk = [...recentTalk(npc, now), line].slice(-RECENT_MAX);
    }
}

/**
 * What's been said and done around an NPC lately, oldest first.
 * @param {object} npc
 * @param {number} [now] - Game minutes.
 * @returns {object[]}
 */
export function recentTalk(npc, now = gameMinutes()) {
    return (npc.recentTalk ?? []).filter((line) => now - line.at <= RECENT_MINUTES);
}

let listening = false;

/** Start noting what's said around NPCs. Called once from game.js. */
export function listenToConversations() {
    if (listening) {
        return;
    }
    listening = true;
    on('speech', (speech) => noteSpeech(speech));
}
