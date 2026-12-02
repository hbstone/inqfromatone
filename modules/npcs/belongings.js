// What NPCs carry, kept across restarts (see ARCHITECTURE.md's "NPC
// belongings"). An NPC respawns from content every boot, starting with its
// "carries"; once what it carries has changed (it was given something, or
// gave something away), that's saved and replaces "carries" from then on,
// even if the content changes. Deleting the file goes back to "carries".
//
// One file per NPC beside its knowledge, saves/<game>/npcs/<id>.items.json:
// a list of items in Item's save format. Saved in the world checkpoint,
// just before the characters: stopped in between, an item a player handed
// an NPC is in both saves rather than neither (see
// modules/worldPersistence.js).
//
// Saved per NPC id, so the loader refuses two of the same NPC that could
// carry anything; each place needs its own near-identical NPC for now.
//
// Nothing marks an NPC's belongings as changed, since anything that moves
// items (give, and later NPCs' own actions) would have to remember to:
// each save compares them with what was last loaded or saved instead.
//
// A file that's there but can't be read (not JSON, not a list) is never
// saved over, like a player's (see modules/worldPersistence.js's
// saveCharacter): the NPC starts with its "carries", and what it gets
// isn't kept until someone fixes or removes the file.
import fs from 'fs';
import path from 'path';
import { Item } from '../Item.js';
import { readJsonFile, writeJsonAtomic } from '../atomicWrite.js';
import { npcsDir } from '../saveDirs.js';

const fileFor = (dir, npc) => path.join(dir, `${npc.templateId}.items.json`);
const snapshot = (npc) => JSON.stringify(npc.inventory.map((item) => item.toSaveData()));

/**
 * Give each NPC its saved belongings, if it has any. Call once at
 * startup, after loadWorldData.
 * @param {import("../World.js").World} world
 * @param {string} [dir] - Overridable for tests.
 */
export function loadNpcBelongings(world, dir = npcsDir()) {
    for (const npc of world.npcs) {
        const file = fileFor(dir, npc);
        const saved = readJsonFile(file);
        if (Array.isArray(saved)) {
            npc.inventory = saved.map(Item.fromSaveData);
        } else if (fs.existsSync(file)) {
            npc.belongingsUnreadable = true;
            console.warn(
                `${npc.templateId}'s saved belongings (${file}) can't be read. It starts with its content's "carries", and what it carries won't be saved until that file is fixed or removed.`,
            );
        }
        npc.savedBelongings = snapshot(npc);
    }
}

/**
 * Save the belongings of every NPC whose belongings changed. Part of the
 * world checkpoint (see modules/worldPersistence.js).
 * @param {import("../World.js").World} world
 * @param {string} [dir]
 */
export function saveNpcBelongings(world, dir) {
    for (const npc of world.npcs) {
        if (npc.belongingsUnreadable) {
            continue;
        }
        const now = snapshot(npc);
        // One that was never loaded (tests) is always saved.
        if (now === npc.savedBelongings) {
            continue;
        }
        writeJsonAtomic(fileFor(dir ?? npcsDir(), npc), JSON.parse(now));
        npc.savedBelongings = now;
    }
}
