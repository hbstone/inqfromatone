// NPCs acting through real verbs: a higher tier chooses at most one action
// from those the NPC's content lists, and it's run as a checked command
// (see modules/npcs/actions.js).
import assert from 'assert/strict';
import { World } from '../modules/World.js';
import { Npc } from '../modules/Npc.js';
import { Item } from '../modules/Item.js';
import { ask } from '../modules/commands/ask.js';
import '../modules/commands/index.js';
import { actionLine, performAction, validateActions } from '../modules/npcs/actions.js';
import { brainContext, renderBrainContext } from '../modules/npcs/brainContext.js';
import { createClaudeTier } from '../modules/npcs/claudeTier.js';
import { setHigherTier } from '../modules/npcs/switchboard.js';
import { reset as resetScheduler } from '../modules/scheduler.js';
import { makeCharacter, lastMessage } from './helpers.js';

const KEEPER = {
    id: 'test/grounds/keeper',
    name: 'an old groundskeeper',
    keywords: ['groundskeeper', 'keeper'],
    actions: ['give', 'get', 'drop'],
    unknownTopic: { emote: 'shrugs.', escalate: true },
};

function setUp(template = KEEPER) {
    const world = new World();
    world.addRoom('Shed', 'A shed.', 'test/grounds/shed');
    const shed = world.getRoomById('test/grounds/shed');
    const keeper = new Npc(
        {
            ...template,
            carrying: [new Item('a brass key', 'A key.', ['brass', 'key']), new Item('a pen', 'A pen.', ['pen'])],
        },
        shed.id,
    );
    world.npcs.push(keeper);
    const alice = makeCharacter('Alice');
    const bob = makeCharacter('Bob');
    for (const c of [keeper, alice, bob]) {
        shed.addCharacter(c);
    }
    shed.inventory.push(new Item('a rake', 'A rake.', ['rake']));
    return { world, shed, keeper, alice, bob };
}

const names = (items) => items.map((i) => i.name);

