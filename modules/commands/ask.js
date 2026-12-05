// `ask <someone> about <topic>` ("about" is optional). The room sees the
// question. An NPC answers from the topics in its content (see
// modules/npcs/dialogue.js); a player answers however they like, with say.
//
// The room sees the question now and the NPC's answer a moment later, in
// its turn (see modules/npcs/dialogue.js's answerInTurn), as long as the
// NPC and the asker are both still there to have the conversation. A
// question the NPC escalates to a higher brain tier (see
// modules/npcs/switchboard.js) is answered when that tier is done, and the
// NPC remembers what it said (see modules/npcs/knowledge.js).
import { emit } from '../events.js';
import { findCharacter, nameFor, tellRoom } from '../naming.js';
import { answerFor, answerInTurn } from '../npcs/dialogue.js';

const USAGE = 'Usage: ask <someone> about <topic>';

export const ask = (world, args, character) => {
    const [targetName, ...rest] = args;
    const topicWords = rest[0]?.toLowerCase() === 'about' ? rest.slice(1) : rest;
    // As typed, minus closing punctuation: "the card game?" -> "the card game"
    const topic = topicWords.join(' ').replace(/[\s?.!]+$/, '');
    if (!targetName) {
        return USAGE;
    }

    const room = world.getRoomById(character.roomId);
    const others = room.others(character);
    const target = findCharacter(character, others, targetName);
    if (!target) {
        return `You don't see ${targetName} here.`;
    }
    if (!topic) {
        return `Ask ${nameFor(target, character)} about what?`;
    }

    if (target.isNpc) {
        answerInTurn(answerFor(target, topic, { asker: character, room }), {
            world,
            npc: target,
            speaker: character,
            room,
            heard: topic,
        });
    }
    tellRoom(
        room,
        (viewer) =>
            `${nameFor(character, viewer)} asks ${viewer === target ? 'you' : nameFor(target, viewer)} about ${topic}.`,
        [character],
    );
    // For NPCs following the conversation (see modules/npcs/conversation.js)
    emit('speech', { room, speaker: character, kind: 'ask', text: topic, to: target });
    return `You ask ${nameFor(target, character)} about ${topic}.`;
};
