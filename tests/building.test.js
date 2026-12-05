// In-game building (modules/building/): live edits, the game's build file,
// loading it over the packs, undo and export.
import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import '../modules/commands/index.js';
import { World } from '../modules/World.js';
import { runCommand } from '../modules/commands/runCommand.js';
import { loadWorldData, roomRefFrom, withRoomEdits } from '../modules/content/loadWorldData.js';
import { readBuild } from '../modules/building/edits.js';
import { enableBuilding } from '../modules/building/index.js';
import { stripColors } from '../modules/color.js';
import { makeCharacter } from './helpers.js';

const ROOMS = [
    { key: 'gate', name: 'Gate', description: 'A gate.', exits: { north: 'lane' }, isStartingRoom: true },
    { key: 'lane', name: 'Lane', description: 'A lane.', exits: { south: 'gate' } },
];

// A pack "testpack" with one zone, "yard"; a fresh build file
function setUp() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'building-'));
    const contentDir = path.join(tmp, 'testpack', 'content');
    const zoneDir = path.join(contentDir, 'zones', 'yard');
    fs.mkdirSync(zoneDir, { recursive: true });
    fs.writeFileSync(path.join(zoneDir, 'zone.json'), JSON.stringify({ name: 'Yard' }));
    fs.writeFileSync(path.join(zoneDir, 'rooms.json'), JSON.stringify(ROOMS));
    const file = path.join(tmp, 'build.json');
    const start = () => {
        const world = new World();
        const build = readBuild(file);
        loadWorldData(world, [contentDir], { roomEdits: build.rooms, zoneEdits: build.zones });
        enableBuilding({ world, file, build, contentDirs: new Map([['testpack', contentDir]]) });
        return world;
    };
    const world = start();
    const alice = makeCharacter('Alice');
    const bob = makeCharacter('Bob');
    for (const c of [alice, bob]) {
        world.getRoomById('testpack/yard/gate').addCharacter(c);
    }
    return { world, alice, bob, file, start, contentDir, roomsFile: path.join(zoneDir, 'rooms.json') };
}

const run = (world, character, line) => runCommand(world, character, line);

// References both ways
{
    assert.equal(roomRefFrom('p/z/k', 'p', 'z'), 'k');
    assert.equal(roomRefFrom('p/y/k', 'p', 'z'), 'y/k');
    assert.equal(roomRefFrom('q/z/k', 'p', 'z'), 'q/z/k');
    assert.deepEqual(
        withRoomEdits([{ key: 'a', name: 'A', items: ['x'] }], 'p/z', {
            'p/z/a': { name: 'Aye' },
            'p/z/b': { name: 'Bee' },
            'p/other/c': { name: 'Sea' },
        }),
        [
            { key: 'a', name: 'Aye', items: ['x'] },
            { key: 'b', name: 'Bee' },
        ],
    );
    assert.deepEqual(
        withRoomEdits([{ key: 'a', name: 'A', indoors: false }], 'p/z', { 'p/z/a': { indoors: null } }),
        [{ key: 'a', name: 'A' }],
        'null takes a field away',
    );
}

// dig: a new room in this zone, joined both ways, and you're in it; the
// build file has both rooms as content would write them
{
    const { world, alice, file } = setUp();
    const out = run(world, alice, 'dig w shed The Shed');
    assert.match(out, /^You dig west: The Shed\.\nYou move west to/);
    const shed = world.getRoomById('testpack/yard/shed');
    assert.equal(alice.roomId, shed.id);
    assert.deepEqual(shed.exits, { east: 'testpack/yard/gate' });
    assert.equal(world.getRoomById('testpack/yard/gate').exits.west, shed.id);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).rooms, {
        'testpack/yard/gate': {
            name: 'Gate',
            description: 'A gate.',
            exits: { north: 'lane', west: 'shed' },
            indoors: null,
        },
        'testpack/yard/shed': { name: 'The Shed', description: '', exits: { east: 'gate' }, indoors: null },
    });

    assert.equal(run(world, alice, 'dig east x'), "There's already an exit east.");
    assert.match(run(world, alice, 'dig north Bad_Key'), /won't do as a key/);
    run(world, alice, 'east');
    assert.equal(run(world, alice, 'dig south lane'), 'That zone already has a room "lane".');
    assert.match(run(world, alice, 'dig south cellar'), /^You dig south: Cellar\./, 'named after its key');
}

