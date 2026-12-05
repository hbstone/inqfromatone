import { World } from './modules/World.js';
import { runCommand, COMMAND_ERROR } from './modules/commands/runCommand.js';
import './modules/commands/index.js'; // registers the built-in verbs, see index.js
import './modules/checks/index.js'; // registers the default check resolver, see index.js
import './modules/npcs/index.js'; // registers the built-in NPC behaviors (before content loads, so it can check behavior names)
import { startNpcBehaviors } from './modules/npcs/behaviors.js';
import { loadNpcBelongings } from './modules/npcs/belongings.js';
import { loadNpcKnowledge, watchForSightings } from './modules/npcs/knowledge.js';
import { listenToConversations } from './modules/npcs/conversation.js';
import { loadWorldData } from './modules/content/loadWorldData.js';
import { loadStatDefinitions } from './modules/content/loadStatDefinitions.js';
import { disconnectCharacter } from './modules/commands/quit.js';
import { loadRoomStates, saveWorld, startWorldSaveTicker } from './modules/worldPersistence.js';
import { guard } from './modules/guard.js';
import { start as startScheduler } from './modules/scheduler.js';
import { formatClock } from './modules/commands/time.js';
import { loadTimeSettings, overrideClock, startGameClock } from './modules/gameClock.js';
import { writeToSocket } from './modules/utils.js';
import { createLoginHandler } from './modules/login.js';
import { loadFeatures } from './modules/content/loadFeatures.js';
import { loadHelp } from './modules/content/loadHelp.js';
import { enableRecognition } from './modules/recognition/index.js';
import { enableClaudeTier } from './modules/npcs/claudeTier.js';
import { readGame, contentDirsOf, setUpPackCode } from './modules/packs/game.js';
import { buildFile, useSavesForGame } from './modules/saveDirs.js';
import { readBuild } from './modules/building/edits.js';
import { enableBuilding } from './modules/building/index.js';
import path from 'path';

const game = readGame(); // which packs this game is made of: games/$GAME.json, else games/default.json (see modules/packs/game.js)
console.log(`Starting game "${game.name}" with packs: ${game.packs.map((pack) => pack.name).join(', ')}`);
const contentDirs = contentDirsOf(game);
useSavesForGame(game.name); // this game's own characters and rooms, under saves/<game>/ (see modules/saveDirs.js)

const world = new World(); // Initialize the world
await setUpPackCode(game, world); // each pack's index.js registers its verbs/behaviors/listeners, before content refers to them
const build = readBuild(buildFile()); // zones and rooms built in this game, not yet exported to its packs (see modules/building/)
const { startingRoomKey } = loadWorldData(world, contentDirs, {
    startingRoom: game.startingRoom,
    roomEdits: build.rooms,
    zoneEdits: build.zones,
}); // Load zone/room/item/NPC content
for (const id of [...Object.keys(build.zones), ...Object.keys(build.rooms)]) {
    if (!world.getZone(id) && !world.getRoomById(id)) {
        console.warn(`The build file has "${id}", but this game doesn't have its pack or zone; it's ignored.`);
    }
}
if (game.building) {
    enableBuilding({
        world,
        file: buildFile(),
        build,
        contentDirs: new Map(game.packs.map((p) => [p.name, p.contentDir])),
    }); // goto, dig, room, zone, build (see modules/building/)
}
loadRoomStates(world); // Overlay any saved room state (dropped/placed items) onto the content defaults
loadNpcBelongings(world); // what NPCs carry, once it's changed from their content's (see modules/npcs/belongings.js)
loadNpcKnowledge(world); // what NPCs remember seeing (see modules/npcs/knowledge.js)
watchForSightings(); // and keep noticing who comes and goes
listenToConversations(); // what's just been said around NPCs that can escalate (see modules/npcs/conversation.js)
loadStatDefinitions(contentDirs.map((dir) => path.join(dir, 'stats'))); // Load stat definitions (which stats exist, starting values, roles)
loadTimeSettings(contentDirs); // Load time-of-day settings (speed, named phases)
applyClockOverrides(); // MUD_START_TIME / MUD_TIME_SPEED, for testing a time of day (see gameClock.js)
const features = loadFeatures(contentDirs); // optional engine features this game switches on (packs' features.json)
if (features.recognition) {
    enableRecognition(); // strangers by short description; remember/forget/rename/shortdesc (see modules/recognition/)
}
loadHelp(contentDirs); // help topics: core's help/, then each pack's content/help/ (see modules/content/loadHelp.js)
enableClaudeTier(); // escalated NPC questions answered by Claude, if MUD_ANTHROPIC_API_KEY is set (see modules/npcs/claudeTier.js)
startWorldSaveTicker(world); // periodic checkpoint: dirty rooms + every in-world character (see worldPersistence.js)
startGameClock(world); // hour/phase-change events and phase messages (see gameClock.js)
startNpcBehaviors(world); // NPCs wander and chatter (see modules/npcs/behaviors.js)
startScheduler(); // drives every job above in real time (see scheduler.js)

// Testing a time of day without waiting for it: MUD_START_TIME ("13:30",
// "9" or a phase name) and/or MUD_TIME_SPEED (game minutes per real
// minute, replacing the pack's). Said out loud, so nobody forgets it's on.
function applyClockOverrides(env = process.env) {
    const startTime = env.MUD_START_TIME || undefined;
    const speed = env.MUD_TIME_SPEED ? Number(env.MUD_TIME_SPEED) : undefined;
    if (startTime === undefined && speed === undefined) {
        return;
    }
    const now = overrideClock({ startTime, speed });
    const phase = now.phase ? ` (${now.phase})` : '';
    const pace = speed === undefined ? '' : `, at speed ${speed}`;
    console.log(`Game clock overridden: it's ${formatClock(now.hour, now.minute)}${phase}${pace}.`);
}

const handleLogin = createLoginHandler({ world, startingRoomKey });

/**
 * Called from server.js when the process is about to exit - a graceful
 * SIGINT/SIGTERM, or a fatal error - so whatever's changed since the last
 * periodic checkpoint isn't lost. Tells everyone online first.
 * @param {string} message - What to tell connected players.
 */
export const saveWorldOnShutdown = (message) => {
    for (const character of world.getOnlineCharacters()) {
        guard('shutdown notice', () => writeToSocket(character.socket, message));
    }
    saveWorld(world);
};

export const handleCommand = (socket, input) => {
    const character = socket.character;

    if (!character.isLoggedIn) {
        return guard(
            `login for socket ${socket.remoteAddress ?? '?'}`,
            () => handleLogin(socket, input),
            COMMAND_ERROR,
        );
    }

    return runCommand(world, character, input);
};

// Called whenever a socket closes. For an ungraceful disconnect (no
// `quit`) this still saves the character and cleans up their room,
// instead of leaving a stale entry in room.characters. Skipped if the
// character has since moved to another connection (see
// modules/connection.js) - this socket closing doesn't mean they left.
export const handleDisconnect = (socket) => {
    const character = socket.character;
    if (character.isLoggedIn && character.socket === socket) {
        disconnectCharacter(world, character, `${character.name} has disconnected.`);
    }
};
