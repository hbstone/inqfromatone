// Tier 2 dialogue, first slice: NPCs answer `ask <npc> about <topic>` from
// topics written in their content (see ROADMAP.md's tiers and
// ARCHITECTURE.md's "Dialogue"). No memory or state yet - the same question
// gets the same answer.
//
//   "topics": [
//     { "keywords": ["cards", "card game", "poker"], "emote": "nods at the corner table.",
//       "says": "Game starts when there's enough fools to play it." },
//     { "keywords": ["town", "dry creek"], "says": "Not much to it." }
//   ],
//   "unknownTopic": { "emote": "shrugs." }
//
// A topic matches when one of its keywords appears, as whole words, in what
// was asked: "the card game tonight" matches "card game". The first
// matching topic in the list answers, so put specific topics before broad
// ones. An answer is an emote, a spoken line, or both (the emote first).
// With no match, unknownTopic answers, else DEFAULT_UNKNOWN.
//
// An NPC that notices people ("sightings": true, see knowledge.js) can also
// answer about someone it has seen. The order: a topic whose keyword is
// the whole question; then a person it saw, if every word of the question
// names them; then any topic whose keyword appears in the question. So
// "ask the groundskeeper about the cat" gets his line about the cat, while
// a stranger described as "a whiskey-soaked drifter" is asked about as a
// person, not as whiskey.
//
// An NPC that keeps hearsay ("hearsay": true) also answers from what it's
// been told, after people and before loose topics: told "The stage is
// running late", it answers "ask about the stage" with who said so and
// when.
//
// `sayto <npc> <message>` gets the same topics as `ask`, so a statement
// can bring up what a question would ("sayto keeper I found a key" and
// "ask keeper about the key" both find the key topic). With no topic it
// gets the NPC's "toldReply" (default: a nod), since it was told
// something rather than asked (see hearTold).
//
// An NPC that "accepts" things (see modules/commands/give.js) reacts to
// being handed one, if it noticed, with its "givenReply" (default: a nod).
// One marked "escalate" goes to a higher tier, told what it was given (see
// hearGiven). Nothing in its topics is looked up: nothing was said.
//
// A discreet NPC keeps what it knows (sightings, hearsay) to itself unless
// its "discretion" says otherwise, and says so with its refusal rather than
// pretending not to know, which is a clue in itself:
//
//   "discretion": {
//     "sharesWhen": [
//       { "familiar": 3, "sentiment": { "min": 1 } },       // regulars he likes
//       { "sentiment": { "of": "subject", "max": -2 } }     // anyone he can't stand
//     ],
//     "refusal": { "emote": "keeps polishing.", "says": "Couldn't say, friend." }
//   }
//
// sharesWhen is a "when", or a list of them where any one will do; none
// means never. "subject" is who's being asked about (or who said what was
// heard). Asking about yourself, or what you said, is always answered.
//
// A topic can have a "when" (see modules/conditions.js): it only answers
// while that holds, so a later topic with the same keywords, or none, can
// answer the rest of the time. And a topic or unknownTopic marked
// "escalate": true is one a higher brain tier should answer when there is
// one; its own lines are the fallback (see switchboard.js). Such a topic
// can carry "notes": what the NPC knows about it, and what it's unsure of,
// in the author's words. Only the higher tier sees them, never players:
//
//   { "keywords": ["key"], "escalate": true, "says": "Lost a key once.",
//     "notes": "Small, brass. Lost it twenty years back. Half-sure it opened
//               something in the old chapel, but has never said so." }
//
// An NPC's "thinking" (an emote and/or line, default a thoughtful pause) is
// what it does when it can't take a question just yet: too many are
// waiting for an answer already, or the higher tier says the asker has to
// wait a moment before the next.
//
// Every answer comes in its turn, a moment after the question (see
// answerInTurn): the room sees the question at once and the answer after.
//
// A routine post (see routine.js) can give its own topics and/or
// unknownTopic, which replace the NPC's while they're at that post: a
// groundskeeper asleep in the storeroom just snores. Like a post's
// behaviors, they replace rather than add to the usual ones, sightings
// and hearsay included. Whether the NPC takes in what's said to it is up
// to its senses instead (modules/senses.js): the sleeping groundskeeper
// can't hear.
import { getGameTime } from '../gameClock.js';
import { capitalizeFirst } from '../color.js';
import { emit } from '../events.js';
import { nameFor, tellRoom } from '../naming.js';
import { currentRoutineEntry } from './routine.js';
import { heardAnswer, recallHeard, recallSighting, rememberSaid, rememberTold, sightingAnswer } from './knowledge.js';
import { canSense } from '../senses.js';
import { answerInTurn as queueAnswer } from './answerQueue.js';
import { route, thinking } from './switchboard.js';
import { performAction } from './actions.js';
import { validateWhen, whenHolds } from '../conditions.js';
import { willShare } from './relationships.js';
import { normalizeText, wordsOf } from '../text.js';