// room: name, description (paragraphs kept), exits; and the whole lot
// comes back at the next start, laid over the pack
{
    const { world, alice, start } = setUp();
    run(world, alice, 'room name Old Gate');
    run(world, alice, 'room desc Iron bars.{/Rust everywhere.');
    assert.match(run(world, alice, 'room exit e lane'), /^Exit east now leads to Lane\. \(One way/);
    assert.equal(run(world, alice, 'room exit north none'), 'Removed the exit north.');
    assert.equal(run(world, alice, 'room exit north nowhere').startsWith(`There's no room "nowhere"`), true);
    assert.equal(
        run(world, alice, 'room'),
        'Old Gate [testpack/yard/gate] (changed, not exported yet)\n' +
            'Description: Iron bars.{{/Rust everywhere.\n' + // shows {/ once rendered
            'Indoors: no, like its zone\n' +
            'Exits:\n  east: testpack/yard/lane',
    );
    assert.equal(run(world, alice, 'room indoors on'), 'Old Gate is now indoors.');
    assert.equal(run(world, alice, 'room indoors on'), 'Old Gate is already indoors.');
    assert.match(run(world, alice, 'room'), /\nIndoors: yes\n/);

    const gate = start().getRoomById('testpack/yard/gate');
    assert.equal(gate.indoors, true);
    assert.equal(gate.name, 'Old Gate');
    assert.equal(gate.description, 'Iron bars.{/Rust everywhere.');
    assert.deepEqual(gate.exits, { east: 'testpack/yard/lane' });
}

// Undo: your own latest edit, back as it was, in the build file too
{
    const { world, alice, file } = setUp();
    assert.equal(run(world, alice, 'build undo'), 'You have nothing to undo.');
    run(world, alice, 'room desc Changed.');
    assert.equal(run(world, alice, 'build undo'), 'Undone: describe Gate.');
    assert.equal(world.getRoomById('testpack/yard/gate').description, 'A gate.');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).rooms, {});
}

// Undoing a dig takes the room away, unless someone's in it or a way in
// was made from elsewhere
{
    const { world, alice, bob } = setUp();
    run(world, alice, 'dig w shed');
    assert.equal(
        run(world, alice, 'build undo'),
        'Can\'t undo "dig west to Shed" yet: Shed has someone or something in it.',
    );

    run(world, alice, 'east');
    run(world, bob, 'north');
    run(world, bob, 'room exit west shed'); // the lane's west, to the shed
    assert.match(run(world, alice, 'build undo'), /yet: another room has an exit to Shed\. Remove it first\.$/);

    run(world, bob, 'room exit west none');
    assert.equal(run(world, alice, 'build undo'), 'Undone: dig west to Shed.', 'kept until it could be');
    assert.equal(world.getRoomById('testpack/yard/shed'), null);
    assert.equal(world.getRoomById('testpack/yard/gate').exits.west, undefined);
}

// Undo won't step over someone else's later change to the same room
{
    const { world, alice, bob } = setUp();
    run(world, alice, 'room name Alice Gate');
    run(world, bob, 'room name Bob Gate');
    assert.match(run(world, alice, 'build undo'), /Bob Gate has been changed since/);
    assert.equal(world.getRoomById('testpack/yard/gate').name, 'Bob Gate');
    assert.equal(run(world, alice, 'build undo'), 'You have nothing to undo.', 'dropped');
    assert.equal(run(world, bob, 'build undo'), 'Undone: rename Alice Gate to Bob Gate.');
}

// Export writes the pack's rooms.json (its other fields untouched), empties
// the build file, and starts undo over
{
    const { world, alice, file, start, roomsFile } = setUp();
    run(world, alice, 'dig w shed');
    assert.equal(
        run(world, alice, 'build'),
        'Built or changed since the last export:\n  testpack/yard/gate\n  testpack/yard/shed',
    );
    assert.match(run(world, alice, 'build export'), /^Wrote .*rooms\.json$/);
    assert.equal(run(world, alice, 'build'), 'Nothing built since the last export.');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).rooms, {});
    assert.equal(run(world, alice, 'build undo'), 'You have nothing to undo.');

    const written = fs.readFileSync(roomsFile, 'utf8');
    assert.ok(written.endsWith('}\n]\n'), 'indented 4, final newline');
    assert.deepEqual(JSON.parse(written), [
        { ...ROOMS[0], exits: { north: 'lane', west: 'shed' } },
        ROOMS[1],
        { key: 'shed', name: 'Shed', description: '', exits: { east: 'gate' } },
    ]);
    assert.equal(start().getRoomById('testpack/yard/shed').exits.east, 'testpack/yard/gate');
    assert.equal(run(world, alice, 'build export'), 'Nothing to export.');
}

