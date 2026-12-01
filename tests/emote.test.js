import assert from 'assert/strict';
import { World } from '../modules/World.js';
import { Item } from '../modules/Item.js';
import { emote, emoteParts, perceivedEmote } from '../modules/commands/emote.js';
import { on } from '../modules/events.js';
import { makeCharacter, lastMessage } from './helpers.js';

function setUpRoom() {
    const world = new World();
    const room = world.getRoomById(world.addRoom('Room', 'A room.'));
    const alice = makeCharacter('Alice');
    const baeron = makeCharacter('Baeron');
    room.addCharacter(alice);
    room.addCharacter(baeron);
    return { world, room, alice, baeron };
}

// Basic broadcast: everyone, actor included, gets "Name <text>." (third person)
{
    const { world, alice, baeron } = setUpRoom();
    const result = emote(world, ['shrugs'], alice);
    assert.equal(result, 'Alice shrugs.');
    assert.equal(lastMessage(baeron), 'Alice shrugs.');
}

// Trailing period only added when the text ends in a letter or number -
// same rule as say, but the text itself is never capitalized (it's glued
// onto the character's name, not standing alone)
{
    const { world, alice } = setUpRoom();
    assert.equal(emote(world, ['grins?'], alice), 'Alice grins?');
    assert.equal(emote(world, ['counts', 'to', '5'], alice), 'Alice counts to 5.');
    assert.equal(emote(world, ['is', 'not', 'shouting'], alice), 'Alice is not shouting.', 'no forced capitalization');
}

// @keyword resolves to a character's real name, searched in the room
{
    const { world, alice, baeron } = setUpRoom();
    const result = emote(world, ['waves', 'at', '@baeron'], alice);
    assert.equal(result, 'Alice waves at Baeron.');
    assert.equal(lastMessage(baeron), 'Alice waves at Baeron.');
}

// #keyword resolves to an item's real name, searched in the actor's
// inventory first, then the room floor
{
    const { world, alice } = setUpRoom();
    const heldBrick = new Item('a 1 lb brick', 'A brick.', ['brick', 'one'], { size: 'small', weight: 1 });
    alice.inventory.push(heldBrick);

    assert.equal(emote(world, ['hefts', '#brick'], alice), 'Alice hefts a 1 lb brick.');
}

{
    const { world, room, alice } = setUpRoom();
    const floorKey = new Item('a rusty key', 'A key.', ['rusty', 'key']);
    room.inventory.push(floorKey);

    assert.equal(emote(world, ['points', 'at', '#key'], alice), 'Alice points at a rusty key.');
}

// Unresolved targets fall back to "someone"/"something" rather than
// failing the whole emote
{
    const { world, alice } = setUpRoom();
    const result = emote(world, ['waves', '#nothing', 'at', '@nobody'], alice);
    assert.equal(result, 'Alice waves something at someone.');
}

// Trailing punctuation on a target token is preserved after substitution
{
    const { world, alice } = setUpRoom();
    assert.equal(emote(world, ['looks', 'at', '@baeron,', 'sighing'], alice), 'Alice looks at Baeron, sighing.');
}

// A lone "@"/"#" with nothing after isn't treated as a target token
{
    const { world, alice } = setUpRoom();
    assert.equal(
        emote(world, ['mutters', '@', '#'], alice),
        'Alice mutters @ #',
        'ends in "#", so no period is added either',
    );
}

// No args at all is rejected, not sent as an empty emote
{
    const { world, alice } = setUpRoom();
    assert.equal(emote(world, [], alice), 'Emote what?');
}

// #2.pouch resolves the ordinal by real name
{
    const { world, room, alice } = setUpRoom();
    room.inventory.push(
        new Item('a red pouch', 'A pouch.', ['pouch'], {
            size: 'small',
            weight: 0.5,
            container: { maxItemSize: 'small', capacityWeight: 5 },
        }),
        new Item('a blue pouch', 'A pouch.', ['pouch'], {
            size: 'small',
            weight: 0.5,
            container: { maxItemSize: 'small', capacityWeight: 5 },
        }),
    );

    assert.equal(
        emote(world, ['tucks', 'a', 'hand', 'into', '#2.pouch'], alice),
        'Alice tucks a hand into a blue pouch.',
    );
}

// #3*brick resolves the cardinal as a grouped "xN" list, same as get/put
{
    const { world, room, alice } = setUpRoom();
    room.inventory.push(
        new Item('a 0.5 lb brick', 'A brick.', ['brick'], { size: 'small', weight: 0.5 }),
        new Item('a 0.5 lb brick', 'A brick.', ['brick'], { size: 'small', weight: 0.5 }),
        new Item('a 0.5 lb brick', 'A brick.', ['brick'], { size: 'small', weight: 0.5 }),
    );

    assert.equal(
        emote(world, ['juggles', '#3*brick'], alice),
        'Alice juggles a 0.5 lb brick (x3)',
        'ends in ")", so no period is added',
    );
}