const DEFAULT_UNKNOWN = { emote: "doesn't seem to know anything about that." };
const DEFAULT_TOLD = { emote: 'nods.' };
const DEFAULT_GIVEN = { emote: 'nods.' };
const DEFAULT_REFUSAL = { emote: 'gives you a long look.', says: "Couldn't say." };

function assertAnswer(answer, where) {
    const isText = (value) => typeof value === 'string' && value.trim() !== '';
    const ok =
        answer &&
        typeof answer === 'object' &&
        (isText(answer.says) || isText(answer.emote)) &&
        (answer.says === undefined || isText(answer.says)) &&
        (answer.emote === undefined || isText(answer.emote));
    if (!ok) {
        throw new Error(`${where} needs a "says" and/or "emote" line.`);
    }
    if (answer.escalate !== undefined && typeof answer.escalate !== 'boolean') {
        throw new Error(`${where}: "escalate" must be true or false.`);
    }
}

/**
 * Check an NPC's topics and unknownTopic as written in content, so a typo
 * fails at startup rather than when someone happens to ask.
 * @param {object} npcData - One entry from a zone's npcs.json.
 * @param {string} npcId
 */
export function validateDialogue(npcData, npcId) {
    validateTopics(npcData, `NPC "${npcId}"`);
    validateDiscretion(npcData.discretion, `NPC "${npcId}"'s "discretion"`);
    for (const field of ['toldReply', 'givenReply', 'thinking']) {
        if (npcData[field] !== undefined) {
            assertAnswer(npcData[field], `NPC "${npcId}"'s "${field}"`);
        }
    }
    (npcData.routine ?? []).forEach((entry, index) =>
        validateTopics(entry, `NPC "${npcId}" routine post ${index + 1}`),
    );
}

function validateDiscretion(discretion, where) {
    if (discretion === undefined) {
        return;
    }
    if (!discretion || typeof discretion !== 'object' || Array.isArray(discretion)) {
        throw new Error(`${where} must be an object with "sharesWhen" and/or "refusal".`);
    }
    const unknown = Object.keys(discretion).filter((k) => k !== 'sharesWhen' && k !== 'refusal');
    if (unknown.length > 0) {
        throw new Error(`${where} has unknown settings: ${unknown.join(', ')}.`);
    }
    const whens = [discretion.sharesWhen ?? []].flat();
    whens.forEach((when, index) => validateWhen(when, `${where} sharesWhen ${index + 1}`));
    if (discretion.refusal !== undefined) {
        assertAnswer(discretion.refusal, `${where} refusal`);
    }
}

function validateTopics({ topics, unknownTopic }, owner) {
    if (topics !== undefined) {
        if (!Array.isArray(topics)) {
            throw new Error(`${owner}: "topics" must be a list.`);
        }
        topics.forEach((topic, index) => {
            const where = `${owner} topic ${index + 1}`;
            const keywords = topic?.keywords;
            if (!Array.isArray(keywords) || keywords.length === 0 || !keywords.every((k) => normalizeText(String(k)))) {
                throw new Error(`${where} needs a non-empty "keywords" list.`);
            }
            assertAnswer(topic, where);
            assertNotes(topic, where);
            validateWhen(topic.when, where);
        });
    }
    if (unknownTopic !== undefined) {
        assertAnswer(unknownTopic, `${owner}'s "unknownTopic"`);
        assertNotes(unknownTopic, `${owner}'s "unknownTopic"`);
    }
}

// "notes" are for a higher tier only, so a topic with them has to escalate.
function assertNotes(topic, where) {
    if (topic.notes === undefined) {
        return;
    }
    if (typeof topic.notes !== 'string' || topic.notes.trim() === '') {
        throw new Error(`${where}: "notes" must be text.`);
    }
    if (topic.escalate !== true) {
        throw new Error(`${where}: "notes" only reach a higher tier, so the topic needs "escalate": true.`);
    }
}

// The topics in effect now: the current post's, if the NPC is at it and
// it gives any, else the NPC's own.
function currentDialogue(npc, hour) {
    const entry = npc.routine && currentRoutineEntry(npc.routine, hour);
    if (entry && npc.roomId === entry.roomId && (entry.topics || entry.unknownTopic)) {
        return { topics: entry.topics ?? [], unknownTopic: entry.unknownTopic ?? null };
    }
    return npc;
}

