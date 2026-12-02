// `give <item> [to] <someone>`. Only the giver decides an item changes
// hands: nobody, player or NPC, can take something from someone else
// (that would be a `steal`, which doesn't exist).
//
// An NPC takes things only if its content says it "accepts" them, since
// what it's given is kept (see modules/npcs/belongings.js). One that
// noticed reacts (see modules/npcs/dialogue.js's hearGiven): its
// givenReply, or a higher tier's answer a moment later. Slipped into its
// pocket unnoticed, or while it's asleep, it just has it.
import { capitalizeFirst } from '../color.js';
import { emit } from '../events.js';
import { noticesIn, tellNoticed } from '../notice.js';
import { canSense } from '../senses.js';
import { sendTo } from '../utils.js';
import { findCharacter, nameFor } from '../naming.js';
import { resolveItemToken, formatItemList, previewMatch } from '../itemSearch.js';
import { moveMatches } from '../stacking.js';
import { answerLines, answerNowOrLater, hearGiven } from '../npcs/dialogue.js';

export const give = (world, args, character) => {
    const itemToken = args[0];
    const recipientName = args.slice(1).join(' ').replace(/^to /i, '');
    const room = world.getRoomById(character.roomId);

    if (!itemToken || !recipientName) {
        return 'Usage: give (keyword) [to] (target)';
    }

    const { matches, error } = resolveItemToken(itemToken, [character.inventory]);
    if (error) {
        return error;
    }
    if (matches.length === 0) {
        return "You can't find that.";
    }

    // Find the recipient in the current room
    const recipient = findCharacter(character, room.characters, recipientName);

    if (!recipient) {
        return "You can't find them.";
    }

    if (recipient.isNpc && !recipient.accepts) {
        return `${nameFor(recipient, character)} doesn't take it.`;
    }

    const message = formatItemList(matches.map(previewMatch));
    moveMatches(matches, recipient.inventory);

    // The recipient and the room, each if they notice (see
    // modules/notice.js): someone sneaking can slip a thing into a pocket
    // unnoticed.
    const notices = noticesIn(room, character, 'give');
    // The NPC's reaction belongs to the give: whoever missed a quiet one
    // misses the thanks too, now or from a higher tier later. Anyone who
    // missed it only for not seeing still hears it.
    const audience = (viewer) =>
        notices.get(viewer) !== 'unnoticed' || (!canSense(viewer, 'sight') && canSense(viewer, 'hearing'));
    const reaction =
        recipient.isNpc && notices.get(recipient) !== 'unnoticed'
            ? answerNowOrLater(hearGiven(recipient, character, message, { room }), {
                  world,
                  npc: recipient,
                  speaker: character,
                  room,
                  heard: message,
                  kind: 'given',
                  audience,
              })
            : null;
    const reactionTo = (viewer) =>
        reaction ? answerLines(recipient, reaction, viewer, character).map(capitalizeFirst).join('\n') : '';

    // Those who noticed get the give and then the reaction, in one message.
    tellNoticed(
        notices,
        (viewer) =>
            viewer === recipient
                ? `${nameFor(character, recipient)} gives you ${message}.`
                : `${nameFor(character, viewer)} gives ${message} to ${nameFor(recipient, viewer)}.`,
        { then: reactionTo },
    );
    // For NPCs following the conversation (see modules/npcs/conversation.js):
    // the give, for those who saw it, then any reaction.
    emit('speech', {
        room,
        speaker: character,
        kind: 'give',
        text: message,
        to: recipient,
        audience: (npc) => notices.get(npc) !== 'unnoticed',
    });
    if (reaction) {
        for (const [viewer, outcome] of notices) {
            if (outcome === 'unnoticed' && viewer !== recipient && audience(viewer)) {
                sendTo(viewer, reactionTo(viewer));
            }
        }
        emit('speech', { room, speaker: recipient, kind: 'answer', answer: reaction, to: character, audience }); // see conversation.js
    }
    return [capitalizeFirst(`You give ${message} to ${nameFor(recipient, character)}.`), reactionTo(character)]
        .filter(Boolean)
        .join('\n');
};
