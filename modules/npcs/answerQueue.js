// When an NPC answers: one thing at a time, in the order it was asked, and
// never instantly. A person takes a moment to answer, and an answer that
// came back at once would give away the scripted tier (an AI answer takes
// seconds). So every answer, scripted or not, waits at least a moment
// (1-2.5 seconds, a little random) from when the NPC turns to it, and one
// a higher tier took longer over doesn't wait any more than that.
//
// Several questions in a row wait their turn: the NPC answers the first,
// then turns to the next, so the higher tier working on the second has
// already seen the first answer. Only a few wait at once; past that the
// NPC is too busy, and that reaction (see dialogue.js) comes on its own,
// outside the queue.
//
// A turn is skipped, before any work and again before the answer shows, if
// whoever it's for is no longer around to hear it (`wanted`). A skipped
// question costs nothing, which matters for a higher tier.
import { guardAsync } from '../guard.js';
import { after } from '../scheduler.js';

export const MIN_ANSWER_DELAY_MS = 1000;
export const MAX_ANSWER_DELAY_MS = 2500;

// Waiting their turn, counting the one being answered.
export const MAX_WAITING = 3;

const randomDelay = () => MIN_ANSWER_DELAY_MS + Math.random() * (MAX_ANSWER_DELAY_MS - MIN_ANSWER_DELAY_MS);
let delayFor = randomDelay;

/**
 * Replace how long an answer waits, or null for the usual random moment.
 * For tests.
 * @param {(() => number)|null} fn - Milliseconds, more than 0.
 */
export function setAnswerDelay(fn) {
    delayFor = fn ?? randomDelay;
}

// A moment, in scheduler time (tests advance it; see scheduler.js).
const moment = () => new Promise((resolve) => after('NPC answer delay', delayFor(), resolve));

const queues = new WeakMap();

const queueOf = (npc) => {
    if (!queues.has(npc)) {
        queues.set(npc, { tail: Promise.resolve(), waiting: 0 });
    }
    return queues.get(npc);
};

/**
 * Answer in turn: once the NPC is done with everything asked before, work
 * out the answer, wait out the rest of the moment, and deliver it.
 * @template T
 * @param {object} npc
 * @param {{ wanted: () => boolean, work: () => T|Promise<T>, deliver: (answer: T) => void,
 *   busy: () => T }} turn - work: the answer, or a promise of it. busy: the
 *   answer instead, when too many are waiting already; it doesn't wait its
 *   turn, only a moment.
 */
export function answerInTurn(npc, { wanted, work, deliver, busy }) {
    const queue = queueOf(npc);
    const label = `answer from ${npc.templateId}`;
    if (queue.waiting >= MAX_WAITING) {
        moment().then(() => guardAsync(label, () => wanted() && deliver(busy())));
        return;
    }
    queue.waiting += 1;
    queue.tail = queue.tail.then(async () => {
        await guardAsync(label, async () => {
            if (!wanted()) {
                return;
            }
            const done = moment();
            const answer = await work();
            await done;
            if (wanted()) {
                deliver(answer);
            }
        });
        queue.waiting -= 1;
    });
}
