// Play a scripted scene on a real server and print what each player saw.
//
//   node scripts/playtest.js scripts/playtests/prompt-redraw.json
//   node scripts/playtest.js my-scene.json --ai    (lets NPCs use Claude)
//   node scripts/playtest.js my-scene.json --time=night --speed=120
//
// Starts server.js on a spare port with a throwaway saves folder
// (MUD_SAVES_DIR), so real characters are never touched; logs each player
// in as a new character; runs the scene's steps in order; then prints each
// player's screen, prompts included, with the time each line arrived, and
// anything the server printed. The saves folder is deleted afterwards.
//
// The AI tier is off unless --ai is given (and MUD_ANTHROPIC_API_KEY is
// set): a playtest costs nothing by default. With --ai, the AI log is
// printed too: each call's outcome and time, and for an NPC that could act,
// the action it chose ("action: give key", or "action: none").
//
// A scene is JSON:
//
//   {
//     "game": "default",                      optional, as for GAME
//     "time": "dusk",                         optional: start time, "13:30", "9"
//                                             or a phase (MUD_START_TIME)
//     "timeSpeed": 120,                       optional: game minutes per real
//                                             minute (MUD_TIME_SPEED)
//     "players": {
//       "Alice": { "shortdesc": "a tall woman" },   description, password optional
//       "Bob": { "creation": ["drifter"] }          answers to packs' creation
//                                                   questions, in order
//     },
//     "steps": [
//       { "as": "Alice", "do": "say Hello." },  send a line, wait for its prompt
//       { "wait": 3000 },                       let time pass (late answers, NPCs)
//       { "as": "Bob", "do": "look" }
//     ]
//   }
//
// Players log in one after another before the steps, in the order listed,
// and all start in the game's starting room.
//
// Without "time" the game clock follows the real clock, so NPC routines
// depend on when it's run; give a time for anything that depends on one.
import { spawn } from 'child_process';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PROMPT_TIMEOUT_MS = 15_000; // a slow AI answer still lands inside this
const SETTLE_MS = 1_000; // after the last step: late lines and prompt redraws

const args = process.argv.slice(2);
const scenePath = args.find((arg) => !arg.startsWith('--'));
const useAi = args.includes('--ai');
const flag = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
if (!scenePath) {
    console.error('Usage: node scripts/playtest.js <scene.json> [--ai] [--time=dusk|13:30] [--speed=60]');
    process.exit(2);
}
const scene = JSON.parse(fs.readFileSync(scenePath, 'utf8'));
// The flags win over the scene's own settings.
const startTime = flag('time') ?? scene.time;
const timeSpeed = flag('speed') ?? scene.timeSpeed;

const started = Date.now();
const elapsed = () => `+${((Date.now() - started) / 1000).toFixed(1)}s`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
    return new Promise((resolve, reject) => {
        const probe = net.createServer().listen(0, () => {
            const { port } = probe.address();
            probe.close(() => resolve(port));
        });
        probe.on('error', reject);
    });
}

function startServer(port, savesDir) {
    const env = { ...process.env, PORT: String(port), MUD_SAVES_DIR: savesDir };
    if (scene.game) {
        env.GAME = scene.game;
    }
    // Never inherit a clock override from the shell: a scene's time is its own.
    delete env.MUD_START_TIME;
    delete env.MUD_TIME_SPEED;
    if (startTime !== undefined) {
        env.MUD_START_TIME = String(startTime);
    }
    if (timeSpeed !== undefined) {
        env.MUD_TIME_SPEED = String(timeSpeed);
    }
    if (!useAi) {
        delete env.MUD_ANTHROPIC_API_KEY;
    }
    const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env });
    const output = [];
    const ready = new Promise((resolve, reject) => {
        const onData = (data) => {
            output.push(data.toString());
            if (output.join('').includes('Server is running on port')) {
                resolve();
            }
        };
        server.stdout.on('data', onData);
        server.stderr.on('data', (data) => output.push(data.toString()));
        server.on('exit', (code) => reject(new Error(`Server exited (code ${code}):\n${output.join('')}`)));
    });
    return { server, output, ready };
}

