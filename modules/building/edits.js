// In-game building (OLC): what's been built in this game, kept apart from
// the packs until it's exported into them. Packs are shared between games
// and saves aren't (see ARCHITECTURE.md's "Saves"), so building in one game
// doesn't quietly change another; exporting writes it into the pack, where
// it can be reviewed and committed like any other content.
//
// The game's build file (saves/<game>/build.json) holds every room and
// zone touched since the last export, by World id, as its editable fields
// would be written in the pack (a room's exits relative to its zone; null
// for a field left to its default, like a room's "indoors" when it's the
// same as its zone's):
//
//   { "zones": { "starter/cellars": { "name": "The Cellars" } },
//     "rooms": { "starter/grounds/shed": { "name": "Shed",
//       "description": "", "exits": { "north": "courtyard" },
//       "indoors": true } } }
//
// At startup the loader lays these over the packs' zones and rooms
// (loadWorldData's zoneEdits and roomEdits), so what's built here is
// checked the same way a pack's content is. Edits are live: the world
// changes at once, and the file is written with every edit.
//
// Each builder can undo their own edits, latest first, while the server's
// up. An undo that would step over someone else's later change is refused
// rather than lost.
import fs from 'fs';
import path from 'path';
import { readJsonFile, writeJsonAtomic } from '../atomicWrite.js';
import { readJson } from '../content/readJson.js';
import { roomRefFrom, withEdit, withRoomEdits } from '../content/loadWorldData.js';

export const UNDO_MAX = 20;

const CONTENT_FILE = { indent: 4, finalNewline: true };

/**
 * A game's building from its file: { zones, rooms }. Missing is nothing
 * built yet. Unreadable stops the game: carrying on would overwrite it
 * with the next edit.
 * @param {string} file
 * @returns {{ zones: Record<string, object>, rooms: Record<string, object> }}
 */
export function readBuild(file) {
    if (!fs.existsSync(file)) {
        return { zones: {}, rooms: {} };
    }
    const build = readJsonFile(file);
    if (!build) {
        throw new Error(`The build file ${file} can't be read. Fix or move it before starting the game.`);
    }
    return { zones: build.zones ?? {}, rooms: build.rooms ?? {} };
}

// What can be built, and how each kind is read, written and taken back.
// Rooms come before zones: undoing removes a room before its zone.
const KINDS = {
    rooms: {
        get: (world, id) => world.getRoomById(id),
        live: (room) => ({
            name: room.name,
            description: room.description,
            exits: { ...room.exits },
            indoors: room.indoors,
        }),
        // As the pack would write it: exits relative to its zone, and
        // "indoors" only when it isn't the zone's
        content: (world, room) => {
            const [pack, zoneKey] = room.zone.split('/');
            return {
                name: room.name,
                description: room.description,
                exits: Object.fromEntries(
                    Object.entries(room.exits).map(([direction, id]) => [direction, roomRefFrom(id, pack, zoneKey)]),
                ),
                indoors: room.indoors === world.getZone(room.zone)?.indoors ? null : room.indoors,
            };
        },
        remove: (world, id) => world.removeRoom(id),
        // Why a room built in the edit can't be taken away yet, if it can't
        blocker: (world, room, undoing) => {
            if (room.characters.length || room.inventory.length) {
                return `${room.name} has someone or something in it.`;
            }
            const wayIn = world
                .getAllRooms()
                .some((other) => !undoing.has(other.id) && Object.values(other.exits).includes(room.id));
            return wayIn ? `another room has an exit to ${room.name}. Remove it first.` : null;
        },
    },
    zones: {
        get: (world, id) => world.getZone(id),
        live: (zone) => ({ name: zone.name, description: zone.description, indoors: zone.indoors }),
        content: (world, zone) => ({
            name: zone.name,
            description: zone.description || null,
            indoors: zone.indoors || null,
        }),
        remove: (world, id) => world.removeZone(id),
        blocker: (world, zone, undoing) =>
            world.getAllRooms().some((room) => room.zone === zone.key && !undoing.has(room.id))
                ? `${zone.name} has rooms in it.`
                : null,
    },
};

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * One game's building, live.
 * @param {{ world: import("../World.js").World, file: string,
 *   build?: { zones?: Record<string, object>, rooms?: Record<string, object> },
 *   contentDirs: Map<string, string> }} options - contentDirs: pack name
 *   -> its content/ folder, for export.
 */