// goto: exactly the room named, typed in full; the rooms see you go and
// arrive, and you see where you are
{
    const { world, alice, bob } = setUp();
    assert.equal(stripColors(run(world, alice, 'goto lane')).split('\n')[0], 'Lane');
    assert.equal(alice.roomId, 'testpack/yard/lane');
    assert.match(bob.socket.messages.join('\n'), /Alice vanishes\./);
    assert.equal(run(world, alice, 'goto lane'), "You're already there.");
    assert.match(run(world, alice, 'goto la'), /^There's no room "la"/, 'no guessing');
    assert.match(stripColors(run(world, alice, 'goto testpack/yard/gate')), /^Gate\n/);
    assert.equal(run(world, alice, 'got lane'), "I don't understand that command.", 'no abbreviation');
}

// zone new, then dig into it: a zone with no rooms, then its first room;
// undo takes them back in turn
{
    const { world, alice, file } = setUp();
    assert.match(run(world, alice, 'zone'), /^Yard \[testpack\/yard\]\nRooms: 2\. Indoors by default: no\.$/);
    assert.equal(
        run(world, alice, 'zone new cellars The Cellars'),
        'Made zone The Cellars [testpack/cellars]. It has no rooms yet: dig <direction> cellars/<key> to make one.',
    );
    assert.equal(run(world, alice, 'zone new cellars Again'), 'This pack already has a zone "cellars".');
    assert.match(run(world, alice, 'dig d nowhere/pit'), /Usage|no zone/);
    assert.match(run(world, alice, 'dig w attic/loft'), /^This pack has no zone "attic"/);
    assert.match(run(world, alice, 'dig w cellars/stair Cellar Stair'), /^You dig west: Cellar Stair\./);
    assert.equal(alice.roomId, 'testpack/cellars/stair');
    assert.deepEqual(world.getRoomById('testpack/cellars/stair').exits, { east: 'testpack/yard/gate' });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).rooms['testpack/cellars/stair'].exits, {
        east: 'yard/gate',
    });

    run(world, alice, 'east');
    assert.equal(run(world, alice, 'build undo'), 'Undone: dig west to Cellar Stair.');
    assert.equal(run(world, alice, 'build undo'), 'Undone: make zone The Cellars.');
    assert.equal(world.getZone('testpack/cellars'), null);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { zones: {}, rooms: {} });
}

// room new: a room with no way in, for building an area before joining it
// up; you're taken there, and undo takes it away once you've left
{
    const { world, alice, bob, start } = setUp();
    run(world, alice, 'zone new cellars The Cellars');
    const out = stripColors(run(world, alice, 'room new cellars/stair Cellar Stair'));
    assert.match(out, /^Made Cellar Stair \[testpack\/cellars\/stair\], with no exits yet\.\nCellar Stair\n/);
    const stair = world.getRoomById('testpack/cellars/stair');
    assert.equal(alice.roomId, stair.id);
    assert.deepEqual(stair.exits, {});
    assert.match(bob.socket.messages.join('\n'), /Alice vanishes\./);
    assert.equal(run(world, alice, 'room new stair'), 'That zone already has a room "stair".');
    assert.match(run(world, alice, 'room new'), /^Usage: room new/);

    assert.equal(start().getRoomById('testpack/cellars/stair').name, 'Cellar Stair', 'saved like any other');
}
{
    const { world, alice } = setUp();
    run(world, alice, 'room new shed');
    assert.match(run(world, alice, 'build undo'), /yet: Shed has someone or something in it/);
    run(world, alice, 'goto gate');
    assert.equal(run(world, alice, 'build undo'), 'Undone: make room Shed.');
    assert.equal(world.getRoomById('testpack/yard/shed'), null);
}

// A zone made in-game, and its rooms, come back at the next start
{
    const { world, alice, start } = setUp();
    run(world, alice, 'zone new cellars The Cellars');
    run(world, alice, 'dig w cellars/stair Cellar Stair');
    const again = start();
    assert.equal(again.getZone('testpack/cellars').name, 'The Cellars');
    assert.equal(again.getRoomById('testpack/cellars/stair').zone, 'testpack/cellars');
}

// Undoing a zone waits while it has rooms someone else dug there
{
    const { world, alice, bob } = setUp();
    run(world, alice, 'zone new cellars The Cellars');
    run(world, bob, 'dig w cellars/stair');
    assert.equal(
        run(world, alice, 'build undo'),
        'Can\'t undo "make zone The Cellars" yet: The Cellars has rooms in it.',
    );
}

// Export of a new zone makes its folder: zone.json and rooms.json
{
    const { world, alice, contentDir, start } = setUp();
    run(world, alice, 'zone new cellars The Cellars');
    run(world, alice, 'dig w cellars/stair');
    run(world, alice, 'room indoors on');
    const out = run(world, alice, 'build export');
    assert.equal(out.split('\n').length, 3, out); // the yard's rooms, the cellars' zone and rooms
    const cellars = path.join(contentDir, 'zones', 'cellars');
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cellars, 'zone.json'), 'utf8')), { name: 'The Cellars' });
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cellars, 'rooms.json'), 'utf8')), [
        { key: 'stair', name: 'Stair', description: '', exits: { east: 'yard/gate' }, indoors: true },
    ]);
    assert.equal(start().getRoomById('testpack/cellars/stair').indoors, true);
}

// An unreadable build file stops the game rather than being overwritten
{
    const { file } = setUp();
    fs.writeFileSync(file, '{ not json');
    const errors = console.error;
    console.error = () => {};
    try {
        assert.throws(() => readBuild(file), /can't be read/);
    } finally {
        console.error = errors;
    }
}

console.log('All tests passed');
