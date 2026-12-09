// The login/character-creation conversation: name -> password -> creation
// steps. The steps are core's (a description for new characters, and a
// short description when recognition is on, see modules/recognition/),
// then any packs add (modules/creation.js). Returning characters are asked
// only steps that say they're needed, like a short description for someone
// who predates recognition. Pulled out of game.js so it can be tested
// against a throwaway World and save directory - game.js loads the real
// world and starts timers on import.
import { capitalizeFirst, stripColors } from './color.js';
import { look } from './commands/look.js';
import { emit } from './events.js';
import { guard } from './guard.js';
import { creationSteps } from './creation.js';
import { initializeCharacterStats } from './content/loadStatDefinitions.js';
import { findInWorldCharacter, takeOverConnection } from './connection.js';
import { writeToSocket, setInputHidden } from './utils.js';
import { hashPassword, verifyPassword } from './auth.js';
import { characterExists, loadCharacterState, saveCharacterState } from '../data.js';
import { isRecognitionEnabled, validateShortDesc } from './recognition/index.js';

// Letters and spaces only: character names become part of a filesystem
// path (see data.js), so this is a real allowlist, not just cosmetic.
const NAME_PATTERN = /^[A-Za-z][A-Za-z ]{1,31}$/;

// Wrong passwords allowed per connection before it's closed - a cheap
// brake on someone scripting guesses over telnet.
const MAX_PASSWORD_ATTEMPTS = 3;

const SHORT_DESC_PROMPT =
    'Enter a short description - how people who don\'t know you yet will see you, like "a bearded man" or "a wiry young woman":';

// Core's creation steps, shaped like a pack's (see modules/creation.js) and
// always asked before them.
const CORE_STEPS = [
    {
        key: 'description',
        prompt: 'Enter a description for your character:',
        answer(character, input) {
            if (!input) {
                return { retry: 'Description cannot be blank.' };
            }
            character.description = input;
        },
    },
    {
        key: 'shortdesc',
        prompt: SHORT_DESC_PROMPT,
        needed: (character) => isRecognitionEnabled() && !character.shortDesc,
        answer(character, input) {
            const result = validateShortDesc(input, character.name);
            if (result.error) {
                return { retry: result.error };
            }
            character.shortDesc = result.value;
            if (!character.new) {
                return { note: `Strangers will see you as "${result.value}".` };
            }
        },
    },
];

const allSteps = () => [...CORE_STEPS, ...creationSteps()];

// With no `needed`, a step is for new characters only.
function applies(step, character) {
    if (!step.needed) {
        return Boolean(character.new);
    }
    return guard(`creation step "${step.key}" (needed)`, () => Boolean(step.needed(character)), false);
}

function promptOf(step, character) {
    return guard(
        `creation step "${step.key}" (prompt)`,
        () => (typeof step.prompt === 'function' ? step.prompt(character) : step.prompt),
        null,
    );
}

const lines = (...parts) => parts.filter(Boolean).join('\n');

/**
 * Build the login handler for one world.
 * @param {{ world: import("./World.js").World, startingRoomKey: string, charactersDir?: string }} options -
 *   charactersDir is overridable for tests.
 * @returns {(socket: object, input: string) => (string|undefined)}
 */