// One connected player: everything they receive, as timestamped lines.
function connect(port, name) {
    const socket = net.connect(port, '127.0.0.1');
    const player = { name, socket, lines: [], text: '', waiters: [] };
    socket.on('data', (data) => {
        // Telnet negotiation (IAC WILL/WONT ECHO around the password) isn't
        // screen output; it's the only kind the server sends.
        const bytes = [];
        for (let i = 0; i < data.length; i++) {
            if (data[i] === 0xff) {
                i += 2;
            } else {
                bytes.push(data[i]);
            }
        }
        const text = Buffer.from(bytes)
            .toString('utf8')
            // eslint-disable-next-line no-control-regex -- ANSI color codes
            .replace(/\x1b\[[0-9;]*m/g, '');
        player.text += text;
        const at = elapsed();
        for (const line of text.split('\r\n')) {
            if (line !== '') {
                player.lines.push(`${at.padStart(7)}  ${line}`);
            }
        }
        if (text.endsWith('> ')) {
            player.waiters.splice(0).forEach((resolve) => resolve());
        }
    });
    return new Promise((resolve, reject) => {
        socket.on('connect', () => resolve(player));
        socket.on('error', reject);
    });
}

// Send a line and wait for the prompt that ends its answer.
function send(player, line, { quiet = false } = {}) {
    if (!quiet) {
        player.lines.push(`${elapsed().padStart(7)}  >>> ${line}`);
    }
    const prompted = new Promise((resolve, reject) => {
        player.waiters.push(resolve);
        setTimeout(() => reject(new Error(`${player.name}: no prompt after "${line}"`)), PROMPT_TIMEOUT_MS);
    });
    player.socket.write(`${line}\r\n`);
    return prompted;
}

async function logIn(player, settings) {
    const prompted = new Promise((resolve) => player.waiters.push(resolve));
    await prompted; // the welcome
    await send(player, player.name);
    player.lines.push(`${elapsed().padStart(7)}  >>> (password)`);
    await send(player, settings.password ?? 'playtest-password', { quiet: true });
    player.text = '';
    await send(player, settings.description ?? `${player.name}, here for a playtest.`);
    if (/short description/i.test(player.text)) {
        // A short description can't contain the name, so the default is a
        // look of its own per player.
        player.text = '';
        await send(
            player,
            settings.shortdesc ?? `a playtester in a ${HAT_COLORS[player.index % HAT_COLORS.length]} hat`,
        );
    }
    // Packs' own questions (see modules/creation.js)
    for (const answer of settings.creation ?? []) {
        if (/Welcome/.test(player.text)) {
            break;
        }
        player.text = '';
        await send(player, answer);
    }
    if (!/Welcome/.test(player.text)) {
        throw new Error(`${player.name} didn't finish logging in. The game said: ${player.text.trim()}`);
    }
}

const HAT_COLORS = ['red', 'blue', 'green', 'yellow', 'black', 'white'];

async function main() {
    const savesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mud-playtest-'));
    const port = await freePort();
    const { server, output, ready } = startServer(port, savesDir);
    const players = {};
    try {
        await ready;
        for (const [name, settings] of Object.entries(scene.players ?? {})) {
            players[name] = await connect(port, name);
            players[name].index = Object.keys(players).length - 1;
            await logIn(players[name], settings);
        }
        for (const step of scene.steps ?? []) {
            if (step.wait) {
                await sleep(step.wait);
            } else {
                const player = players[step.as];
                if (!player) {
                    throw new Error(`Step for unknown player "${step.as}"`);
                }
                await send(player, step.do);
            }
        }
        await sleep(SETTLE_MS);
    } catch (err) {
        console.error(`Playtest stopped: ${err.message}\n`);
        process.exitCode = 1;
    } finally {
        for (const player of Object.values(players)) {
            console.log(`=== ${player.name} ===`);
            console.log(player.lines.join('\n'));
            console.log();
        }
        const aiLogs = path.join(savesDir, scene.game ?? 'default', 'logs');
        if (useAi && fs.existsSync(aiLogs)) {
            console.log('=== AI log ===');
            for (const file of fs.readdirSync(aiLogs)) {
                for (const line of fs.readFileSync(path.join(aiLogs, file), 'utf8').trim().split('\n')) {
                    const entry = JSON.parse(line);
                    // What an NPC that could act chose to do, if anything
                    // (see modules/npcs/actions.js): "none" is a choice too.
                    const action =
                        entry.action === undefined
                            ? ''
                            : `, action: ${entry.action === 'none' ? 'none' : `${entry.action.verb} ${entry.action.item}`}`;
                    console.log(`${entry.outcome}: "${entry.asked}"${entry.ms ? ` (${entry.ms}ms)` : ''}${action}`);
                }
            }
            console.log();
        }
        console.log('=== Server ===');
        console.log(output.join('').trim());
        Object.values(players).forEach((player) => player.socket.destroy());
        server.kill();
        await sleep(200);
        fs.rmSync(savesDir, { recursive: true, force: true });
    }
}

main();