// A qualified # asking for more than exists fails the *whole* emote -
// nothing broadcasts, the actor gets the "there aren't N..." message,
// unlike the unqualified soft-fallback case above
{
    const { world, room, alice, baeron } = setUpRoom();
    room.inventory.push(
        new Item('a pouch', 'A pouch.', ['pouch'], {
            size: 'small',
            weight: 0.5,
            container: { maxItemSize: 'small', capacityWeight: 5 },
        }),
    );
    const before = baeron.socket.messages.length;

    const result = emote(world, ['tucks', 'a', 'hand', 'into', '#2.pouch'], alice);

    assert.equal(result, 'There aren\'t 2 things matching "pouch" here.');
    assert.equal(baeron.socket.messages.length, before, 'nothing should have been broadcast to the room');
}

// Same failure with zero matches at all, and with a cardinal qualifier
{
    const { world, alice } = setUpRoom();
    assert.equal(emote(world, ['looks', 'for', '#2.pouch'], alice), 'There aren\'t 2 things matching "pouch" here.');
    assert.equal(emote(world, ['gathers', '#3*brick'], alice), 'There aren\'t 3 things matching "brick" here.');
}

// @/# matching is fuzzy (substring) - "@bae" finds Baeron, "#bri" finds
// a brick
{
    const { world, room, alice } = setUpRoom();
    room.inventory.push(new Item('a 0.5 lb brick', 'A brick.', ['brick', 'half'], { size: 'small', weight: 0.5 }));

    assert.equal(emote(world, ['waves', 'at', '@bae'], alice), 'Alice waves at Baeron.');
    assert.equal(emote(world, ['hefts', '#bri'], alice), 'Alice hefts a 0.5 lb brick.');
}

// Quoted is said, the rest is done, in order; several quotes, quotes
// mid-phrase, curly quotes and an unclosed quote all split the same way.
// Apostrophes don't open a quote.
{
    const LONG =
        'walks slowly toward her, heavy boots echoing about the room. "For you, the day I graced your village ' +
        'was the most important day of your life." He pauses for a languid breath. "But for me, it was Tuesday."';
    assert.deepEqual(emoteParts(LONG), [
        { said: false, text: 'walks slowly toward her, heavy boots echoing about the room.' },
        { said: true, text: 'For you, the day I graced your village was the most important day of your life.' },
        { said: false, text: 'He pauses for a languid breath.' },
        { said: true, text: 'But for me, it was Tuesday.' },
    ]);
    assert.deepEqual(emoteParts('shrugs, "Sure," and turns away.'), [
        { said: false, text: 'shrugs,' },
        { said: true, text: 'Sure,' },
        { said: false, text: 'and turns away.' },
    ]);
    assert.deepEqual(emoteParts('“Hush,” she breathes.'), [
        { said: true, text: 'Hush,' },
        { said: false, text: 'she breathes.' },
    ]);
    assert.deepEqual(emoteParts('clutches her pearls. "Well, I never'), [
        { said: false, text: 'clutches her pearls.' },
        { said: true, text: 'Well, I never' },
    ]);
    assert.deepEqual(emoteParts("fills the dog's bowl."), [{ said: false, text: "fills the dog's bowl." }]);
    assert.deepEqual(emoteParts('waves. ""'), [{ said: false, text: 'waves.' }]);

    // Each sense gets its part: seeing marks each run of speech, hearing
    // keeps only the speech (from someone unseen), neither gets nothing
    const parts = emoteParts(LONG);
    assert.deepEqual(perceivedEmote(parts, { sees: true, hears: true }), { parts });
    assert.deepEqual(perceivedEmote(parts, { sees: true, hears: false }), {
        parts: [parts[0], { unheard: true }, parts[2], { unheard: true }],
    });
    assert.deepEqual(perceivedEmote(parts, { sees: false, hears: true }), {
        heard: 'For you, the day I graced your village was the most important day of your life. … But for me, it was Tuesday.',
        unseen: true,
    });
    assert.equal(perceivedEmote(parts, { sees: false, hears: false }), null);
    assert.equal(
        perceivedEmote(emoteParts('waves.'), { sees: false, hears: true }),
        null,
        'nothing said: nothing heard',
    );

    // "…" only where something happened between two quotes; back-to-back
    // quotes are one unheard remark
    const twice = emoteParts('"Hi." "Bye." and leaves.');
    assert.deepEqual(perceivedEmote(twice, { sees: false, hears: true }), { heard: 'Hi. Bye.', unseen: true });
    assert.deepEqual(perceivedEmote(twice, { sees: true, hears: false }), {
        parts: [{ unheard: true }, { said: false, text: 'and leaves.' }],
    });
}

// A name resolved from @ or # is never split for quotes, even if content
// gave it some; what the player typed around it still is
{
    const { world, room, alice, baeron } = setUpRoom();
    room.inventory.push(new Item('a sign reading "Keep Out"', 'A sign.', ['sign']));
    const parts = [];
    on('speech', (speech) => parts.push(speech.parts(baeron))); // the last emote in this file
    assert.equal(
        emote(world, ['points', 'at', '#sign.', '"Can', 'you', 'read?"'], alice),
        'Alice points at a sign reading "Keep Out". "Can you read?"',
    );
    assert.deepEqual(parts, [
        [
            { said: false, text: 'points at a sign reading "Keep Out".' },
            { said: true, text: 'Can you read?' },
        ],
    ]);
}

console.log('All tests passed');
