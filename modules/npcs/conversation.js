// What's just been said and done around an NPC: the conversation in
// progress, for a higher brain tier (see brainContext.js), so a follow-up
// like "Could it be yours?" has something to refer to.
//
// Commands emit a "speech" event for anything said or done out loud in a
// room (say, sayto, ask, emote, an NPC's answer, a give). Each NPC there
// that can escalate (see knowledge.js's escalates) notes what it could
// perceive at that moment: speech if it can hear; a give if it saw it; of
// an emote, what's done if it can see and what's quoted if it can hear
// (see emote.js's perceivedEmote), the speaker unknown when it only heard.
// Recorded as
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
import { perceivedEmote } from '../commands/emote.js';
import { escalates } from './knowledge.js';
import { subjectKey } from './relationships.js';

export const RECENT_MAX = 12;
export const RECENT_MINUTES = 30;

// Each line is numbered as it's noted, so a question can mark where the
// conversation stood when it was asked (see talkMark).
let lastSeq = 0;

/**
 * Where the conversation stands now: lines noted after this have a higher
 * `seq`. A higher tier answering a question later works from what had been
 * said when it was asked (plus the NPC's own answers since), not from the
 * question itself or anything asked after it (see brainContext.js).
 * @returns {number}
 */
export const talkMark = () => lastSeq;

// Kinds that are seen rather than heard.
const SEEN = new Set(['emote', 'give']);

/**
 * Note one thing said or done in a room, for each NPC there that would
 * want it. Exported for tests; the "speech" event calls it.
 * @param {object} speech
 * @param {object} speech.room
 * @param {object} speech.speaker - Who said or did it (an NPC, for its answers).
 * @param {'say'|'ask'|'emote'|'answer'|'give'} speech.kind
 * @param {string|((viewer: object) => string)} [speech.text] - What was
 *   said, asked about, done or given; a function when it names people per
 *   viewer (an emote).
 * @param {(viewer: object) => { said: boolean, text: string }[]} [speech.parts] -
 *   An emote split into done and said (emote.js's emoteParts), per viewer.
 *   Without it an emote counts as all seen.
 * @param {object} [speech.to] - Who it was said to, if anyone (for an
 *   answer, who asked).
 * @param {{ says?: string, emote?: string }} [speech.answer] - An NPC's answer.
 * @param {(npc: object) => boolean} [speech.audience] - Who it reached, if
 *   not everyone there (an NPC thanking someone for a give the room
 *   missed, see give.js).
 * @param {number} [now] - Game minutes.
 */
export function noteSpeech(
    { room, speaker, kind, text, parts, to = null, answer = null, audience = null },
    now = gameMinutes(),
) {
    for (const npc of room.characters) {
        if (!npc.isNpc || !escalates(npc)) {
            continue;
        }
        const self = npc === speaker;
        if (!self && audience && !audience(npc)) {
            continue;
        }
        let heard = typeof text === 'function' ? text(npc) : text;
        let unseen = false;
        let partly = null;
        if (kind === 'emote' && !self && parts) {
            // Done is seen, quoted is heard (see emote.js's perceivedEmote).
            const perceived = perceivedEmote(parts(npc), {
                sees: canSense(npc, 'sight'),
                hears: canSense(npc, 'hearing'),
            });
            if (!perceived) {
                continue;
            }
            if (perceived.unseen) {
                heard = perceived.heard;
                unseen = true;
            } else if (perceived.parts.some((p) => p.unheard)) {
                // Kept as parts, so the unheard marker stays out of the
                // player's words (see brainContext.js's talkLine).
                heard = undefined;
                partly = perceived.parts;
            }
        } else if (SEEN.has(kind) && !self && !canSense(npc, 'sight')) {
            continue;
        } else if (!SEEN.has(kind) && !self && !canSense(npc, 'hearing')) {
            continue;
        }
        const line = {
            // Only an emote's speech heard without seeing who: "someone".
            // Plain speech still names the speaker, as it always has.
            by: self
                ? null
                : unseen
                  ? { key: null, seenAs: null }
                  : { key: subjectKey(speaker), seenAs: nameFor(speaker, npc) },
            kind: unseen ? 'say' : kind,
            ...(heard !== undefined ? { text: heard } : {}),
            ...(partly ? { parts: partly } : {}),
            ...(to
                ? { to: to === npc ? null : { key: subjectKey(to), seenAs: nameFor(to, npc) }, toNpc: to === npc }
                : {}),
            ...(answer?.emote ? { emote: answer.emote } : {}),
            ...(answer?.says ? { says: answer.says } : {}),
            at: now,
            seq: ++lastSeq,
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
