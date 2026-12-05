// In-game building (OLC): what's been built in this game, kept apart from
// the packs until it's exported into them. Packs are shared between games
// and saves aren't (see ARCHITECTURE.md's "Saves"), so building in one game
// doesn't quietly change another; exporting writes it into the pack, where
// it can be reviewed and committed like any other content.
//
// The game's build file (saves/<game>/build.json) holds every room touched
// since the last export, by World id, as its editable fields would be
// written in the pack's rooms.json (exits relative to the room's zone):
//
//   { "rooms": { "starter/grounds/cellar": { "name": "Cellar",
//       "description": "", "exits": { "north": "courtyard" } } } }
//
// At startup the loader lays these over the packs' rooms
// (loadWorldData's roomEdits, see withRoomEdits), so a room built here is
// checked the same way a pack's is. Edits are live: the room changes at
// once, and the file is written with every edit.
//
// Each builder can undo their own edits, latest first, while the server's
// up. An undo that would step over someone else's later change to the
// same room is refused rather than lost.
import fs from 'fs';
import path from 'path';
import { readJsonFile, writeJsonAtomic } from '../atomicWrite.js';
import { readJson } from '../content/readJson.js';
import { roomRefFrom, withRoomEdits } from '../content/loadWorldData.js';

export const UNDO_MAX = 20;

/**
 * A game's building from its file: { rooms }. Missing is nothing built
 * yet. Unreadable stops the game: carrying on would overwrite it with the
 * next edit.
 * @param {string} file
 * @returns {{ rooms: Record<string, object> }}
 */
export function readBuild(file) {
    if (!fs.existsSync(file)) {
        return { rooms: {} };
    }
    const build = readJsonFile(file);
    if (!build) {
        throw new Error(`The build file ${file} can't be read. Fix or move it before starting the game.`);
    }
    return { rooms: build.rooms ?? {} };
}

// What a room looks like as content: name, description, and exits written
// relative to its zone.
function asContent(room) {
    const [pack, zoneKey] = room.zone.split('/');
    return {
        name: room.name,
        description: room.description,
        exits: Object.fromEntries(
            Object.entries(room.exits).map(([direction, id]) => [direction, roomRefFrom(id, pack, zoneKey)]),
        ),
    };
}

const liveFields = (room) => ({ name: room.name, description: room.description, exits: { ...room.exits } });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * One game's building, live.
 * @param {{ world: import("../World.js").World, file: string,
 *   build?: { rooms: Record<string, object> },
 *   contentDirs: Map<string, string> }} options - contentDirs: pack name
 *   -> its content/ folder, for export.
 */
