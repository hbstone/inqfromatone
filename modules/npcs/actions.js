// What a higher brain tier can have an NPC do, not just say (see
// ARCHITECTURE.md's "NPC actions"): at most one action per answer, from
// the verbs its content lists, run as a typed command through runCommand,
// so the game checks it exactly as it would a player's.
//
//   "actions": ["give", "get", "drop"]
//
// Only verbs from NPC_VERBS can be listed. Each one stays within what
// nobody may do to someone else's things (no taking from a person until
// there's a `steal`):
//
//   give  something it carries, only to whoever it's answering
//   get   something lying in the room (not from a container)
//   drop  something it carries
//
// The tier names the item by a keyword it was shown (see brainContext.js);
// this builds the command line from it. Anything that doesn't check out (a
// verb it doesn't have, an item token that isn't one, someone it can't
// name) is dropped, and a command that fails ("You can't find that.")
// changes nothing. Either way the NPC's words have already been said, so
// the prompt asks it not to describe an action as done.
import { runCommand } from '../commands/runCommand.js';
import { findCharacter, keywordsFor } from '../naming.js';

export const NPC_VERBS = Object.freeze(['give', 'get', 'drop']);

// An item token as typed: a keyword, maybe with an ordinal or count
// ("letter", "2.key", "3*arrow").
const ITEM_TOKEN = /^[\p{L}\p{N}'-]+(?:[.*][\p{L}\p{N}'-]+)?$/u;
const ITEM_TOKEN_MAX = 40;

/**
 * Check an NPC's "actions" as written in content.
 * @param {unknown} actions
 * @param {string} npcId
 */
export function validateActions(actions, npcId) {
    if (actions === undefined) {
        return;
    }
    if (!Array.isArray(actions) || !actions.every((verb) => typeof verb === 'string')) {
        throw new Error(`NPC "${npcId}": "actions" must be a list of verbs.`);
    }
    const unknown = actions.filter((verb) => !NPC_VERBS.includes(verb));
    if (unknown.length > 0) {
        throw new Error(
            `NPC "${npcId}" lists actions it can't have: ${unknown.join(', ')} (only ${NPC_VERBS.join(', ')}).`,
        );
    }
}

/**
 * A keyword `npc` can type that finds `subject` here, or null if every one
 * of them finds someone else first.
 */
function tokenFor(npc, subject, room) {
    const others = room.others(npc);
    return keywordsFor(subject, npc).find((keyword) => findCharacter(npc, others, keyword) === subject) ?? null;
}

/**
 * The command line for an action, or null if it doesn't check out.
 * @param {object} npc
 * @param {{ verb: string, item: string }} action
 * @param {{ asker: object, room: object }} context
 * @returns {string|null}
 */
export function actionLine(npc, action, { asker, room }) {
    const { verb, item } = action ?? {};
    if (!npc.actions?.includes(verb) || typeof item !== 'string') {
        return null;
    }
    const token = item.trim().toLowerCase();
    if (!ITEM_TOKEN.test(token) || token.length > ITEM_TOKEN_MAX) {
        return null;
    }
    if (verb !== 'give') {
        return `${verb} ${token}`;
    }
    const to = asker && tokenFor(npc, asker, room);
    return to ? `give ${token} ${to}` : null;
}

/**
 * Have an NPC do what a higher tier chose, as a typed command limited to
 * its "actions".
 * @param {object} world
 * @param {object} npc
 * @param {{ verb: string, item: string }} action
 * @param {{ asker: object, room: object }} context
 * @returns {string|null} What the NPC saw of it ("You give a pen to a
 *   bearded man."), if it did something, else null.
 */
export function performAction(world, npc, action, context) {
    const line = actionLine(npc, action, context);
    if (!line) {
        return null;
    }
    const before = JSON.stringify(npc.inventory.map((i) => i.toSaveData()));
    const result = runCommand(world, npc, line, { allowed: npc.actions });
    const changed = JSON.stringify(npc.inventory.map((i) => i.toSaveData())) !== before;
    return changed && typeof result === 'string' ? result : null;
}
