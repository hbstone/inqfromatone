// `sayto <someone> <message>` - say something to one person, out loud. The
// room hears it (unlike `whisper`) and sees who it was meant for:
//
//   You say to a mustachioed bartender, "The stage is running late."
//   A mustachioed bartender nods.
//
// An NPC answers it like a question, a moment later (see
// modules/npcs/dialogue.js's hearTold and answerInTurn): a topic it
// mentions gets that topic's line, or a higher tier's answer; anything
// else gets a nod (its toldReply). One
// that keeps hearsay also remembers it and can repeat it when asked (see
// modules/npcs/knowledge.js); only what's said straight to it counts, not
// talk it happens to be near. Whispers aren't taken in for now: something
// said in confidence shouldn't be passed on to anyone who asks.
import { emit } from '../events.js';
import { findCharacter, nameFor, tellRoom } from '../naming.js';
import { answerInTurn, hearTold } from '../npcs/dialogue.js';
import { formatSpeech } from './say.js';

const USAGE = 'Usage: sayto <someone> <message>';

export const sayto = (world, args, character) => {
    const [targetName, ...rest] = args;
    const raw = rest.join(' ').trim();
    if (!targetName || !raw) {
        return USAGE;
    }
    const room = world.getRoomById(character.roomId);
    const target = findCharacter(character, room.others(character), targetName);
    if (!target) {
        return `You don't see ${targetName} here.`;
    }

    const message = formatSpeech(raw);
    if (target.isNpc) {
        answerInTurn(hearTold(target, character, message, { room }), {
            world,
            npc: target,
            speaker: character,
            room,
            heard: message,
            kind: 'say',
        });
    }
    tellRoom(
        room,
        (viewer) =>
            `${nameFor(character, viewer)} says to ${viewer === target ? 'you' : nameFor(target, viewer)}, "${message}"`,
        [character],
    );
    // For NPCs following the conversation (see modules/npcs/conversation.js)
    emit('speech', { room, speaker: character, kind: 'say', text: message, to: target });
    return `You say to ${nameFor(target, character)}, "${message}"`;
};
