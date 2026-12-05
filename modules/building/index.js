// Building verbs (see edits.js for where the building goes): one-line
// commands for now, live as they're typed. A game turns them on with
// "building": true in its games/<name>.json; until then they aren't
// registered, so they don't exist there, help included.
//
//   dig <direction> <key> [name]   a new room that way, joined both ways
//   room                           its id, description (codes showing),
//                                  exits and build status
//   room name <text>
//   room desc <text>               {/ starts a new paragraph
//   room exit <direction> <room>   sets only this room's exit, not the
//                                  way back; <room> is named like an
//                                  exit in rooms.json (key, zone/key or
//                                  pack/zone/key)
//   room exit <direction> none     removes this room's exit that way
//   build                          what's waiting to be exported
//   build undo                     your latest edit
//   build export                   into the packs' rooms.json files
//
// No access levels yet: anyone in a game with building on can build.
import { escapeColors } from '../color.js';
import { registerCommand } from '../commands/registry.js';
import { OPPOSITES, movePlayer } from '../commands/move.js';
import { KEY_PATTERN } from '../content/keys.js';
import { resolveRoomRef } from '../content/loadWorldData.js';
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
        registerCommand('dig', dig);
        registerCommand('room', room, { lineBreaks: true }); // paragraphs in descriptions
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

function dig(world, args, character) {
    const [directionWord, key, ...nameWords] = args;
    const direction = directionFrom(directionWord);
    if (!direction || !key) {
        return 'Usage: dig <direction> <key> [name]';
    }
    const here = world.getRoomById(character.roomId);
    if (here.exits[direction]) {
        return `There's already an exit ${direction}.`;
    }
    if (!KEY_PATTERN.test(key)) {
        return `"${key}" won't do as a key: use lowercase letters, digits and dashes.`;
    }
    if (world.getRoomById(`${here.zone}/${key}`)) {
        return `This zone already has a room "${key}".`;
    }
    const name = nameWords.join(' ') || titleFromKey(key);
    builder.dig(character, here, direction, OPPOSITES[direction], key, name);
    return [`You dig ${direction}: ${name}.`, movePlayer(world, character, here, direction, OPPOSITES[direction])].join(
        '\n',
    );
}

function room(world, args, character) {
    const here = world.getRoomById(character.roomId);
    const [what, ...rest] = args;
    const text = rest.join(' ');
    switch (what?.toLowerCase()) {
        case undefined:
            return describe(here);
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
        default:
            return 'Usage: room [name|desc|exit] ...';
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
    const [pack, zoneKey] = here.zone.split('/');
    const to = world.getRoomById(resolveRoomRef(target, pack, zoneKey));
    if (!to) {
        return `There's no room "${target}" (a key in this zone, zone/key in this pack, or pack/zone/key).`;
    }
    exits[direction] = to.id;
    builder.editRoom(character, here, { exits }, `exit ${direction} from ${here.name} to ${to.name}`);
    return `Exit ${direction} now leads to ${to.name}. (One way: set the way back from there.)`;
}

function describe(here) {
    const pending = builder.pendingRooms().includes(here.id) ? ' (changed, not exported yet)' : '';
    const exits = Object.entries(here.exits).map(([direction, id]) => `  ${direction}: ${id}`);
    return [
        `${escapeColors(here.name)} [${here.id}]${pending}`,
        `Description: ${here.description ? escapeColors(here.description) : '(none)'}`,
        'Exits:',
        ...(exits.length ? exits : ['  none']),
    ].join('\n');
}

function build(world, args, character) {
    switch (args[0]?.toLowerCase()) {
        case undefined: {
            const pending = builder.pendingRooms();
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
