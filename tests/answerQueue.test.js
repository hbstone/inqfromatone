// When NPCs answer (modules/npcs/answerQueue.js): never instantly, in the
// order asked, and only for someone still there to hear it.
import assert from 'assert/strict';
import {
    answerInTurn,
    MAX_ANSWER_DELAY_MS,
    MAX_WAITING,
    MIN_ANSWER_DELAY_MS,
    setAnswerDelay,
} from '../modules/npcs/answerQueue.js';
import { advance, reset as resetScheduler } from '../modules/scheduler.js';

const settle = () => new Promise(setImmediate);
const npc = () => ({ templateId: 'test/npc' });

// A scripted answer waits a moment: never sooner than the shortest, never
// later than the longest
{
    let delivered = 0;
    for (let i = 0; i < 20; i++) {
        answerInTurn(npc(), { wanted: () => true, work: () => 'hi', deliver: () => delivered++, busy: () => 'busy' });
    }
    await settle();
    advance(MIN_ANSWER_DELAY_MS - 1);
    await settle();
    assert.equal(delivered, 0, 'nothing before the shortest moment');
    advance(MAX_ANSWER_DELAY_MS - MIN_ANSWER_DELAY_MS + 1);
    await settle();
    assert.equal(delivered, 20, 'everything by the longest');
    resetScheduler();
}

setAnswerDelay(() => 1000);
try {
    // One that took longer to work out (a higher tier) doesn't wait more
    {
        const shown = [];
        let finish;
        answerInTurn(npc(), {
            wanted: () => true,
            work: () => new Promise((resolve) => (finish = resolve)),
            deliver: (answer) => shown.push(answer),
            busy: () => 'busy',
        });
        await settle();
        advance(3000);
        await settle();
        assert.deepEqual(shown, [], 'still working it out');
        finish('Brass.');
        await settle();
        assert.deepEqual(shown, ['Brass.'], 'shown as soon as it came');
        resetScheduler();
    }

    // In order, one at a time: the second isn't worked out until the
    // first is shown, and then waits its own moment
    {
        const one = npc();
        const log = [];
        const turn = (name) =>
            answerInTurn(one, {
                wanted: () => true,
                work: () => {
                    log.push(`work ${name}`);
                    return name;
                },
                deliver: (answer) => log.push(`show ${answer}`),
                busy: () => 'busy',
            });
        turn('first');
        turn('second');
        await settle();
        assert.deepEqual(log, ['work first']);
        advance(1000);
        await settle();
        assert.deepEqual(log, ['work first', 'show first', 'work second']);
        advance(999);
        await settle();
        assert.equal(log.length, 3, 'its own moment, from when the NPC turned to it');
        advance(1);
        await settle();
        assert.deepEqual(log.slice(3), ['show second']);
        resetScheduler();
    }

    // Too many waiting: the busy answer, after a moment, outside the queue
    {
        const one = npc();
        const shown = [];
        for (let i = 0; i < MAX_WAITING + 1; i++) {
            answerInTurn(one, {
                wanted: () => true,
                work: () => new Promise(() => {}), // never done
                deliver: (answer) => shown.push(answer),
                busy: () => 'thinking',
            });
        }
        await settle();
        advance(1000);
        await settle();
        assert.deepEqual(shown, ['thinking']);
        resetScheduler();
    }

    // Nobody left to hear it: not worked out at all, or not shown
    {
        const one = npc();
        let worked = 0;
        const shown = [];
        let here = false;
        answerInTurn(one, {
            wanted: () => here,
            work: () => worked++,
            deliver: (answer) => shown.push(answer),
            busy: () => 'busy',
        });
        await settle();
        advance(1000);
        await settle();
        assert.equal(worked, 0, 'gone before its turn: never asked');

        here = true;
        answerInTurn(one, {
            wanted: () => here,
            work: () => 'Hello?',
            deliver: (answer) => shown.push(answer),
            busy: () => 'busy',
        });
        await settle();
        here = false;
        advance(1000);
        await settle();
        assert.deepEqual(shown, [], 'gone before the answer: not shown');
        resetScheduler();
    }

    // A failing turn is logged and doesn't hold up the next
    {
        const one = npc();
        const shown = [];
        const error = console.error;
        console.error = () => {};
        try {
            answerInTurn(one, {
                wanted: () => true,
                work: () => {
                    throw new Error('boom');
                },
                deliver: () => {},
                busy: () => 'busy',
            });
            answerInTurn(one, {
                wanted: () => true,
                work: () => 'next',
                deliver: (answer) => shown.push(answer),
                busy: () => 'busy',
            });
            await settle();
            advance(1000);
            await settle();
            assert.deepEqual(shown, ['next']);
        } finally {
            console.error = error;
            resetScheduler();
        }
    }
} finally {
    setAnswerDelay(null);
}

console.log('All tests passed');
