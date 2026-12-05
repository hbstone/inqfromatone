// NPCs that accept what they're given (see modules/commands/give.js), react
// to it (modules/npcs/dialogue.js's hearGiven), start with what content
// says they carry and keep what they're given (modules/npcs/belongings.js).
import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { World } from '../modules/World.js';
import { Npc } from '../modules/Npc.js';
import { Item } from '../modules/Item.js';
import { give } from '../modules/commands/give.js';
import { loadWorldData } from '../modules/content/loadWorldData.js';
import { validateDialogue } from '../modules/npcs/dialogue.js';
import { loadNpcBelongings, saveNpcBelongings } from '../modules/npcs/belongings.js';
import { setHigherTier } from '../modules/npcs/switchboard.js';
import { brainContext, renderBrainContext } from '../modules/npcs/brainContext.js';
import { keepsKnowledge } from '../modules/npcs/knowledge.js';
import { listenToConversations, recentTalk } from '../modules/npcs/conversation.js';
import { clearNoticeRule, registerNoticeRule } from '../modules/notice.js';
import { reset as resetScheduler } from '../modules/scheduler.js';
import { makeCharacter, lastMessage, nextAnswer, npcReply } from './helpers.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'npc-give-'));

const CLERK = { id: 'test/town/clerk', name: 'a clerk', keywords: ['clerk'], accepts: true };

function setUp(template = CLERK) {
    const world = new World();
    world.addRoom('Office', 'An office.', 'test/town/office');
    const office = world.getRoomById('test/town/office');
    const clerk = new Npc(template, office.id);
    world.npcs.push(clerk);
    const alice = makeCharacter('Alice');
    const bob = makeCharacter('Bob');
    for (const c of [clerk, alice, bob]) {
        office.addCharacter(c);
    }
    alice.inventory.push(new Item('a sealed letter', 'A letter.', ['letter']));
    return { world, office, clerk, alice, bob };
}

// One that doesn't accept things keeps refusing, and the item stays put
{
    const { world, clerk, alice } = setUp({ ...CLERK, accepts: false });
    assert.equal(give(world, ['letter', 'clerk'], alice), "a clerk doesn't take it."); // capitalized on the way out
    assert.equal(alice.inventory.length, 1);
    assert.equal(clerk.inventory.length, 0);
}

// One that does takes it and, a moment later, nods; the room sees both
{
    const { world, clerk, alice, bob } = setUp();
    assert.equal(give(world, ['letter', 'to', 'clerk'], alice), 'You give a sealed letter to a clerk.');
    assert.equal(lastMessage(bob), 'Alice gives a sealed letter to a clerk.');
    await nextAnswer();
    assert.equal(lastMessage(alice), 'A clerk nods.');
    assert.equal(lastMessage(bob), 'A clerk nods.');
    assert.deepEqual(
        clerk.inventory.map((i) => i.name),
        ['a sealed letter'],
    );
    assert.equal(alice.inventory.length, 0);
}

// Its own givenReply
{
    const { world, alice } = setUp({ ...CLERK, givenReply: { emote: 'squints at it.', says: 'For me?' } });
    assert.equal(
        await npcReply(give, world, ['letter', 'clerk'], alice),
        'A clerk squints at it.\nA clerk says, "For me?"',
    );
}

// Not noticed (it can't see), it still has it, but doesn't react
{
    const { world, clerk, alice, bob } = setUp({ ...CLERK, senses: { sight: false } });
    assert.equal(give(world, ['letter', 'clerk'], alice), 'You give a sealed letter to a clerk.');
    await nextAnswer();
    assert.equal(lastMessage(bob), 'Alice gives a sealed letter to a clerk.');
    assert.equal(clerk.inventory.length, 1);
}

// At a post with its own dialogue, the post's unknownTopic answers
{
    const busy = {
        ...CLERK,
        routine: [{ from: 0, roomId: 'test/town/office', unknownTopic: { emote: 'keeps stamping forms.' } }],
    };
    const { world, alice } = setUp(busy);
    assert.equal(await npcReply(give, world, ['letter', 'clerk'], alice), 'A clerk keeps stamping forms.');
}

// An escalating givenReply goes to the higher tier, told what it was given
// and what it now carries; the answer comes a moment later, and is
// remembered as said when given something
{
    const template = { ...CLERK, givenReply: { emote: 'nods.', escalate: true } };
    const { world, clerk, alice, bob } = setUp(template);
    assert.equal(keepsKnowledge(clerk), true, 'an escalating givenReply keeps a store, for what it said');
    const requests = [];
    setHigherTier((request) => {
        requests.push(request);
        return { emote: 'breaks the seal.', says: 'About time this came.' };
    });
    try {
        assert.equal(give(world, ['letter', 'clerk'], alice), 'You give a sealed letter to a clerk.');
        await nextAnswer();
        assert.equal(lastMessage(alice), 'A clerk breaks the seal.\nA clerk says, "About time this came."');
        assert.equal(lastMessage(bob), 'A clerk breaks the seal.\nA clerk says, "About time this came."');
        const [request] = requests;
        assert.equal(request.asked, 'a sealed letter');
        assert.equal(request.context.kind, 'given');
        assert.equal(request.context.asker, alice);
        const text = renderBrainContext(request.view, { asked: request.asked, kind: 'given' });
        assert.match(text, /You are carrying: a sealed letter\./);
        assert.match(text, /They have just given you, and you now hold: "a sealed letter"/);

        const [said] = clerk.knowledge.said;
        assert.equal(said.how, 'given');
        assert.equal(said.asked, 'a sealed letter');
        const later = renderBrainContext(brainContext(clerk, {}), {});
        assert.match(later, /when they gave you "a sealed letter": \("breaks the seal\."\) "About time this came\."/);
    } finally {
        setHigherTier(null);
        resetScheduler();
    }
}