export function createBuilder({ world, file, build = {}, contentDirs }) {
    build.zones ??= {};
    build.rooms ??= {};
    const undoBy = new Map(); // builder's name -> [{ label, before, after }]

    const save = () => writeJsonAtomic(file, build);

    // A new, empty room in a zone, indoors if the zone is
    function addRoom(zoneId, id, name) {
        const room = world.getRoomById(world.addRoom(name, '', id));
        room.zone = zoneId;
        room.indoors = world.getZone(zoneId).indoors;
        return room;
    }

    // Run one edit: remember what it touches as it was, apply it, write the
    // build file, and let its builder undo it.
    function change(builder, label, { rooms = [], zones = [] }, apply) {
        const touched = [...rooms.map((id) => ['rooms', id]), ...zones.map((id) => ['zones', id])];
        const before = touched.map(([kind, id]) => {
            const thing = KINDS[kind].get(world, id);
            return { kind, id, live: thing ? KINDS[kind].live(thing) : null, entry: build[kind][id] };
        });
        apply();
        for (const [kind, id] of touched) {
            build[kind][id] = KINDS[kind].content(world, KINDS[kind].get(world, id));
        }
        save();
        const after = touched.map(([kind, id]) => KINDS[kind].live(KINDS[kind].get(world, id)));
        const stack = undoBy.get(builder.name) ?? [];
        stack.push({ label, before, after });
        undoBy.set(builder.name, stack.slice(-UNDO_MAX));
    }

    return {
        /**
         * Change a room's name, description, exits (the whole set, by
         * World id) or whether it's indoors.
         * @param {object} builder - Who's building (for undo).
         * @param {object} room
         * @param {{ name?: string, description?: string, exits?: Record<string, string>, indoors?: boolean }} fields
         * @param {string} label - What the edit was, for undo's message.
         */
        editRoom(builder, room, fields, label) {
            change(builder, label, { rooms: [room.id] }, () => Object.assign(room, fields));
        },

        /**
         * A new room on its own, with no exits.
         * @param {object} builder
         * @param {string} zoneId - Its zone.
         * @param {string} key - Its key there (unused, valid).
         * @param {string} name
         */
        makeRoom(builder, zoneId, key, name) {
            const id = `${zoneId}/${key}`;
            change(builder, `make room ${name}`, { rooms: [id] }, () => addRoom(zoneId, id, name));
        },

        /**
         * A new room, joined to `from` both ways.
         * @param {object} builder
         * @param {object} from
         * @param {string} direction - From `from` to the new room.
         * @param {string} back - From the new room back.
         * @param {string} zoneId - The new room's zone (in `from`'s pack).
         * @param {string} key - Its key there (unused, valid).
         * @param {string} name
         * @returns {object} The new room.
         */
        dig(builder, from, direction, back, zoneId, key, name) {
            const id = `${zoneId}/${key}`;
            change(builder, `dig ${direction} to ${name}`, { rooms: [from.id, id] }, () => {
                const room = addRoom(zoneId, id, name);
                room.exits[back] = from.id;
                from.exits[direction] = id;
            });
            return world.getRoomById(id);
        },

        /**
         * A new zone, with no rooms yet (dig into it).
         * @param {object} builder
         * @param {string} zoneId - "pack/zone" (unused, valid).
         * @param {string} name
         */
        makeZone(builder, zoneId, name) {
            change(builder, `make zone ${name}`, { zones: [zoneId] }, () => world.addZone(zoneId, { name }));
        },

        /**
         * Undo this builder's latest edit. Refused, and dropped from their
         * list, if something in it has changed since. Refused for now, and
         * kept, if something it made can't be taken away yet (a room with
         * someone in it, or a way in from elsewhere; a zone with rooms).
         * @param {object} builder
         * @returns {string} What happened.
         */
        undo(builder) {
            const stack = undoBy.get(builder.name) ?? [];
            const last = stack.pop();
            if (!last) {
                return 'You have nothing to undo.';
            }
            const changed = last.before.find(({ kind, id }, i) => {
                const thing = KINDS[kind].get(world, id);
                return !thing || !same(last.after[i], KINDS[kind].live(thing));
            });
            if (changed) {
                const what = KINDS[changed.kind].get(world, changed.id)?.name ?? 'something in it';
                return `Can't undo "${last.label}": ${what} has been changed since. Change it back by hand.`;
            }
            const undoing = new Set(last.before.map((entry) => entry.id));
            for (const { kind, id } of last.before.filter((entry) => !entry.live)) {
                const blocker = KINDS[kind].blocker(world, KINDS[kind].get(world, id), undoing);
                if (blocker) {
                    stack.push(last); // can be put right, so it stays to be undone then
                    return `Can't undo "${last.label}" yet: ${blocker}`;
                }
            }

            for (const { kind, id, live, entry } of last.before) {
                if (live) {
                    Object.assign(KINDS[kind].get(world, id), live);
                } else {
                    KINDS[kind].remove(world, id);
                }
                if (entry === undefined) {
                    delete build[kind][id];
                } else {
                    build[kind][id] = entry;
                }
            }
            save();
            return `Undone: ${last.label}.`;
        },

        /** @returns {string[]} World ids of the zones and rooms built or changed since the last export. */
        pending() {
            return [...Object.keys(build.zones), ...Object.keys(build.rooms)];
        },

        /**
         * Write everything built into the packs' zone folders (zone.json
         * and rooms.json, made for a new zone), and start the build file
         * afresh. What belongs to a pack this game doesn't have stays in
         * the build file. Undo starts over too: what it would restore is
         * in the packs now.
         * @returns {{ written: string[], kept: string[] }} Files written, and
         *   ids left behind.
         */
        exportBuild() {
            const zoneOf = (roomId) => roomId.slice(0, roomId.lastIndexOf('/'));
            const zoneIds = new Set([...Object.keys(build.zones), ...Object.keys(build.rooms).map(zoneOf)]);
            const written = [];
            for (const zoneId of zoneIds) {
                const [pack, zoneKey] = zoneId.split('/');
                const contentDir = contentDirs.get(pack);
                if (!contentDir) {
                    continue;
                }
                const zoneDir = path.join(contentDir, 'zones', zoneKey);
                const zoneFile = path.join(zoneDir, 'zone.json');
                const roomsFile = path.join(zoneDir, 'rooms.json');
                const isNew = !fs.existsSync(zoneFile);
                if (isNew && !build.zones[zoneId]) {
                    continue; // rooms in a zone that's neither in the pack nor built: nowhere to put them
                }
                if (build.zones[zoneId]) {
                    writeJsonAtomic(
                        zoneFile,
                        withEdit(isNew ? {} : readJson(zoneFile), build.zones[zoneId]),
                        CONTENT_FILE,
                    );
                    written.push(zoneFile);
                    delete build.zones[zoneId];
                }
                const rooms = fs.existsSync(roomsFile) ? readJson(roomsFile) : [];
                if (isNew || Object.keys(build.rooms).some((id) => zoneOf(id) === zoneId)) {
                    writeJsonAtomic(roomsFile, withRoomEdits(rooms, zoneId, build.rooms), CONTENT_FILE);
                    written.push(roomsFile);
                    for (const id of Object.keys(build.rooms).filter((roomId) => zoneOf(roomId) === zoneId)) {
                        delete build.rooms[id];
                    }
                }
            }
            save();
            undoBy.clear();
            return { written, kept: this.pending() };
        },
    };
}