export function createLoginHandler({ world, startingRoomKey, charactersDir }) {
    // Typed input is hidden exactly while the next thing asked for is a
    // password. Synced after every step instead of toggled at each place
    // the stage changes, so no path (wrong password, reconnect, unreadable
    // save, ...) can leave a player typing blind.
    return function handleLogin(socket, input) {
        const response = loginStep(socket, input);
        setInputHidden(socket, socket.character.stage === 'password');
        return response;
    };

    function loginStep(socket, input) {
        const character = socket.character;

        // Handle name input
        if (character.stage === 'name') {
            // Color codes are welcome in most input/output (see modules/color.js),
            // but not here: the name becomes a filename and a keyword-matching
            // key (data.js, Character#setName), so it needs to stay within
            // NAME_PATTERN's plain letters-and-spaces allowlist. Stripping
            // first - rather than rejecting outright - means a name typed or
            // pasted with color codes in it still goes through, just without
            // them, instead of failing on a confusing "letters and spaces only"
            // error.
            const stripped = stripColors(input);

            if (!stripped) {
                return "Name cannot be blank. Please enter your character's name:";
            }

            // Only the first letter - "rhaehan" becomes "Rhaehan", but a
            // deliberately-lowercase second word (e.g. a last name) is left
            // exactly as typed, not title-cased.
            const name = capitalizeFirst(stripped);

            if (!NAME_PATTERN.test(name)) {
                return "Names may only contain letters and spaces (2-32 characters). Please enter your character's name:";
            }

            if (characterExists(name, charactersDir)) {
                character.setName(name);
                character.stage = 'password';
                return 'Enter your password:';
            } else {
                character.setName(name);
                character.stage = 'password';
                character.new = true;
                return 'Creating a new character. Enter a password:';
            }
        }

        // Handle password input
        if (character.stage === 'password') {
            if (!input) {
                return 'Password cannot be blank. Please enter your password:';
            }

            // A new character's password is only held in memory until the
            // creation steps finish - nothing is written to disk until the
            // character is complete, so a dropped connection mid-creation
            // can't leave a half-made save behind.
            if (character.new) {
                character.pendingPasswordHash = hashPassword(input);
                // Stats first, so a pack's step can adjust them (a
                // background, a roll).
                initializeCharacterStats(character);
                return nextStep(character, 0);
            }

            const saved = loadCharacterState(character.name, charactersDir);
            if (!saved) {
                // characterExists said yes at the name stage, so the file's
                // there but unreadable - say so, rather than "Incorrect
                // password" forever.
                console.error(`Login failed for "${character.name}": save file unreadable.`);
                character.stage = 'name';
                return "Your character's save file couldn't be loaded - please let an admin know. Enter a name:";
            }

            const { ok, needsRehash } = verifyPassword(input, saved.password);
            if (!ok) {
                character.failedPasswordAttempts = (character.failedPasswordAttempts ?? 0) + 1;
                if (character.failedPasswordAttempts >= MAX_PASSWORD_ATTEMPTS) {
                    console.warn(
                        `Closing connection after ${MAX_PASSWORD_ATTEMPTS} wrong passwords for "${character.name}".`,
                    );
                    character.stage = 'closed'; // matches no stage below, so anything else sent before the socket closes is ignored
                    writeToSocket(socket, 'Too many incorrect passwords. Goodbye.');
                    socket.end();
                    return;
                }
                return 'Incorrect password. Try again:';
            }

            // Upgrade a weaker-parameter hash in place, now that we have the
            // plaintext to rehash - see auth.js.
            if (needsRehash) {
                saved.password = hashPassword(input);
                saveCharacterState(character.name, saved, charactersDir);
            }

            // Already online (another connection, or a dropped one the server
            // hasn't noticed yet)? Take that live character over rather than
            // loading a second copy from disk.
            const online = findInWorldCharacter(world, character.name);
            if (online) {
                takeOverConnection(online, socket);
                return `Reconnected as ${online.name}.\n\n${look(world, [], online)}`;
            }

            character.restoreFrom(saved);
            // A room that's since left content: start over at the starting room.
            character.pendingRoomId = (world.getRoomById(saved.roomId) ?? world.getRoomById(startingRoomKey)).id;

            // Any steps added since they were made (a short description from
            // before recognition, a pack's new question) come before they
            // appear to anyone.
            return nextStep(character, 0);
        }

        // Handle an answer to a creation step
        if (character.stage === 'creating') {
            const index = character.creationStep;
            const step = allSteps()[index];
            // A step that throws is logged and skipped rather than leaving
            // the player stuck at it.
            const result = guard(`creation step "${step.key}" (answer)`, () => step.answer(character, input));
            if (result?.retry !== undefined) {
                return [result.retry, promptOf(step, character)].filter(Boolean).join(' ');
            }
            return nextStep(character, index + 1, result?.note);
        }
    }

    // Ask the first step from `from` on that applies to this character, or
    // finish if none is left. `said` comes first: a note from the step just
    // answered.
    function nextStep(character, from, said = '') {
        const steps = allSteps();
        for (let i = from; i < steps.length; i++) {
            const prompt = applies(steps[i], character) ? promptOf(steps[i], character) : null;
            if (!prompt) {
                continue;
            }
            character.stage = 'creating';
            character.creationStep = i;
            // A returning character's first question explains itself.
            const first = !character.new && from === 0 ? `Welcome back, ${character.name}! Before you go on:` : '';
            return lines(said, [first, prompt].filter(Boolean).join(' '));
        }
        character.creationStep = null;
        if (character.new) {
            return finishCreation(character, said);
        }
        return enterExistingCharacter(character, said || `Welcome back, ${character.name}!`);
    }

    // A returning character, fully logged in: into the room they were in.
    function enterExistingCharacter(character, greeting) {
        character.isLoggedIn = true;
        character.stage = null;
        const room = world.getRoomById(character.pendingRoomId);
        room.addCharacter(character);
        character.pendingRoomId = null;
        emit('characterEntering', { character, room, world });
        return `${greeting}\n\n${look(world, [], character)}`;
    }

    // The last creation step: save the new character and bring them in.
    function finishCreation(character, said) {
        // Nothing was reserved on disk at the name step, so two
        // connections can both be partway through creating the same new
        // name. Whoever finishes first gets it.
        if (characterExists(character.name, charactersDir)) {
            character.new = false;
            character.pendingPasswordHash = null;
            character.description = null;
            character.shortDesc = null;
            character.components = {};
            character.stage = 'name';
            return 'Someone just finished creating a character with that name. Please choose another name:';
        }

        character.isLoggedIn = true;
        character.stage = null;
        // Before the save, so whatever packs add (starting gear, their own
        // data) is in the first one.
        emit('characterCreated', { character, world });

        saveCharacterState(
            character.name,
            { password: character.pendingPasswordHash, ...character.toSaveData() },
            charactersDir,
        );
        character.pendingPasswordHash = null;
        character.new = false;

        const room = world.getRoomById(startingRoomKey);
        room.addCharacter(character);
        emit('characterEntering', { character, room, world });

        return lines(
            said,
            `Welcome, ${character.name}! Your description: "${character.description}"\n\n${look(world, [], character)}`,
        );
    }
}