export function createBuilder({ world, file, build = { rooms: {} }, contentDirs }) {
    const undoBy = new Map(); // builder's name -> [{ label, before, after }]

    const save = () => writeJsonAtomic(file, build);

    // Run one edit to these rooms: remember them as they were, apply it,
    // write the build file, and let its builder undo it.
    function change(builder, label, ids, apply) {
        const before = ids.map((id) => {
            const room = world.getRoomById(id);
            return { id, room: room ? liveFields(room) : null, entry: build.rooms[id] };
        });
        apply();
        for (const id of ids) {
            build.rooms[id] = asContent(world.getRoomById(id));
        }
        save();
        const after = ids.map((id) => liveFields(world.getRoomById(id)));
        const stack = undoBy.get(builder.name) ?? [];
        stack.push({ label, before, after });
        undoBy.set(builder.name, stack.slice(-UNDO_MAX));
    }

    return {
        /**
         * Change a room's name, description or exits (exits: the whole
         * set, by World id).
         * @param {object} builder - Who's building (for undo).
         * @param {object} room
         * @param {{ name?: string, description?: string, exits?: Record<string, string> }} fields
         * @param {string} label - What the edit was, for undo's message.
         */
        editRoom(builder, room, fields, label) {
            change(builder, label, [room.id], () => Object.assign(room, fields));
        },

        /**
         * A new room in `from`'s zone, joined to it both ways.
         * @param {object} builder
         * @param {object} from
         * @param {string} direction - From `from` to the new room.
         * @param {string} back - From the new room back.
         * @param {string} key - The new room's key in its zone (unused, valid).
         * @param {string} name
         * @returns {object} The new room.
         */
        dig(builder, from, direction, back, key, name) {
            const id = `${from.zone}/${key}`;
            change(builder, `dig ${direction} to ${name}`, [from.id, id], () => {
                const room = world.getRoomById(world.addRoom(name, '', id));
                room.zone = from.zone;
                room.indoors = world.getZone(from.zone)?.indoors ?? false;
                room.exits[back] = from.id;
                from.exits[direction] = id;
            });
            return world.getRoomById(id);
        },

        /**
         * Undo this builder's latest edit. Refused, and dropped from their
         * list, if a room in it has changed since. Refused for now, and
         * kept, if a room it built has anyone or anything in it, or a way
         * in from elsewhere.
         * @param {object} builder
         * @returns {string} What happened.
         */
        undo(builder) {
            const stack = undoBy.get(builder.name) ?? [];
            const last = stack.pop();
            if (!last) {
                return 'You have nothing to undo.';
            }
            const changed = last.before
                .map(({ id }) => world.getRoomById(id))
                .find((room, i) => !room || !same(last.after[i], liveFields(room)));
            if (changed !== undefined) {
                const what = changed ? changed.name : 'a room in it';
                return `Can't undo "${last.label}": ${what} has been changed since. Change it back by hand.`;
            }
            // These two can be put right, so the edit stays to be undone then
            const built = last.before.filter((entry) => !entry.room).map((entry) => world.getRoomById(entry.id));
            const occupied = built.find((room) => room.characters.length || room.inventory.length);
            if (occupied) {
                stack.push(last);
                return `Can't undo "${last.label}" yet: ${occupied.name} has someone or something in it.`;
            }
            const restored = new Set(last.before.map((entry) => entry.id));
            const wayIn = built.find((room) =>
                world
                    .getAllRooms()
                    .some((other) => !restored.has(other.id) && Object.values(other.exits).includes(room.id)),
            );
            if (wayIn) {
                stack.push(last);
                return `Can't undo "${last.label}" yet: another room has an exit to ${wayIn.name}. Remove it first.`;
            }

            for (const { id, room, entry } of last.before) {
                if (room) {
                    Object.assign(world.getRoomById(id), room);
                } else {
                    world.removeRoom(id);
                }
                if (entry === undefined) {
                    delete build.rooms[id];
                } else {
                    build.rooms[id] = entry;
                }
            }
            save();
            return `Undone: ${last.label}.`;
        },

        /** @returns {string[]} World ids of the rooms built or changed since the last export. */
        pendingRooms() {
            return Object.keys(build.rooms);
        },

        /**
         * Write everything built into the packs' rooms.json files, and
         * start the build file afresh. Rooms of a pack this game doesn't
         * have stay in the build file. Undo starts over too: what it would
         * restore is in the packs now.
         * @returns {{ written: string[], kept: string[] }} Files written, and
         *   room ids left behind.
         */
        exportBuild() {
            const zones = new Set(Object.keys(build.rooms).map((id) => id.slice(0, id.lastIndexOf('/'))));
            const written = [];
            for (const zoneId of zones) {
                const [pack, zoneKey] = zoneId.split('/');
                const contentDir = contentDirs.get(pack);
                const roomsFile = contentDir && path.join(contentDir, 'zones', zoneKey, 'rooms.json');
                if (!roomsFile || !fs.existsSync(roomsFile)) {
                    continue;
                }
                writeJsonAtomic(roomsFile, withRoomEdits(readJson(roomsFile), zoneId, build.rooms), {
                    indent: 4,
                    finalNewline: true,
                });
                written.push(roomsFile);
                for (const id of Object.keys(build.rooms)) {
                    if (id.startsWith(`${zoneId}/`)) {
                        delete build.rooms[id];
                    }
                }
            }
            save();
            undoBy.clear();
            return { written, kept: Object.keys(build.rooms) };
        },
    };
}