// At a post with dialogue but no unknownTopic, it just accepts the thing
{
    const posted = {
        ...CLERK,
        routine: [{ from: 0, roomId: 'test/town/office', topics: [{ keywords: ['forms'], says: 'Busy.' }] }],
    };
    const { world, alice } = setUp(posted);
    assert.equal(await npcReply(give, world, ['letter', 'clerk'], alice), 'A clerk accepts a sealed letter.');
}

// A sneaky give: whoever caught the giver at it gets the note on the give;
// whoever missed it misses the reaction too, unless they missed it only
// for not seeing
{
    const { world, office, alice, bob } = setUp();
    const carol = makeCharacter('Carol');
    const dana = makeCharacter('Dana', { senses: { sight: false } }); // blindfolded, say
    office.addCharacter(carol);
    office.addCharacter(dana);
    const clerk = office.characters.find((c) => c.isNpc);
    registerNoticeRule(
        ({ observers }) =>
            new Map(observers.map((o) => [o, o === bob ? 'suspicious' : o === clerk ? 'noticed' : 'unnoticed'])),
    );
    try {
        give(world, ['letter', 'clerk'], alice);
        assert.equal(
            lastMessage(bob),
            'Alice gives a sealed letter to a clerk. They appear to be trying to avoid notice.',
        );
        await nextAnswer();
        assert.equal(lastMessage(bob), 'A clerk nods.');
        assert.equal(lastMessage(dana), 'A clerk nods.', "couldn't see it, but is told the reaction");
        assert.ok(!carol.socket.messages.some((m) => m.includes('clerk')), 'missed the give, so missed the nod');
    } finally {
        clearNoticeRule();
        resetScheduler();
    }
}

// The same for a higher tier's answer, which comes later: only those who
// noticed (and the giver) get it, and NPCs following the conversation who
// missed it don't take it in
{
    const template = { ...CLERK, givenReply: { emote: 'nods.', escalate: true } };
    const { world, office, clerk, alice, bob } = setUp(template);
    const carol = makeCharacter('Carol');
    office.addCharacter(carol);
    const listener = new Npc(
        { id: 'test/town/listener', name: 'a listener', toldReply: { emote: 'nods.', escalate: true } },
        office.id,
    );
    office.addCharacter(listener);
    registerNoticeRule(
        ({ observers }) => new Map(observers.map((o) => [o, o === bob || o === clerk ? 'noticed' : 'unnoticed'])),
    );
    setHigherTier(() => ({ says: 'Thank you for the letter.' }));
    listenToConversations();
    try {
        give(world, ['letter', 'clerk'], alice);
        carol.socket.messages = [];
        await nextAnswer();
        assert.equal(lastMessage(alice), 'A clerk says, "Thank you for the letter."');
        assert.equal(lastMessage(bob), 'A clerk says, "Thank you for the letter."');
        assert.ok(!carol.socket.messages.some((m) => m.includes('clerk')));
        assert.deepEqual(recentTalk(listener), [], 'the listener missed it');
    } finally {
        clearNoticeRule();
        setHigherTier(null);
        resetScheduler();
    }
}

// The give is part of the conversation NPCs follow, so a follow-up can
// refer to it; only those who saw it note it
{
    const { world, office, clerk, alice } = setUp({ ...CLERK, givenReply: { emote: 'nods.', escalate: true } });
    const blind = new Npc(
        {
            id: 'test/town/blind',
            name: 'a blind man',
            senses: { sight: false },
            toldReply: { emote: 'nods.', escalate: true },
        },
        office.id,
    );
    office.addCharacter(blind);
    listenToConversations();
    give(world, ['letter', 'clerk'], alice);
    const [line] = recentTalk(clerk);
    assert.equal(line.kind, 'give');
    assert.equal(line.text, 'a sealed letter');
    assert.equal(line.toNpc, true);
    assert.match(
        renderBrainContext(brainContext(clerk, { asker: alice }), {}),
        /- The one asking gave you "a sealed letter"/,
    );
    await nextAnswer();
    assert.deepEqual(
        recentTalk(blind).map((l) => l.kind),
        ['answer'],
        "it couldn't see the give, only hear the reaction",
    );
    resetScheduler();
}

