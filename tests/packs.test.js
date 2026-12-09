import assert from 'assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { World } from '../modules/World.js';
import { readGame, contentDirsOf, setUpPackCode, defaultContentDirs } from '../modules/packs/game.js';
import { registerCommand, resolveCommand } from '../modules/commands/registry.js';
import { registerBehavior, hasBehavior } from '../modules/npcs/behaviors.js';
import { loadWorldData } from '../modules/content/loadWorldData.js';
import { loadStatDefinitions, getStatDefinitions, getStatKeyForRole } from '../modules/content/loadStatDefinitions.js';
import { loadTimeSettings, getPhaseStartHour, getGameTime } from '../modules/gameClock.js';
import { loadFeatures } from '../modules/content/loadFeatures.js';
import { emit } from '../modules/events.js';
import { resolveCheck } from '../modules/checks/registry.js';
import { initStat } from '../modules/stats.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'packs-'));
const gamesDir = path.join(tmp, 'games');
const packsDir = path.join(tmp, 'packs');

// Write files under tmp from { 'relative/path': contents } (objects become JSON)
function write(files) {
    for (const [rel, contents] of Object.entries(files)) {
        const file = path.join(tmp, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, typeof contents === 'string' ? contents : JSON.stringify(contents));
    }
}
const pack = (name, extra = {}) => ({ [`packs/${name}/pack.json`]: { name, version: '1.0.0' }, ...extra });
const read = (name) => readGame(name, { gamesDir, packsDir });
const quiet = (fn) => {
    const original = console.warn;
    console.warn = () => {};
    try {
        return fn();
    } finally {
        console.warn = original;
    }
};

