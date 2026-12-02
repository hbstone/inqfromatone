// Behaviors with conditions and typed lines: "when" on any behavior,
// "name:label" for several of one kind, the "act" behavior, the carrying /
// wearing / not conditions, and containers you're wearing.
import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { World } from '../modules/World.js';
import { Npc } from '../modules/Npc.js';
import { Item } from '../modules/Item.js';
import '../modules/npcs/index.js';
import '../modules/commands/index.js';
import { pulseNpc, validateBehavior, behaviorCollects, hasBehavior } from '../modules/npcs/behaviors.js';
import { validateWhen, whenHolds } from '../modules/conditions.js';
import { loadWorldData } from '../modules/content/loadWorldData.js';
import { get } from '../modules/commands/get.js';
import { put } from '../modules/commands/put.js';
import { makeCharacter, lastMessage } from './helpers.js';

const always = () => 0; // every chance fires, behaviors in a fixed order
const names = (items) => items.map((i) => i.name);
const bone = () => new Item('a sun-bleached bone', 'A bone.', ['sun-bleached', 'bone']);
const pipe = () => new Item('a clay pipe', 'A pipe.', ['clay', 'pipe'], { size: 'small', weight: 0.1 });
const pouch = () =>
    new Item('a belt pouch', 'A pouch.', ['belt', 'pouch'], {
        size: 'small',
        weight: 0.5,
        container: { maxItemSize: 'small', capacityWeight: 5 },
        equip: { slot: 'belt' },
    });

function setUp(template) {
    const world = new World();
    world.addRoom('Street', 'A street.', 'test/town/street');
    const street = world.getRoomById('test/town/street');
    const npc = new Npc({ id: 'test/town/npc', name: 'a yellow dog', keywords: ['dog'], ...template }, street.id);
    world.npcs.push(npc);
    const alice = makeCharacter('Alice');
    street.addCharacter(npc);
    street.addCharacter(alice);
    return { world, street, npc, alice };
}

// carrying, wearing, not: by whole keyword, any of a list; carrying means
// in hand, not inside a container
{
    const npc = new Npc({ id: 'z/n', name: 'a smoker' }, 'z/r');
    const worn = pouch();
    worn.inventory.push(pipe());
    npc.equipment.belt = worn;
    const ctx = { npc, time: { phase: 'day' } };
    assert.equal(whenHolds({ wearing: 'pouch' }, ctx), true);
    assert.equal(whenHolds({ carrying: 'pipe' }, ctx), false, 'a pipe in the pouch is not in hand');
    assert.equal(whenHolds({ wearing: 'pouch', not: { carrying: 'pipe' } }, ctx), true);
    assert.equal(whenHolds({ carrying: 'pi' }, { npc: { inventory: [pipe()] } }), false, 'whole keywords only');
    assert.equal(whenHolds({ carrying: ['bone', 'PIPE'] }, { npc: { inventory: [pipe()] } }), true, 'any of a list');
    assert.equal(whenHolds({ carrying: 'pipe' }, {}), false, 'nobody to carry it');

    assert.throws(() => validateWhen({ carrying: [] }, 'x'), /"carrying" must be a keyword or a list/);
    assert.throws(
        () => validateWhen({ not: { smoking: true } }, 'x'),
        /"not" is wrong inside "not": unknown condition "smoking"/,
    );
    assert.doesNotThrow(() => validateWhen({ not: { carrying: 'pipe', phase: 'night' } }, 'x'));
}

// A "when" on a behavior is checked before its chance; labels give one NPC
// several of the same behavior
{
    const { world, npc, alice } = setUp({
        behaviors: {
            'act:gnaw': { chance: 1, when: { carrying: 'bone' }, does: ['emote gnaws excitedly on #bone.'] },
        },
    });
    assert.equal(hasBehavior('act:gnaw'), true);
    pulseNpc(npc, world, always);
    assert.equal(alice.socket.messages.length, 0, 'no bone, nothing to gnaw');
    npc.inventory.push(bone());
    pulseNpc(npc, world, always);
    assert.equal(lastMessage(alice), 'A yellow dog gnaws excitedly on a sun-bleached bone.');
}

// act runs its lines in order, as checked commands: gnaw, then drop
{
    const { world, street, npc, alice } = setUp({
        behaviors: {
            'act:release': {
                chance: 1,
                when: { carrying: 'bone' },
                does: ['emote gnaws briefly on #bone before releasing it.', 'drop bone'],
            },
        },
    });
    npc.inventory.push(bone());
    pulseNpc(npc, world, always);
    const seen = alice.socket.messages.map((m) => m.trim());
    assert.deepEqual(seen.slice(-2), [
        'A yellow dog gnaws briefly on a sun-bleached bone before releasing it.',
        'A yellow dog drops a sun-bleached bone.',
    ]);
    assert.deepEqual(names(street.inventory), ['a sun-bleached bone']);
    assert.deepEqual(npc.inventory, []);
}

// A line that moves nothing stops the rest
{
    const { world, npc, alice } = setUp({
        behaviors: { act: { chance: 1, does: ['drop bone', 'emote looks pleased with itself.'] } },
    });
    pulseNpc(npc, world, always);
    assert.equal(alice.socket.messages.length, 0);
}