// A malformed givenReply fails at startup
{
    assert.throws(() => validateDialogue({ givenReply: { says: '' } }, 'test/town/npc'), /"givenReply" needs a "says"/);
}

// Belongings: saved only once they've changed, and loaded over "carries";
// an NPC with no save keeps what content gave it
{
    const dir = path.join(tmp, 'npcs');
    const { world, alice } = setUp();
    const file = path.join(dir, 'test/town/clerk.items.json');
    loadNpcBelongings(world, dir);
    saveNpcBelongings(world, dir);
    assert.equal(fs.existsSync(file), false, 'unchanged, so not saved');

    give(world, ['letter', 'clerk'], alice);
    saveNpcBelongings(world, dir);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))[0].name, 'a sealed letter');

    const fresh = new Npc({ ...CLERK, carrying: [new Item('a stamp', 'A stamp.', ['stamp'])] }, 'test/town/office');
    loadNpcBelongings({ npcs: [fresh] }, dir);
    assert.deepEqual(
        fresh.inventory.map((i) => i.name),
        ['a sealed letter'],
        'the save replaces what it carries in content',
    );

    const other = new Npc(
        { ...CLERK, id: 'test/town/other', carrying: [new Item('a stamp', 'A stamp.', ['stamp'])] },
        'test/town/office',
    );
    loadNpcBelongings({ npcs: [other] }, dir);
    assert.deepEqual(
        other.inventory.map((i) => i.name),
        ['a stamp'],
    );
}

// An unreadable file: a warning, "carries", and never saved over
{
    const dir = path.join(tmp, 'corrupt');
    const file = path.join(dir, 'test/town/clerk.items.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '[{"name": "a sealed');
    const { world, clerk, alice } = setUp();
    const { warn, error } = console;
    const warnings = [];
    console.warn = (message) => warnings.push(message);
    console.error = () => {};
    try {
        loadNpcBelongings(world, dir);
    } finally {
        console.warn = warn;
        console.error = error;
    }
    assert.ok(warnings.some((w) => w.includes("can't be read")));
    assert.deepEqual(clerk.inventory, []);
    give(world, ['letter', 'clerk'], alice);
    saveNpcBelongings(world, dir);
    assert.equal(fs.readFileSync(file, 'utf8'), '[{"name": "a sealed', 'left for someone to fix');
}

// The loader gives an NPC what it "carries" (stacking like a room's items),
// and checks "accepts" and "carries"
{
    const dir = path.join(tmp, 'test', 'content'); // pack "test"
    const zoneDir = path.join(dir, 'zones', 'town');
    fs.mkdirSync(zoneDir, { recursive: true });
    fs.writeFileSync(
        path.join(dir, 'items.json'),
        JSON.stringify([
            { key: 'stamp', name: 'a stamp', description: 'A stamp.' },
            { key: 'coin', name: 'a coin', description: 'A coin.', stackable: true },
        ]),
    );
    fs.writeFileSync(path.join(zoneDir, 'zone.json'), JSON.stringify({ name: 'Town' }));
    fs.writeFileSync(
        path.join(zoneDir, 'rooms.json'),
        JSON.stringify([{ key: 'office', name: 'Office', isStartingRoom: true, npcs: ['clerk'] }]),
    );
    const load = (npc) => {
        fs.writeFileSync(path.join(zoneDir, 'npcs.json'), JSON.stringify([{ key: 'clerk', name: 'a clerk', ...npc }]));
        const world = new World();
        loadWorldData(world, dir);
        return world.npcs[0];
    };

    const clerk = load({ accepts: true, carries: ['stamp', 'coin', 'test/coin'] });
    assert.equal(clerk.accepts, true);
    assert.deepEqual(
        clerk.inventory.map((i) => [i.name, i.quantity]),
        [
            ['a stamp', 1],
            ['a coin', 2],
        ],
    );
    assert.equal(load({}).accepts, false, 'not unless content says so');
    assert.deepEqual(load({}).inventory, []);
    assert.throws(() => load({ accepts: 'yes' }), /"accepts" must be true or false/);
    assert.throws(() => load({ carries: 'stamp' }), /"carries" must be a list/);
    assert.throws(() => load({ carries: ['quill'] }), /carries "quill", but there's no item "test\/quill"/);

    // Belongings are saved per NPC, so one that has any can't be in two
    // places; one that doesn't can
    fs.writeFileSync(
        path.join(zoneDir, 'rooms.json'),
        JSON.stringify([{ key: 'office', name: 'Office', isStartingRoom: true, npcs: ['clerk', 'clerk'] }]),
    );
    assert.throws(() => load({ accepts: true }), /"test\/town\/clerk" is listed in more than one place/);
    assert.throws(() => load({ carries: ['stamp'] }), /listed in more than one place/);
    assert.throws(() => load({ actions: ['get'] }), /listed in more than one place/, 'it could pick things up');
    assert.doesNotThrow(() => load({ actions: ['drop'] }));
    assert.doesNotThrow(() => load({}));
}

fs.rmSync(tmp, { recursive: true, force: true });