try {
    // A game is an ordered list of packs; each pack's content/ and index.js
    // are optional
    {
        write({
            'games/two.json': { packs: ['base', 'theme'], startingRoom: 'base/town/gate' },
            ...pack('base', { 'packs/base/content/items.json': [] }),
            ...pack('theme', { 'packs/theme/index.js': 'export default () => {};' }),
        });
        const game = read('two');
        assert.equal(game.name, 'two');
        assert.equal(game.startingRoom, 'base/town/gate');
        assert.deepEqual(
            game.packs.map((p) => p.name),
            ['base', 'theme'],
        );
        assert.equal(game.packs[0].codeFile, null);
        assert.equal(game.packs[1].contentDir, null);
        assert.deepEqual(contentDirsOf(game), [path.join(packsDir, 'base', 'content')]);
    }

    // Bad configs fail loudly with the reason
    {
        write({
            'games/empty.json': { packs: [] },
            'games/twice.json': { packs: ['base', 'base'] },
            'games/missing.json': { packs: ['ghost'] },
            'games/misnamed.json': { packs: ['misnamed'] },
            'packs/misnamed/pack.json': { name: 'something-else' },
        });
        assert.throws(() => read('empty'), /non-empty "packs" list/);
        assert.throws(() => read('twice'), /lists pack "base" twice/);
        assert.throws(() => read('missing'), /Couldn't read pack "ghost"'s manifest/);
        assert.throws(() => read('misnamed'), /manifest named "something-else"/);
        assert.throws(() => read('nope'), /Couldn't read game "nope"/);
        assert.throws(() => read('../escape'), /Invalid game name/);
    }

    // "requires": the named packs must be in the game, earlier
    {
        write({
            'packs/needy/pack.json': { name: 'needy', version: '1.0.0', requires: ['base'] },
            'packs/badneeds/pack.json': { name: 'badneeds', version: '1.0.0', requires: 'base' },
            'games/needs-ok.json': { packs: ['base', 'needy'] },
            'games/needs-order.json': { packs: ['needy', 'base'] },
            'games/needs-missing.json': { packs: ['needy'] },
            'games/needs-bad.json': { packs: ['base', 'badneeds'] },
        });
        assert.deepEqual(
            read('needs-ok').packs.map((p) => p.name),
            ['base', 'needy'],
        );
        assert.throws(
            () => read('needs-order'),
            /"needy" requires pack "base" to come before it, but game "needs-order" lists it after/,
        );
        assert.throws(
            () => read('needs-missing'),
            /"needy" requires pack "base", which game "needs-missing" doesn't list/,
        );
        assert.throws(() => read('needs-bad'), /"badneeds"'s "requires" must be a list of pack names/);
    }

    // The shipped default game: the starter pack, which the loaders use when
    // not told otherwise
    {
        const game = readGame('default');
        assert.deepEqual(
            game.packs.map((p) => p.name),
            ['starter', 'combat', 'stealth'],
        );
        assert.equal(game.startingRoom, 'starter/start/starting-room');
        assert.deepEqual(defaultContentDirs(), contentDirsOf(game));
    }

    // Commands: a clash is an error unless the later one overrides, which
    // keeps the original's abbreviation priority; overriding nothing is an
    // error too
    {
        registerCommand('zzalpha', () => 'first');
        registerCommand('zzalphabet', () => 'other');
        assert.throws(
            () => registerCommand('zzalpha', () => 'again'),
            /already registered \(pass \{ override: true \}/,
        );
        registerCommand('zzalpha', () => 'replaced', { override: true });
        assert.equal(resolveCommand('zzal').handler(), 'replaced', 'still first in line for the abbreviation');
        assert.throws(() => registerCommand('zznothing', () => 1, { override: true }), /nothing registered it yet/);

        registerCommand('zzstrict', () => 1, { abbreviate: false });
        registerCommand('zzstrict', () => 2, { override: true });
        assert.equal(resolveCommand('zzstr'), undefined, 'an override keeps abbreviate: false unless told otherwise');
    }

    // Behaviors: the same rules
    {
        registerBehavior('zz-behave', () => true);
        assert.throws(() => registerBehavior('zz-behave', () => true), /already registered/);
        registerBehavior('zz-behave', () => false, { override: true });
        assert.throws(() => registerBehavior('zz-none', () => true, { override: true }), /nothing registered it yet/);
    }

    // Pack code runs in game order through a context; its errors name the pack
    {
        write({
            'games/coded.json': { packs: ['first', 'second'] },
            ...pack('first', {
                'packs/first/index.js': `
                    export default (pack) => {
                        pack.registerCommand('zzhowdy', () => 'Howdy from ' + pack.name);
                        pack.registerBehavior('zz-spin', () => true);
                        pack.on('zz-event', ({ log }) => log.push(pack.name));
                    };`,
            }),
            ...pack('second', {
                'packs/second/index.js': `
                    export default (pack) => {
                        pack.registerCommand('zzhowdy', () => 'Well howdy, partner', { override: true });
                    };`,
            }),
            'games/broken.json': { packs: ['clashing'] },
            ...pack('clashing', {
                'packs/clashing/index.js': `export default (pack) => { pack.registerCommand('zzhowdy', () => 'mine'); };`,
            }),
            'games/nodefault.json': { packs: ['nodefault'] },
            ...pack('nodefault', { 'packs/nodefault/index.js': 'export const x = 1;' }),
        });
        const world = new World();
        await setUpPackCode(read('coded'), world);
        assert.equal(resolveCommand('zzhowdy').handler(), 'Well howdy, partner');
        assert.ok(hasBehavior('zz-spin'));
        const log = [];
        emit('zz-event', { log });
        assert.deepEqual(log, ['first']);

        await assert.rejects(
            setUpPackCode(read('broken'), world),
            /Pack "clashing" failed to set up: Pack "clashing": Command "zzhowdy" is already registered/,
        );
        await assert.rejects(setUpPackCode(read('nodefault'), world), /must export a default setup function/);
    }

    // Settings: a pack's manifest gives defaults, a game listing it as
    // { name, settings } changes them, and its code reads pack.settings.
    // A setting the pack doesn't have, or a value of the wrong kind, fails
    // at startup.
    {
        const tunable = {
            'packs/tunable/pack.json': {
                name: 'tunable',
                version: '1.0.0',
                settings: { odds: 0.5, verb: 'sneak', loud: false, anything: null },
            },
            'packs/tunable/index.js': `
                export default (pack) => {
                    pack.on('zz-settings', ({ seen }) => seen.push(pack.settings));
                };`,
        };
        const game = (settings) => ({ packs: [{ name: 'tunable', settings }] });
        write({
            ...tunable,
            'games/plain.json': { packs: ['tunable'] },
            'games/tuned.json': game({ odds: 0.25, anything: [1, 2] }),
            'games/typo.json': game({ oods: 0.25 }),
            'games/wrongkind.json': game({ loud: 'yes' }),
            'games/stray.json': { packs: [{ name: 'tunable', setting: {} }] },
            'games/nosettings.json': { packs: [{ name: 'base', settings: { x: 1 } }] },
        });

        assert.deepEqual(read('plain').packs[0].settings, { odds: 0.5, verb: 'sneak', loud: false, anything: null });
        const tuned = read('tuned');
        assert.deepEqual(tuned.packs[0].settings, { odds: 0.25, verb: 'sneak', loud: false, anything: [1, 2] });
        assert.ok(Object.isFrozen(tuned.packs[0].settings));

        await setUpPackCode(tuned, new World());
        const seen = [];
        emit('zz-settings', { seen });
        assert.equal(seen[0].odds, 0.25, "the pack's code gets the game's settings");

        assert.throws(
            () => read('typo'),
            /sets "oods" for pack "tunable", which has no such setting \(its settings: odds/,
        );
        assert.throws(() => read('wrongkind'), /"loud" to "yes"; it takes a boolean/);
        assert.throws(() => read('stray'), /with setting: only name and settings/);
        assert.throws(() => read('nosettings'), /\(it has none\)/);
    }

    // The check resolver goes through the context too: replacing core's
    // default takes { override: true }, and a second rules pack that
    // doesn't say so fails with its name
    {
        await import('../modules/checks/index.js'); // core's default
        write({
            'games/rules.json': { packs: ['rules-a'] },
            ...pack('rules-a', {
                'packs/rules-a/index.js': `export default (pack) => { pack.registerCheckResolver(() => 'a', { override: true }); };`,
            }),
            'games/tworules.json': { packs: ['rules-b'] },
            ...pack('rules-b', {
                'packs/rules-b/index.js': `export default (pack) => { pack.registerCheckResolver(() => 'b'); };`,
            }),
        });
        await setUpPackCode(read('rules'), new World());
        const character = { components: {} };
        initStat(character, 'strength', 10);
        assert.equal(resolveCheck(character, 'strength'), 'a');
        await assert.rejects(
            setUpPackCode(read('tworules'), new World()),
            /Pack "rules-b": A check resolver is already registered/,
        );
        assert.equal(resolveCheck(character, 'strength'), 'a', 'unchanged');
    }

    // World content from several packs: ids are namespaced by pack, an
    // override names the other pack's item by its full id, exits and item
    // lists cross packs with full ids, the game's startingRoom wins
    {
        const room = (key, extra = {}) => ({ key, name: key, ...extra });
        write({
            ...pack('w-base', {
                'packs/w-base/content/items.json': [
                    { key: 'hat', name: 'a plain hat', keywords: ['hat'], size: 'medium', weight: 2 },
                    { key: 'rope', name: 'a rope', keywords: ['rope'] },
                ],
                'packs/w-base/content/zones/town/zone.json': { name: 'Town' },
                'packs/w-base/content/zones/town/rooms.json': [
                    room('gate', { isStartingRoom: true, exits: { east: 'w-theme/desert/dune' }, items: ['hat'] }),
                ],
            }),
            ...pack('w-theme', {
                'packs/w-theme/content/items.json': [
                    { key: 'w-base/hat', name: 'a dusty stetson', keywords: ['stetson', 'hat'], override: true },
                    { key: 'spurs', name: 'a pair of spurs', keywords: ['spurs'] },
                ],
                'packs/w-theme/content/zones/desert/zone.json': { name: 'Desert' },
                'packs/w-theme/content/zones/desert/rooms.json': [
                    room('dune', { exits: { west: 'w-base/town/gate' }, items: ['w-base/rope', 'spurs'] }),
                ],
            }),
        });
        const dirs = [path.join(packsDir, 'w-base', 'content'), path.join(packsDir, 'w-theme', 'content')];
        const world = new World();
        const { startingRoomKey } = loadWorldData(world, dirs, { startingRoom: 'w-theme/desert/dune' });
        assert.equal(startingRoomKey, 'w-theme/desert/dune', "the game's choice beats the pack's flag");
        assert.equal(world.getRoomById('w-base/town/gate').exits.east, 'w-theme/desert/dune');
        assert.equal(world.getRoomById('w-theme/desert/dune').exits.west, 'w-base/town/gate');
        assert.deepEqual(
            world.getRoomById('w-base/town/gate').inventory.map((i) => i.name),
            ['a dusty stetson'],
            'the override replaced it everywhere',
        );
        const [stetson] = world.getRoomById('w-base/town/gate').inventory;
        assert.equal(stetson.size, 'medium', 'fields the override leaves out are kept');
        assert.equal(stetson.weight, 2);
        assert.deepEqual(
            world.getRoomById('w-theme/desert/dune').inventory.map((i) => i.name),
            ['a rope', 'a pair of spurs'],
        );

        assert.equal(loadWorldData(new World(), dirs).startingRoomKey, 'w-base/town/gate', 'no game choice: the flag');
        assert.throws(
            () => loadWorldData(new World(), dirs, { startingRoom: 'nowhere/at/all' }),
            /startingRoom "nowhere\/at\/all" isn't a room/,
        );

        // The same zone and item keys in two packs no longer clash
        write({
            ...pack('w-same', {
                'packs/w-same/content/items.json': [{ key: 'rope', name: 'another rope', keywords: ['rope'] }],
                'packs/w-same/content/zones/town/zone.json': { name: 'Other Town' },
                'packs/w-same/content/zones/town/rooms.json': [room('gate', { items: ['rope'] })],
            }),
            ...pack('w-badover', {
                'packs/w-badover/content/items.json': [{ key: 'w-base/lasso', name: 'a lasso', override: true }],
            }),
        });
        const same = new World();
        loadWorldData(same, [dirs[0], path.join(packsDir, 'w-same', 'content')]);
        assert.equal(same.getRoomById('w-base/town/gate').name, 'gate');
        assert.equal(same.getZone('w-same/town').name, 'Other Town');
        assert.deepEqual(
            same.getRoomById('w-same/town/gate').inventory.map((i) => i.name),
            ['another rope'],
        );
        assert.throws(
            () => loadWorldData(new World(), [dirs[0], path.join(packsDir, 'w-badover', 'content')]),
            /"w-base\/lasso" in "w-badover" is marked "override" but nothing defines it earlier/,
        );
    }

    // Stats merge across packs (every .json in stats/); roles stay unique
    {
        write({
            'packs/s-base/content/stats/attributes.json': [
                { key: 'grit', label: 'Grit', startingValue: 5 },
                { key: 'hp', label: 'Health', startingValue: 10, role: 'vitality' },
            ],
            'packs/s-theme/content/stats/western.json': [
                { key: 'aim', label: 'Aim', startingValue: 3, role: 'offense' },
                { key: 'hp', label: 'Hit Points', startingValue: 12, role: 'vitality', override: true },
                { key: 'grit', role: 'defense', override: true },
            ],
            'packs/s-clash/content/stats/more.json': [
                { key: 'luck', label: 'Luck', startingValue: 1, role: 'offense' },
            ],
        });
        const stats = (...names) => names.map((n) => path.join(packsDir, n, 'content', 'stats'));
        loadStatDefinitions(stats('s-base', 's-theme'));
        assert.deepEqual(
            getStatDefinitions().map((d) => `${d.key}:${d.startingValue}`),
            ['grit:5', 'hp:12', 'aim:3'],
        );
        assert.equal(getStatKeyForRole('offense'), 'aim');
        // An override merges: grit gains a role and keeps its label and value
        assert.deepEqual(
            getStatDefinitions().find((d) => d.key === 'grit'),
            { key: 'grit', label: 'Grit', startingValue: 5, role: 'defense' },
        );
        assert.throws(() => loadStatDefinitions(stats('s-base', 's-theme', 's-clash')), /Duplicate role "offense"/);
        loadStatDefinitions(); // back to the shipped default
        assert.equal(getStatKeyForRole('vitality'), 'hp');
    }

    // Time: the last pack with a time.json wins outright; none means real
    // time with no phases. Features merge, later packs winning.
    {
        write({
            'packs/t-base/content/time.json': { speed: 4, phases: [{ name: 'dawn', startHour: 5 }] },
            'packs/t-base/content/features.json': { recognition: true },
            'packs/t-theme/content/time.json': { speed: 2, phases: [{ name: 'high-noon', startHour: 12 }] },
            'packs/t-theme/content/features.json': { recognition: false },
            'packs/t-none/content/items.json': [],
        });
        const dirs = (...names) => names.map((n) => path.join(packsDir, n, 'content'));
        // Replacing an earlier pack's time.json or feature setting is
        // allowed, but logged at startup
        const logged = (fn) => {
            const original = console.log;
            const lines = [];
            console.log = (...args) => lines.push(args.join(' '));
            try {
                return { result: fn(), lines };
            } finally {
                console.log = original;
            }
        };
        const time = logged(() => loadTimeSettings(dirs('t-base', 't-theme', 't-none')));
        assert.deepEqual(time.lines, ['Time settings: using pack "t-theme"\'s time.json, replacing "t-base".']);
        assert.equal(getPhaseStartHour('high-noon'), 12);
        assert.equal(getPhaseStartHour('dawn'), null, 'phases are not merged');
        assert.deepEqual(logged(() => loadTimeSettings(dirs('t-none'))).lines, []);
        assert.equal(getGameTime().phase, null);

        assert.deepEqual(loadFeatures(dirs('t-base')), { recognition: true });
        const features = logged(() => loadFeatures(dirs('t-base', 't-theme')));
        assert.deepEqual(features.result, { recognition: false });
        assert.deepEqual(features.lines, [
            'Feature "recognition": pack "t-theme" sets it to false, replacing "t-base"\'s true.',
        ]);
        assert.deepEqual(
            quiet(() => loadFeatures(dirs('t-none'))),
            { recognition: false },
        );
        loadTimeSettings();
    }
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}

console.log('All tests passed');
