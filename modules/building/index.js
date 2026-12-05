// Building verbs (see edits.js for where the building goes): one-line
// commands for now, live as they're typed. A game turns them on with
// "building": true in its games/<name>.json; until then they aren't
// registered, so they don't exist there, help included.
//
//   goto <room>                    go straight there (typed in full);
//                                  <room> as in room exit, below
//   dig <direction> <key> [name]   a new room that way, joined both
//                                  ways; zone/key digs into another zone
//                                  of this pack
//   room new <key> [name]          a room with no exits yet (zone/key
//                                  for another zone), and go there
//   room                           its id, zone, description (codes
//                                  showing), exits, indoors, build status
//   room name <text>
//   room desc <text>               {/ starts a new paragraph
//   room exit <direction> <room>   sets only this room's exit, not the
//                                  way back; <room> is named like an
//                                  exit in rooms.json (key, zone/key or
//                                  pack/zone/key)
//   room exit <direction> none     removes this room's exit that way
//   room indoors on|off            off for a courtyard in an indoor zone
//   zone                           this room's zone
//   zone new <key> <name>          a new zone in this pack, no rooms yet
//   build                          what's waiting to be exported
//   build undo                     your latest edit
//   build export                   into the packs' files
//
// No access levels yet: anyone in a game with building on can build.
import { escapeColors } from '../color.js';
import { registerCommand } from '../commands/registry.js';
import { OPPOSITES, movePlayer } from '../commands/move.js';
import { look } from '../commands/look.js';
import { KEY_PATTERN } from '../content/keys.js';
import { resolveRoomRef } from '../content/loadWorldData.js';
import { nameFor, tellRoom } from '../naming.js';
import { createBuilder } from './edits.js';

let builder = null;
let commandsRegistered = false;

/**
 * Turn building on for this game.
 * @param {Parameters<typeof createBuilder>[0]} options
 */
export function enableBuilding(options) {
    builder = createBuilder(options);
    if (!commandsRegistered) {
        registerCommand('goto', goto, { abbreviate: false }); // no surprise jumps from a stray "g"
        registerCommand('dig', dig);
        registerCommand('room', room, { lineBreaks: true }); // paragraphs in descriptions
        registerCommand('zone', zone);
        registerCommand('build', build, { abbreviate: false }); // export writes the packs' files
        commandsRegistered = true;
    }
}

// "n", "north", "No" -> "north"
function directionFrom(word = '') {
    const typed = word.toLowerCase();
    return typed ? Object.keys(OPPOSITES).find((direction) => direction.startsWith(typed)) : undefined;
}

const titleFromKey = (key) => key.charAt(0).toUpperCase() + key.slice(1).replace(/-/g, ' ');
const BAD_KEY = (key) => `"${key}" won't do as a key: use lowercase letters, digits and dashes.`;

// A room named the way content names one, from where the builder stands:
// exactly, never a guess.
function roomFrom(world, here, ref) {
    const [pack, zoneKey] = here.zone.split('/');
    return world.getRoomById(resolveRoomRef(ref, pack, zoneKey));
}

const NO_SUCH_ROOM = (ref) => `There's no room "${ref}" (a key in this zone, zone/key in this pack, or pack/zone/key).`;

function goto(world, args, character) {
    const [ref] = args;
    if (!ref) {
        return 'Usage: goto <room>';
    }
    const here = world.getRoomById(character.roomId);
    const there = roomFrom(world, here, ref);
    if (!there) {
        return NO_SUCH_ROOM(ref);
    }
    if (there === here) {
        return "You're already there.";
    }
    tellRoom(here, (viewer) => `${nameFor(character, viewer)} vanishes.`, [character]);
    character.presence = null;
    here.removeCharacter(character);
    there.addCharacter(character);
    tellRoom(there, (viewer) => `${nameFor(character, viewer)} appears.`, [character]);
    return look(world, [], character);
}

// Where a new room named "key" or "zone/key" would go, in this pack:
// { zoneId, key }, or { error } if it can't.
function newRoomSpot(world, here, target) {
    const [pack, hereZone] = here.zone.split('/');
    const parts = target.split('/');
    if (parts.length > 2) {
        return { error: 'New rooms go in this pack: give a key, or zone/key for another of its zones.' };
    }
    const [zoneKey, key] = parts.length === 2 ? parts : [hereZone, target];
    const zoneId = `${pack}/${zoneKey}`;
    if (!world.getZone(zoneId)) {
        return { error: `This pack has no zone "${zoneKey}". Make one with: zone new <key> <name>` };
    }
    if (!KEY_PATTERN.test(key ?? '')) {
        return { error: BAD_KEY(key ?? target) };
    }
    if (world.getRoomById(`${zoneId}/${key}`)) {
        return { error: `That zone already has a room "${key}".` };
    }
    return { zoneId, key };
}

function dig(world, args, character) {
    const [directionWord, target, ...nameWords] = args;
    const direction = directionFrom(directionWord);
    if (!direction || !target) {
        return 'Usage: dig <direction> <key> [name], or zone/key for another zone';
    }
    const here = world.getRoomById(character.roomId);
    if (here.exits[direction]) {
        return `There's already an exit ${direction}.`;
    }
    const { zoneId, key, error } = newRoomSpot(world, here, target);
    if (error) {
        return error;
    }
    const name = nameWords.join(' ') || titleFromKey(key);
    builder.dig(character, here, direction, OPPOSITES[direction], zoneId, key, name);
    return [`You dig ${direction}: ${name}.`, movePlayer(world, character, here, direction, OPPOSITES[direction])].join(
        '\n',
    );
}

