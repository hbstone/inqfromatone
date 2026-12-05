// Shared test fixtures. Look here before writing another fake socket.
import { Character } from '../modules/Character.js';
import { MAX_ANSWER_DELAY_MS } from '../modules/npcs/answerQueue.js';
import { advance } from '../modules/scheduler.js';

const settle = () => new Promise(setImmediate);

/**
 * Let the next NPC answer in each NPC's queue arrive (see
 * modules/npcs/answerQueue.js): settle what's pending, step the scheduler
 * past the answer delay, settle again. One answer per NPC per call; a
 * higher tier the test answers by hand needs answering first.
 */
export async function nextAnswer() {
    await settle();
    advance(MAX_ANSWER_DELAY_MS);
    await settle();
}

/**
 * Run a command addressed to an NPC (ask, sayto), wait for its answer, and
 * return what the character saw last: the answer, if there was one.
 * @param {Function} command - e.g. ask
 * @param {object} world
 * @param {string[]} args
 * @param {object} character - Who runs it.
 */
export async function npcReply(command, world, args, character) {
    command(world, args, character);
    await nextAnswer();
    return lastMessage(character);
}

/**
 * A socket that records what's written to it (`messages`) and whether it
 * was closed (`ended`).
 */
export function fakeSocket() {
    const socket = { messages: [], ended: false };
    socket.write = (msg) => socket.messages.push(msg);
    socket.end = () => {
        socket.ended = true;
    };
    return socket;
}

/**
 * A connected Character with a fakeSocket.
 * @param {string} name
 * @param {object} [props] - Extra fields to set, e.g. { shortDesc }.
 */
export function makeCharacter(name, props = {}) {
    const character = new Character(name, `${name}, a tester.`);
    Object.assign(character, props);
    character.socket = fakeSocket();
    return character;
}

/**
 * The last message a character was sent, without writeToSocket's CRLF
 * framing, and with internal line breaks as plain \n. A prompt redrawn
 * since (a bare "> ", see utils.js's writePrompt) doesn't count.
 */
export function lastMessage(character) {
    const messages = character.socket.messages.filter((m) => m.endsWith('\r\n'));
    return messages[messages.length - 1].replace(/^\r\n/, '').replace(/\r\n$/, '').replace(/\r\n/g, '\n');
}