// The pipe smoker: fetch the pipe from the worn pouch when it isn't in
// hand, smoke it when it is, and put it away (always) before bed
{
    const smoker = {
        behaviors: {
            'act:fetch': {
                chance: 1,
                when: { wearing: 'pouch', not: { carrying: 'pipe' } },
                does: ['get pipe pouch'],
            },
            'act:smoke': { chance: 1, when: { carrying: 'pipe' }, does: ['emote puffs on #pipe.'] },
        },
    };
    const { world, npc, alice } = setUp(smoker);
    npc.equipment.belt = pouch();
    npc.equipment.belt.inventory.push(pipe());

    pulseNpc(npc, world, always);
    assert.deepEqual(names(npc.inventory), ['a clay pipe']);
    assert.match(lastMessage(alice), /gets a clay pipe from a belt pouch\./);
    pulseNpc(npc, world, always);
    assert.equal(lastMessage(alice), 'A yellow dog puffs on a clay pipe.');

    npc.behaviors = {
        'act:stow': { chance: 1, when: { carrying: 'pipe', wearing: 'pouch' }, does: ['put pipe pouch'] },
    };
    pulseNpc(npc, world, always);
    assert.deepEqual(npc.inventory, []);
    assert.deepEqual(names(npc.equipment.belt.inventory), ['a clay pipe']);
    const count = alice.socket.messages.length;
    pulseNpc(npc, world, always);
    assert.equal(alice.socket.messages.length, count, 'nothing to stow now');
}

// Players reach into worn containers too
{
    const { world, alice } = setUp({});
    alice.equipment.belt = pouch();
    alice.inventory.push(pipe());
    assert.equal(put(world, ['pipe', 'pouch'], alice), 'You put a clay pipe in a belt pouch.');
    assert.equal(get(world, ['pipe', 'from', 'pouch'], alice), 'You get a clay pipe from a belt pouch.');
    assert.deepEqual(names(alice.inventory), ['a clay pipe']);
    alice.inventory.length = 0;

    // Worn first: a pouch on the belt wins over one in hand or on the floor
    const carried = pouch();
    carried.name = 'a spare pouch';
    alice.inventory.push(carried, pipe());
    assert.equal(put(world, ['pipe', 'pouch'], alice), 'You put a clay pipe in a belt pouch.');
    carried.inventory.push(pipe());
    assert.equal(get(world, ['pipe', 'pouch'], alice), 'You get a clay pipe from a belt pouch.');
    assert.equal(carried.inventory.length, 1, 'the carried pouch untouched');
    alice.inventory.length = 0;

    assert.equal(
        put(world, ['pouch', 'pouch'], alice),
        "You don't have that and don't see it here.",
        "a worn pouch isn't something you can put away",
    );
}

// Checked at load: act's lines must be its verbs; a "when" must be a real
// one; only an act that can get things makes the NPC one of each
{
    assert.throws(() => validateBehavior('act', { chance: 1 }, 'NPC "z/n"'), /"act" needs a non-empty "does" list/);
    assert.throws(
        () => validateBehavior('act:x', { does: ['emote hums.', 'give bone alice'] }, 'NPC "z/n"'),
        /NPC "z\/n"'s "act:x": "give bone alice" isn't one of say, emote, get, drop, put, wear, remove/,
    );
    assert.throws(() => validateBehavior('act', { does: ['quit'] }, 'x'), /isn't one of/);
    assert.doesNotThrow(() => validateBehavior('act', { does: ['em hums.', 'dro bone'] }, 'x'), 'abbreviations');
    assert.throws(
        () => validateBehavior('wander', { chance: 1, when: { smoking: true } }, 'NPC "z/n"'),
        /NPC "z\/n"'s "wander": unknown condition "smoking"/,
    );
    assert.equal(behaviorCollects('act:a', { does: ['emote hums.'] }), false);
    assert.equal(behaviorCollects('act:b', { does: ['emote sniffs.', 'get bone'] }), true);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'conditional-'));
    const dir = path.join(tmp, 'test', 'content');
    const zoneDir = path.join(dir, 'zones', 'town');
    fs.mkdirSync(zoneDir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'items.json'), '[]');
    fs.writeFileSync(path.join(zoneDir, 'zone.json'), JSON.stringify({ name: 'Town' }));
    fs.writeFileSync(
        path.join(zoneDir, 'rooms.json'),
        JSON.stringify([{ key: 'street', name: 'Street', isStartingRoom: true, npcs: ['dog', 'dog'] }]),
    );
    const load = (behaviors) => {
        fs.writeFileSync(path.join(zoneDir, 'npcs.json'), JSON.stringify([{ key: 'dog', name: 'a dog', behaviors }]));
        loadWorldData(new World(), dir);
    };
    try {
        assert.doesNotThrow(() => load({ 'act:hum': { chance: 1, does: ['emote hums.'] } }));
        assert.throws(() => load({ 'act:fetch': { chance: 1, does: ['get bone'] } }), /more than one place/);
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}