// Content can list only give, get and drop
{
    assert.doesNotThrow(() => validateActions(['give', 'get'], 'z/npc'));
    assert.doesNotThrow(() => validateActions(undefined, 'z/npc'));
    assert.throws(() => validateActions(['give', 'kill', 'north'], 'z/npc'), /can't have: kill, north/);
    assert.throws(() => validateActions('give', 'z/npc'), /must be a list/);
}

// The command line: only the NPC's own verbs, one item token, and a give
// only to whoever it's answering
{
    const { shed, keeper, alice } = setUp({ ...KEEPER, actions: ['give', 'get'] });
    const ctx = { asker: alice, room: shed };
    assert.equal(actionLine(keeper, { verb: 'give', item: 'Pen' }, ctx), 'give pen alice');
    assert.equal(actionLine(keeper, { verb: 'get', item: 'rake' }, ctx), 'get rake');
    assert.equal(actionLine(keeper, { verb: 'get', item: '2.key' }, ctx), 'get 2.key');
    assert.equal(actionLine(keeper, { verb: 'drop', item: 'pen' }, ctx), null, 'not one of its verbs');
    assert.equal(actionLine(keeper, { verb: 'get', item: 'rake from shed' }, ctx), null, 'one token');
    assert.equal(actionLine(keeper, { verb: 'get', item: 'rake;quit' }, ctx), null);
    assert.equal(actionLine(keeper, { verb: 'give', item: 'pen' }, { room: shed }), null, 'no one to give to');
}

// Done for real, checked like a player's command; nothing comes of one
// that doesn't work, and there's no taking from a person
{
    const { world, shed, keeper, alice, bob } = setUp();
    const ctx = { asker: alice, room: shed };
    assert.equal(performAction(world, keeper, { verb: 'give', item: 'pen' }, ctx), 'You give a pen to Alice.');
    assert.deepEqual(names(alice.inventory), ['a pen']);
    assert.equal(lastMessage(alice), 'An old groundskeeper gives you a pen.');
    assert.equal(lastMessage(bob), 'An old groundskeeper gives a pen to Alice.');

    assert.equal(performAction(world, keeper, { verb: 'get', item: 'rake' }, ctx), 'You pick up a rake.');
    assert.deepEqual(shed.inventory, []);
    assert.equal(performAction(world, keeper, { verb: 'drop', item: 'key' }, ctx), 'You drop a brass key.');
    assert.deepEqual(names(shed.inventory), ['a brass key']);

    assert.equal(performAction(world, keeper, { verb: 'give', item: 'lantern' }, ctx), null, "doesn't have one");
    assert.equal(performAction(world, keeper, { verb: 'get', item: 'pen' }, ctx), null, "Alice's pen isn't lying here");
    assert.deepEqual(names(alice.inventory), ['a pen']);
}

// What it's shown: its verbs, what it carries and what's lying here, each
// with a word that finds it (the second key is "2.key"); nothing for an
// NPC without actions
{
    const { shed, keeper, alice } = setUp();
    keeper.inventory.push(new Item('a rusty key', 'A key.', ['rusty', 'key']));
    const text = renderBrainContext(brainContext(keeper, { asker: alice, room: shed }), {});
    assert.match(text, /What you can do with "action".*give \(give the one talking to you/);
    assert.match(text, /You carry: a brass key \[brass\], a pen \[pen\], a rusty key \[rusty\]\./);
    assert.match(text, /Lying here: a rake \[rake\]\./);

    const plain = setUp({ ...KEEPER, actions: undefined });
    assert.equal(brainContext(plain.keeper, { asker: plain.alice, room: plain.shed }).actions, null);
}

// The Claude tier: an "action" field only for an NPC with actions, its
// verb limited to that NPC's own; what it picks comes back on the answer
{
    const requests = [];
    const client = {
        messages: {
            create: async (request) => {
                requests.push(request);
                return {
                    stop_reason: 'end_turn',
                    content: [
                        {
                            type: 'text',
                            text: JSON.stringify({
                                emote: '',
                                says: 'Take it.',
                                action: chosen,
                            }),
                        },
                    ],
                    usage: { input_tokens: 1, output_tokens: 1 },
                };
            },
        },
    };
    let chosen = { verb: 'give', item: ' pen ' };
    const logged = [];
    const tier = createClaudeTier({ client, log: (entry) => logged.push(entry) });
    const { shed, keeper, alice } = setUp();
    const view = brainContext(keeper, { asker: alice, room: shed });
    const answer = await tier({
        npc: keeper,
        asked: 'pen',
        fallback: { says: 'Hm.' },
        context: { asker: alice },
        view,
    });
    assert.deepEqual(answer.action, { verb: 'give', item: 'pen' });
    const schema = requests[0].output_config.format.schema;
    assert.deepEqual(schema.properties.action.properties.verb.enum, ['none', 'give', 'get', 'drop']);
    assert.ok(schema.required.includes('action'));

    const plain = setUp({ ...KEEPER, actions: undefined });
    const bob = makeCharacter('Bob');
    const without = await tier({
        npc: plain.keeper,
        asked: 'pen',
        fallback: { says: 'Hm.' },
        context: { asker: bob },
        view: brainContext(plain.keeper, { asker: bob, room: plain.shed }),
    });
    assert.equal(without.action, undefined, "an NPC without actions can't choose one");
    assert.equal(requests[1].output_config.format.schema.properties.action, undefined);

    // Logged: what it chose, "none" included, only for an NPC that could act
    chosen = { verb: 'none', item: '' };
    const carol = makeCharacter('Carol');
    await tier({ npc: keeper, asked: 'pen', fallback: { says: 'Hm.' }, context: { asker: carol }, view });
    assert.deepEqual(
        logged.map((entry) => entry.action),
        [{ verb: 'give', item: 'pen' }, undefined, 'none'],
    );
}

// End to end: asked, the higher tier answers and has it hand something
// over, after its words; it remembers doing it. A verb it doesn't have is
// ignored.
{
    const { world, keeper, alice } = setUp({ ...KEEPER, actions: ['give'] });
    let next = { says: 'Here. Take the pen.', action: { verb: 'give', item: 'pen' } };
    setHigherTier(() => next);
    try {
        ask(world, ['keeper', 'about', 'a', 'pen'], alice);
        await new Promise(setImmediate);
        const messages = alice.socket.messages.map((m) => m.trim());
        assert.deepEqual(messages.slice(-2), [
            'An old groundskeeper says, "Here. Take the pen."',
            'An old groundskeeper gives you a pen.',
        ]);
        assert.deepEqual(names(alice.inventory), ['a pen']);
        assert.equal(keeper.knowledge.said.at(-1).did, 'You give a pen to Alice.');
        assert.match(
            renderBrainContext(brainContext(keeper, { asker: alice }), {}),
            /Then you did: "You give a pen to Alice\."/,
        );

        next = { says: "I'll drop it.", action: { verb: 'drop', item: 'key' } };
        const carol = makeCharacter('Carol');
        world.getRoomById(keeper.roomId).addCharacter(carol);
        ask(world, ['keeper', 'about', 'the', 'key'], carol);
        await new Promise(setImmediate);
        assert.deepEqual(names(keeper.inventory), ['a brass key'], 'drop is not one of its actions');
    } finally {
        setHigherTier(null);
        resetScheduler();
    }
}
