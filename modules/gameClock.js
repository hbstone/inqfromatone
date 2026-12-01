// In-game time of day (see ARCHITECTURE.md's Game clock section).
//
// Game time is derived from the wall clock, not counted up while the server
// runs: game time = (real time since EPOCH) x speed. So it never needs
// saving, it keeps moving while the server is down (a restart doesn't
// freeze the world at the hour it went down), and everyone - including
// players coordinating outside the game ("meet at dusk") - sees the same
// clock. For testing, overrideClock shifts it to a time of day and/or runs
// it at another speed (MUD_START_TIME, MUD_TIME_SPEED).
//
// The engine owns only the mechanism: a 24-hour day, a day count, and
// named phases with an optional broadcast message. Everything themed lives
// in a pack's time.json: how fast time runs, what the phases are called,
// when they start, and what players see when one begins. Calendars (month
// and year names, seasons, holidays) are theme territory; they can be built
// from the day number and the "hourChange"/"phaseChange" events below.
import fs from 'fs';
import path from 'path';
import { emit } from './events.js';
import { every } from './scheduler.js';
import { sendTo } from './utils.js';
import { defaultContentDirs } from './packs/game.js';
import { sourceName } from './content/mergeByKey.js';
import { readJson } from './content/readJson.js';

// Day 1 begins at midnight game time on this instant. Fixed rather than
// "when the server first started", so game time never depends on any
// saved state.
const EPOCH = Date.parse('2026-01-01T00:00:00Z');

export const MINUTES_PER_DAY = 24 * 60;
const MS_PER_MINUTE = 60 * 1000;

// Game minutes pass every 60s / speed of real time, so checking every
// second never misses an hour boundary at any sane speed.
const CHECK_INTERVAL_MS = 1000;

let speed = 1;
let phases = []; // sorted by startHour
// Game minutes added to the wall-clock reckoning, from overrideClock (for
// testing a time of day without waiting for it). 0 normally.
let offsetMinutes = 0;

// When no pack has a time.json: real-time speed, no named phases.
const NO_TIME_SETTINGS = { speed: 1, phases: [] };

/**
 * Load the time settings, replacing whatever was loaded before.
 * @param {string|string[]} [source] - A time.json path (tests), or content
 *   directories in game order, of which the *last* with a time.json wins
 *   outright - phases aren't merged across packs, since a theme's day is one
 *   design. When more than one pack has one, says so at startup, so an
 *   author whose day was replaced can tell. Defaults to the default game's
 *   packs.
 */
export function loadTimeSettings(source = defaultContentDirs()) {
    let filePath = source;
    if (Array.isArray(source)) {
        const dirs = source.filter((dir) => fs.existsSync(path.join(dir, 'time.json')));
        if (dirs.length > 1) {
            const replaced = dirs.slice(0, -1).map((dir) => `"${sourceName(dir, path)}"`);
            console.log(
                `Time settings: using pack "${sourceName(dirs.at(-1), path)}"'s time.json, replacing ${replaced.join(', ')}.`,
            );
        }
        filePath = dirs.length ? path.join(dirs.at(-1), 'time.json') : undefined;
    }
    const settings = filePath ? readJson(filePath) : NO_TIME_SETTINGS;
    if (!(settings.speed > 0)) {
        throw new Error(`Time settings need a positive "speed", got ${settings.speed}.`);
    }
    for (const phase of settings.phases ?? []) {
        if (!Number.isInteger(phase.startHour) || phase.startHour < 0 || phase.startHour > 23) {
            throw new Error(`Time phase "${phase.name}" needs a whole-number startHour from 0 to 23.`);
        }
    }
    speed = settings.speed;
    phases = [...(settings.phases ?? [])].sort((a, b) => a.startHour - b.startHour);
    offsetMinutes = 0;
}

/**
 * Set the clock to a time of day, run it at another speed, or both, for
 * testing: what happens at dusk, without waiting for dusk. Game.js applies
 * MUD_START_TIME and MUD_TIME_SPEED with this at startup. The day count
 * stays as it was, only the time of day moves (so NPC memories in saves
 * aren't thrown days off), and the clock runs on from there.
 * @param {{ startTime?: string, speed?: number }} overrides - startTime is
 *   "13:30", "9", or a phase name ("dusk"); speed replaces the pack's.
 * @param {number} [now] - Real time in ms.
 * @returns {{ day: number, hour: number, minute: number, phase: string|null }} The time now.
 */