/**
 * Which answer an NPC gives to a question.
 * @param {import("../Npc.js").Npc} npc
 * @param {string} asked - What the player asked about, as typed.
 * @param {{ asker?: object, room?: object, time?: object, hour?: number, now?: number, kind?: "ask"|"say" }} [context] -
 *   Who's asking and where (for sightings and conditions); time (the game
 *   clock's), hour and now (game minutes) are overridable for tests. kind:
 *   "ask", or "say" for something said to it (see hearTold).
 * @returns {{ says?: string, emote?: string }|{ pending: () => Promise<{ says?: string, emote?: string }> }}
 *   The answer, or for an escalated question, a way to ask for one (see
 *   switchboard.js).
 */
export function answerFor(npc, asked, { asker, room, time = getGameTime(), hour = time.hour, now, kind = 'ask' } = {}) {
    const dialogue = currentDialogue(npc, hour);
    const context = { npc, asker, room, time, kind };
    // An NPC whose toldReply escalates is one worth a conversation: anything
    // said to it goes to a higher tier, a topic it mentions being only the
    // usual answer (and the fallback). Otherwise a stray keyword in a
    // statement ("do *you* want it?") would cut in with a canned line.
    const converses = kind === 'say' && dialogue === npc && npc.toldReply?.escalate === true;
    const scripted = (answer) =>
        route(npc, asked, converses && !answer.escalate ? { ...answer, escalate: true } : answer, context);
    const topics = (dialogue.topics ?? []).filter((t) => whenHolds(t.when, context));
    const question = wordsOf(asked).join(' ');
    const exact = topics.find((t) => t.keywords.some((k) => wordsOf(k).join(' ') === question));
    if (exact) {
        return scripted(exact);
    }
    const padded = ` ${normalizeText(asked)} `;
    const topic = () => topics.find((t) => t.keywords.some((k) => padded.includes(` ${normalizeText(k)} `)));
    if (kind === 'say') {
        // Told something: a topic it mentions, else the NPC's reaction to
        // being told things (at a post with its own dialogue, the post's
        // unknownTopic: the sleeping groundskeeper snores on). The default
        // nod is only for NPCs that talk at all: a dog doesn't nod along.
        const talks = npc.hearsay || npc.toldReply || npc.topics.length > 0 || npc.unknownTopic;
        const fallback = talks ? DEFAULT_TOLD : null;
        const told = dialogue === npc ? (npc.toldReply ?? fallback) : (dialogue.unknownTopic ?? fallback);
        const found = topic() ?? told;
        return found ? scripted(found) : null;
    }
    if (dialogue === npc && npc.sightings) {
        const sighting = recallSighting(npc, asked, asker, now);
        if (sighting) {
            return willShare(npc, sighting.key, context)
                ? sightingAnswer(sighting, room, now)
                : (npc.discretion.refusal ?? DEFAULT_REFUSAL);
        }
    }
    if (dialogue === npc && npc.hearsay) {
        const heard = recallHeard(npc, asked, now);
        if (heard) {
            return willShare(npc, heard.by.key, context)
                ? heardAnswer(heard, asker, now)
                : (npc.discretion.refusal ?? DEFAULT_REFUSAL);
        }
    }
    return scripted(topic() ?? dialogue.unknownTopic ?? DEFAULT_UNKNOWN);
}

/**
 * Show an NPC's answer in its turn (see answerQueue.js: in order, and never
 * instantly, so nobody can tell a scripted answer from a higher tier's by
 * how fast it came): to the whole room, as long as the NPC and the speaker
 * are both still there to have the conversation. A higher tier is only
 * asked once it's this question's turn. One the higher tier wrote, the NPC
 * remembers saying (see knowledge.js's rememberSaid). If the tier chose an
 * action, the NPC then does it (see actions.js), and remembers that too.
 * With too many questions waiting already, it pauses to think instead, and
 * the asker is told to try again.
 * @param {object|null} reply - From answerFor, hearTold or hearGiven: an
 *   answer, { pending } for a higher tier's, or null for no reaction.
 * @param {{ world?: object, npc: object, speaker: object, room: object, heard: string,
 *   kind?: 'ask'|'say'|'given', audience?: (viewer: object) => boolean }} conversation -
 *   world: for an action. heard: what was asked or said, as typed, or what
 *   was given. audience: who gets the answer, if not everyone there (a give
 *   someone kept quiet, see give.js).
 */
export function answerInTurn(reply, { world, npc, speaker, room, heard, kind = 'ask', audience }) {
    if (!reply) {
        return;
    }
    const here = (c) => c.roomId === room.id && room.characters.includes(c);
    const deliver = (answer) => {
        const left = audience ? room.characters.filter((c) => c !== speaker && !audience(c)) : [];
        tellRoom(room, (viewer) => answerLines(npc, answer, viewer, speaker).map(capitalizeFirst).join('\n'), left);
        emit('speech', { room, speaker: npc, kind: 'answer', answer, to: speaker, audience }); // see conversation.js
        const did = answer.action && world ? performAction(world, npc, answer.action, { asker: speaker, room }) : null;
        if (answer.higherTier) {
            rememberSaid(
                npc,
                speaker,
                heard,
                did ? { ...answer, did } : answer,
                answer.higherTier.drewOn,
                undefined,
                { say: 'said', given: 'given' }[kind] ?? 'asked',
            );
        }
    };
    queueAnswer(npc, {
        wanted: () => here(npc) && here(speaker),
        work: () => (reply.pending ? reply.pending() : reply),
        deliver,
        busy: () => thinking(npc),
    });
}