// room new: a room with no way in or out yet, for an area that isn't
// ready to join the rest. You're taken there.
function newRoom(world, here, [target, ...nameWords], character) {
    if (!target) {
        return 'Usage: room new <key> [name], or zone/key for another zone';
    }
    const { zoneId, key, error } = newRoomSpot(world, here, target);
    if (error) {
        return error;
    }
    const name = nameWords.join(' ') || titleFromKey(key);
    builder.makeRoom(character, zoneId, key, name);
    const made = `Made ${name} [${zoneId}/${key}], with no exits yet.`;
    return [made, goto(world, [`${zoneId}/${key}`], character)].join('\n');
}

function room(world, args, character) {
    const here = world.getRoomById(character.roomId);
    const [what, ...rest] = args;
    const text = rest.join(' ');
    switch (what?.toLowerCase()) {
        case undefined:
            return describe(world, here);
        case 'name':
            if (!text) {
                return 'Usage: room name <text>';
            }
            builder.editRoom(character, here, { name: text }, `rename ${here.name} to ${text}`);
            return `Renamed: ${text}.`;
        case 'desc':
        case 'description':
            if (!text) {
                return 'Usage: room desc <text>';
            }
            builder.editRoom(character, here, { description: text }, `describe ${here.name}`);
            return `Description set:\n${text}`;
        case 'exit':
            return setExit(world, here, rest, character);
        case 'new':
            return newRoom(world, here, rest, character);
        case 'indoors':
            return setIndoors(here, rest[0], character);
        default:
            return 'Usage: room [new|name|desc|exit|indoors] ...';
    }
}

function setExit(world, here, [directionWord, target], character) {
    const direction = directionFrom(directionWord);
    if (!direction || !target) {
        return 'Usage: room exit <direction> <room|none>';
    }
    const exits = { ...here.exits };
    if (target.toLowerCase() === 'none') {
        if (!exits[direction]) {
            return `There's no exit ${direction}.`;
        }
        delete exits[direction];
        builder.editRoom(character, here, { exits }, `remove the exit ${direction} from ${here.name}`);
        return `Removed the exit ${direction}.`;
    }
    const to = roomFrom(world, here, target);
    if (!to) {
        return NO_SUCH_ROOM(target);
    }
    exits[direction] = to.id;
    builder.editRoom(character, here, { exits }, `exit ${direction} from ${here.name} to ${to.name}`);
    return `Exit ${direction} now leads to ${to.name}. (One way: set the way back from there.)`;
}

function setIndoors(here, word = '', character) {
    const wanted = { on: true, off: false }[word.toLowerCase()];
    if (wanted === undefined) {
        return 'Usage: room indoors on|off';
    }
    if (here.indoors === wanted) {
        return `${here.name} is already ${wanted ? 'indoors' : 'outdoors'}.`;
    }
    builder.editRoom(character, here, { indoors: wanted }, `make ${here.name} ${wanted ? 'indoors' : 'outdoors'}`);
    return `${here.name} is now ${wanted ? 'indoors' : 'outdoors'}.`;
}

const pendingNote = (id) => (builder.pending().includes(id) ? ' (changed, not exported yet)' : '');

function describe(world, here) {
    const zoneIndoors = world.getZone(here.zone)?.indoors;
    const exits = Object.entries(here.exits).map(([direction, id]) => `  ${direction}: ${id}`);
    return [
        `${escapeColors(here.name)} [${here.id}]${pendingNote(here.id)}`,
        `Description: ${here.description ? escapeColors(here.description) : '(none)'}`,
        `Indoors: ${here.indoors ? 'yes' : 'no'}${here.indoors === zoneIndoors ? ', like its zone' : ''}`,
        'Exits:',
        ...(exits.length ? exits : ['  none']),
    ].join('\n');
}

function zone(world, args, character) {
    const here = world.getRoomById(character.roomId);
    const [what, key, ...nameWords] = args;
    switch (what?.toLowerCase()) {
        case undefined: {
            const current = world.getZone(here.zone);
            const rooms = world.getAllRooms().filter((r) => r.zone === here.zone).length;
            return [
                `${escapeColors(current.name)} [${current.key}]${pendingNote(current.key)}`,
                `Rooms: ${rooms}. Indoors by default: ${current.indoors ? 'yes' : 'no'}.`,
            ].join('\n');
        }
        case 'new': {
            const name = nameWords.join(' ');
            if (!key || !name) {
                return 'Usage: zone new <key> <name>';
            }
            if (!KEY_PATTERN.test(key)) {
                return BAD_KEY(key);
            }
            const zoneId = `${here.zone.split('/')[0]}/${key}`;
            if (world.getZone(zoneId)) {
                return `This pack already has a zone "${key}".`;
            }
            builder.makeZone(character, zoneId, name);
            return `Made zone ${name} [${zoneId}]. It has no rooms yet: dig <direction> ${key}/<key> to make one.`;
        }
        default:
            return 'Usage: zone, or zone new <key> <name>';
    }
}

function build(world, args, character) {
    switch (args[0]?.toLowerCase()) {
        case undefined: {
            const pending = builder.pending();
            return pending.length
                ? [`Built or changed since the last export:`, ...pending.map((id) => `  ${id}`)].join('\n')
                : 'Nothing built since the last export.';
        }
        case 'undo':
            return builder.undo(character);
        case 'export': {
            const { written, kept } = builder.exportBuild();
            if (!written.length && !kept.length) {
                return 'Nothing to export.';
            }
            const lines = written.map((file) => `Wrote ${file}`);
            if (kept.length) {
                lines.push(`Not exported (no such pack or zone in this game): ${kept.join(', ')}`);
            }
            return lines.join('\n');
        }
        default:
            return 'Usage: build [undo|export]';
    }
}