export function overrideClock({ startTime, speed: newSpeed } = {}, now = Date.now()) {
    const current = gameMinutes(now);
    let target = current;
    if (startTime !== undefined) {
        const dayStart = Math.floor(current / MINUTES_PER_DAY) * MINUTES_PER_DAY;
        target = dayStart + parseTimeOfDay(startTime);
    }
    if (newSpeed !== undefined) {
        if (!(newSpeed > 0)) {
            throw new Error(`The clock's speed must be a positive number, got ${newSpeed}.`);
        }
        speed = newSpeed;
    }
    offsetMinutes = 0;
    offsetMinutes = target - gameMinutes(now);
    return getGameTime(now);
}

// Minutes into the day for "13:30", "9" or a phase name.
function parseTimeOfDay(text) {
    const value = String(text).trim();
    const phaseHour = getPhaseStartHour(value.toLowerCase());
    if (phaseHour !== null) {
        return phaseHour * 60;
    }
    const match = value.match(/^(\d{1,2})(?::(\d{2}))?$/);
    const hour = Number(match?.[1]);
    const minute = Number(match?.[2] ?? 0);
    if (!match || hour > 23 || minute > 59) {
        const names = phases.map((phase) => phase.name).join(', ');
        throw new Error(
            `Can't read the start time "${value}": use "13:30", "9"${names ? `, or a phase (${names})` : ''}.`,
        );
    }
    return hour * 60 + minute;
}

// The phase in effect at an hour: the latest one that's started by then.
// Before the first phase of the day starts, the last one (e.g. night)
// carries over from the day before.
function phaseAt(hour) {
    let current = phases[phases.length - 1] ?? null;
    for (const phase of phases) {
        if (phase.startHour <= hour) {
            current = phase;
        }
    }
    return current;
}

/**
 * The hour a named phase starts, e.g. for NPC routines keyed to "dusk".
 * @param {string} name
 * @returns {number|null} null if there's no such phase.
 */
export function getPhaseStartHour(name) {
    return phases.find((phase) => phase.name === name)?.startHour ?? null;
}

/**
 * Game time as one running count of minutes since the epoch, for timing
 * and comparing things across hours and days (how long ago an NPC saw
 * someone). getGameTime breaks the same count into day, hour and minute.
 * @param {number} [now] - Real time in ms (Date.now()).
 * @returns {number}
 */
export function gameMinutes(now = Date.now()) {
    return Math.floor(((now - EPOCH) * speed) / MS_PER_MINUTE) + offsetMinutes;
}

/**
 * The in-game time at a real instant.
 * @param {number} [now] - Real time in ms (Date.now()).
 * @returns {{ day: number, hour: number, minute: number, phase: string|null }}
 */
export function getGameTime(now = Date.now()) {
    const totalMinutes = gameMinutes(now);
    const minuteOfDay = ((totalMinutes % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
    const hour = Math.floor(minuteOfDay / 60);
    return {
        day: Math.floor(totalMinutes / MINUTES_PER_DAY) + 1,
        hour,
        minute: minuteOfDay % 60,
        phase: phaseAt(hour)?.name ?? null,
    };
}

/**
 * Start watching for hour and phase changes. On each new hour, emits
 * "hourChange"; when that hour starts a new phase, also emits
 * "phaseChange" and tells everyone online and not indoors the phase's
 * message, if it has one (dawn breaking isn't news in a windowless cellar;
 * see ARCHITECTURE.md's "Zones"). Called once from game.js.
 * @param {import("./World.js").World} world
 * @param {() => number} [now] - Real-time source. Overridable for tests.
 * @returns {{ cancel: () => void }} The scheduler job.
 */
export function startGameClock(world, now = Date.now) {
    let last = getGameTime(now());

    return every('game clock', CHECK_INTERVAL_MS, () => {
        const time = getGameTime(now());
        if (time.hour === last.hour && time.day === last.day) {
            return;
        }
        const previous = last;
        last = time;

        emit('hourChange', { time, world });

        if (time.phase === previous.phase) {
            return;
        }
        emit('phaseChange', { from: previous.phase, to: time.phase, time, world });

        const message = phaseAt(time.hour)?.message;
        if (message) {
            for (const room of world.getAllRooms()) {
                if (room.indoors) continue;
                for (const character of room.characters) {
                    sendTo(character, message);
                }
            }
        }
    });
}
