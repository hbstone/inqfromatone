// The "scavenge" behavior (modules/npcs/index.js): an NPC picks up things
// lying in its room with certain keywords, through a real `get`.
import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { World } from '../modules/World.js';
import { Npc } from '../modules/Npc.js';
import { Item } from '../modules/Item.js';
import '../modules/npcs/index.js';
import '../modules/commands/index.js';
import { pulseNpc, validateBehavior, behaviorCollects } from '../modules/npcs/behaviors.js';
import { itemTokenFor } from '../modules/itemSearch.js';
import { loadWorldData } from '../modules/content/loadWorldData.js';
import { makeCharacter, lastMessage } from './helpers.js';

const DOG = {
    id: 'test/town/dog',
    name: 'a yellow dog',
    keywords: ['dog'],
    behaviors: { scavenge: { chance: 1, keywords: ['bone', 'Scrap'] } },
};

function setUp(template = DOG) {
    const world = new World();
    world.addRoom('Street', 'A street.', 'test/town/street');
    const street = world.getRoomById('test/town/street');
    const dog = new Npc(template, street.id);
    world.npcs.push(dog);
    const alice = makeCharacter('Alice');
    street.addCharacter(dog);
    street.addCharacter(alice);
    return { world, street, dog, alice };
}

const names = (items) => items.map((i) => i.name);
const always = () => 0; // every chance fires

// A token finds exactly that item: its first keyword, numbered when an
// earlier one matches it too (fuzzily, as resolveItemToken does)
{
    const keyring = new Item('a keyring', '', ['keyring']);
    const key = new Item('a key', '', ['key']);
    const plain = new Item('a thing', '', []);
    const items = [keyring, key, plain];
    assert.equal(itemTokenFor(items, keyring), 'keyring');
    assert.equal(itemTokenFor(items, key), '2.key', '"keyring" matches "key" too');
    assert.equal(itemTokenFor([key, keyring], key), 'key');
    assert.equal(itemTokenFor(items, plain), null, 'no keywords, no token');
    assert.equal(itemTokenFor([keyring], key), null, 'not in the list');
}

// Picks up a matching thing lying here, seen like a player's get; only an
// exact keyword counts, and it leaves the rest
{
    const { world, street, dog, alice } = setUp();
    street.inventory.push(
        new Item('a boneless chop', '', ['boneless', 'chop']),
        new Item('a hat', '', ['hat']),
        new Item('a sun-bleached bone', '', ['sun-bleached', 'bone']),
    );
    pulseNpc(dog, world, always);
    assert.deepEqual(names(dog.inventory), ['a sun-bleached bone']);
    assert.deepEqual(names(street.inventory), ['a boneless chop', 'a hat']);
    assert.equal(lastMessage(alice), 'A yellow dog picks up a sun-bleached bone.');
    assert.equal(street.dirty, true, 'the room saves without it');

    // Nothing more it wants: the pulse goes to its other behaviors
    pulseNpc(dog, world, always);
    assert.deepEqual(names(dog.inventory), ['a sun-bleached bone']);
}

// Keywords in content are matched case-insensitively
{
    const { world, street, dog } = setUp();
    street.inventory.push(new Item('a scrap of meat', '', ['scrap', 'meat']));
    pulseNpc(dog, world, always);
    assert.deepEqual(names(dog.inventory), ['a scrap of meat']);
}

// Never from a person, and not while it can't see
{
    const { world, dog, alice } = setUp();
    alice.inventory.push(new Item('a bone', '', ['bone']));
    pulseNpc(dog, world, always);
    assert.deepEqual(names(alice.inventory), ['a bone']);
    assert.deepEqual(dog.inventory, []);

    const sleepy = setUp({ ...DOG, senses: { sight: false } });
    sleepy.street.inventory.push(new Item('a bone', '', ['bone']));
    pulseNpc(sleepy.dog, sleepy.world, always);
    assert.deepEqual(sleepy.dog.inventory, []);
}

// Checked at load: it needs keywords; and it collects, so the NPC can carry
// things
{
    assert.throws(
        () => validateBehavior('scavenge', { chance: 0.2 }, 'NPC "z/dog"'),
        /NPC "z\/dog"'s "scavenge" needs a non-empty "keywords" list/,
    );
    assert.throws(() => validateBehavior('scavenge', { keywords: [] }, 'x'), /non-empty "keywords"/);
    assert.doesNotThrow(() => validateBehavior('scavenge', { keywords: ['bone'] }, 'x'));
    assert.doesNotThrow(() => validateBehavior('wander', { chance: 0.1 }, 'x'), 'no check of its own');
    assert.equal(behaviorCollects('scavenge'), true);
    assert.equal(behaviorCollects('wander'), false);
}

// The loader: a bad scavenge fails at startup, in a routine post too; and
// a scavenger, which can end up carrying things, is one of each
{
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scavenge-'));
    const dir = path.join(tmp, 'test', 'content');
    const zoneDir = path.join(dir, 'zones', 'town');
    fs.mkdirSync(zoneDir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'items.json'), '[]');
    fs.writeFileSync(path.join(zoneDir, 'zone.json'), JSON.stringify({ name: 'Town' }));
    const load = (npc, npcs = ['dog']) => {
        fs.writeFileSync(
            path.join(zoneDir, 'rooms.json'),
            JSON.stringify([{ key: 'street', name: 'Street', isStartingRoom: true, npcs }]),
        );
        fs.writeFileSync(path.join(zoneDir, 'npcs.json'), JSON.stringify([{ key: 'dog', name: 'a dog', ...npc }]));
        loadWorldData(new World(), dir);
    };
    try {
        assert.throws(() => load({ behaviors: { scavenge: { chance: 1 } } }), /NPC "test\/town\/dog"'s "scavenge"/);
        assert.throws(
            () => load({ routine: [{ from: 0, at: 'street', behaviors: { scavenge: {} } }] }),
            /routine post 1's "scavenge"/,
        );
        assert.throws(
            () => load({ behaviors: { scavenge: { chance: 1, keywords: ['bone'] } } }, ['dog', 'dog']),
            /listed in more than one place/,
        );
        assert.doesNotThrow(() => load({ behaviors: { wander: { chance: 1 } } }, ['dog', 'dog']));
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
}