/**
 * Someone says something straight to an NPC (`sayto`). If it can hear
 * right now, it answers like `ask` would, from its topics (a keyword
 * anywhere in what was said, escalating if the topic does), except that
 * with no topic it gives its toldReply (default: a nod) rather than its
 * unknownTopic: told something, it acknowledges it rather than not
 * knowing. A toldReply marked "escalate" makes the NPC conversational: a
 * higher tier answers everything said to it, with any topic it mentions
 * as the usual answer. What it has seen and heard is for `ask` only.
 * One that keeps hearsay also remembers what was said. One that can't
 * hear doesn't react, except at a routine post with its own dialogue,
 * whose unknownTopic shows what it's doing (the sleeping groundskeeper
 * snores on).
 * @param {import("../Npc.js").Npc} npc
 * @param {object} speaker
 * @param {string} message
 * @param {{ room?: object, time?: object, hour?: number, now?: number }} [context] - room for
 *   a higher tier; the rest for tests.
 * @returns {object|null} How the NPC reacts, if at all: an answer, or
 *   { pending } for a higher tier's (see answerInTurn).
 */
export function hearTold(npc, speaker, message, { room, time = getGameTime(), hour = time.hour, now } = {}) {
    if (!canSense(npc, 'hearing', hour)) {
        // Didn't hear it. At a post with its own dialogue, the post's
        // unknownTopic still shows what it's doing (snoring on).
        const dialogue = currentDialogue(npc, hour);
        return dialogue === npc ? null : (dialogue.unknownTopic ?? null);
    }
    const reply = answerFor(npc, message, { asker: speaker, room, time, hour, now, kind: 'say' });
    if (npc.hearsay) {
        rememberTold(npc, speaker, message, now);
    }
    return reply;
}

/**
 * Someone hands an NPC something (`give`), and it noticed. Its givenReply
 * (default: a nod), or a higher tier's answer to it if that's marked
 * "escalate". Not at a post with its own dialogue, though: there it's busy
 * being where it is (the snoring groundskeeper), so that post's
 * unknownTopic answers, as for anything said to it, or with none, it just
 * accepts the thing.
 * @param {import("../Npc.js").Npc} npc
 * @param {object} giver
 * @param {string} gift - What was given, as the NPC sees it ("a brass key").
 * @param {{ room?: object, time?: object, hour?: number }} [context] - room for
 *   a higher tier; the rest for tests.
 * @returns {object|null} An answer, or { pending } for a higher tier's (see
 *   answerInTurn).
 */
export function hearGiven(npc, giver, gift, { room, time = getGameTime(), hour = time.hour } = {}) {
    const dialogue = currentDialogue(npc, hour);
    if (dialogue !== npc) {
        return dialogue.unknownTopic ?? { emote: `accepts ${gift}.` };
    }
    return route(npc, gift, npc.givenReply ?? DEFAULT_GIVEN, { npc, asker: giver, room, time, kind: 'given' });
}

/**
 * An answer as lines for one viewer: the emote, then the spoken line. For
 * an NPC that can't answer just yet (switchboard.js's `retry`), the asker
 * also gets an out-of-character note to ask again, in its own color.
 * @param {object} npc
 * @param {{ says?: string, emote?: string, retry?: { inMs: number|null } }} answer
 * @param {object} viewer
 * @param {object} [asker] - Who it answers, for the note.
 * @returns {string[]}
 */
export function answerLines(npc, answer, viewer, asker) {
    const name = nameFor(npc, viewer);
    const lines = [];
    if (answer.emote) {
        lines.push(`${name} ${answer.emote}`);
    }
    if (answer.says) {
        lines.push(`${name} says, "${answer.says}"`);
    }
    if (answer.retry && viewer === asker) {
        lines.push(retryNote(answer.retry.inMs));
    }
    return lines;
}

/** "(OOC: ... Try again in 12 seconds.)", in dark cyan. */
export function retryNote(inMs) {
    const seconds = inMs > 0 ? Math.ceil(inMs / 1000) : null;
    const when = seconds ? `in ${seconds} second${seconds === 1 ? '' : 's'}` : 'in a few seconds';
    return `{c(OOC: they can't answer that just yet. Try again ${when}.){x`;
}
