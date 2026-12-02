// `sayto <someone> <message>` - say something to one person, out loud. The
// room hears it (unlike `whisper`) and sees who it was meant for:
//
//   You say to a mustachioed bartender, "The stage is running late."
//   A mustachioed bartender nods.
//
// An NPC answers it like a question (see modules/npcs/dialogue.js's
// hearTold): a topic it mentions gets that topic's line, or a higher tier's
// answer a moment later; anything else gets a nod (its toldReply). One
// that keeps hearsay also remembers it and can repeat it when asked (see
// modules/npcs/knowledge.js); only what's said straight to it counts, not
// talk it happens to be near. Whispers aren't taken in for now: something
// said in confidence shouldn't be passed on to anyone who asks.
import { capitalizeFirst } from '../color.js';
import { emit } from '../events.js';
import { findCharacter, nameFor, tellRoom } from '../naming.js';
import { answerLines, answerNowOrLater, hearTold } from '../npcs/dialogue.js';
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
    const reaction = target.isNpc
        ? answerNowOrLater(hearTold(target, character, message, { room }), {
              world,
              npc: target,
              speaker: character,
              room,
              heard: message,
              kind: 'say',
          })
        : null;
    // One block per viewer: the line, then the NPC's reaction, if any.
    const block = (line, viewer) =>
        [line, ...(reaction ? answerLines(target, reaction, viewer, character) : [])].map(capitalizeFirst).join('\n');

    tellRoom(
        room,
        (viewer) =>
            block(
                `${nameFor(character, viewer)} says to ${viewer === target ? 'you' : nameFor(target, viewer)}, "${message}"`,
                viewer,
            ),
        [character],
    );
    // For NPCs following the conversation (see modules/npcs/conversation.js)
    emit('speech', { room, speaker: character, kind: 'say', text: message, to: target });
    if (reaction) {
        emit('speech', { room, speaker: target, kind: 'answer', answer: reaction, to: character });
    }
    return block(`You say to ${nameFor(target, character)}, "${message}"`, character);
};
