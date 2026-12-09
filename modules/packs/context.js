// What a pack's code gets to work with (see ARCHITECTURE.md's "Packs"):
// its index.js default export receives one of these.
//
//   export default function setup(pack) {
//       pack.registerCommand('tip', tipHat);
//       pack.registerCommand('time', westernTime, { override: true });
//       pack.on('phaseChange', ({ to }) => { ... });
//   }
//
// Going through this rather than importing engine registries directly keeps
// errors attributed to the pack that caused them, and gives the engine one
// place to change if registration rules grow. It isn't a sandbox: pack code
// is ordinary Node code and fully trusted. Only data-only packs are "safe".
import { registerCommand } from '../commands/registry.js';
import { registerBehavior } from '../npcs/behaviors.js';
import { on } from '../events.js';
import { registerQuitBlocker } from '../commands/quit.js';
import { every, after } from '../scheduler.js';
import { registerCheckResolver } from '../checks/registry.js';
import { registerCondition } from '../conditions.js';
import { registerNoticeRule } from '../notice.js';
import { registerPromptStatus } from '../promptStatus.js';
import { registerCreationStep } from '../creation.js';

/**
 * @param {{ name: string, dir: string, manifest: object, settings?: object }} pack
 * @param {import("../World.js").World} world
 */
export function createPackContext(pack, world) {
    const attributed =
        (fn) =>
        (...args) => {
            try {
                return fn(...args);
            } catch (err) {
                err.message = `Pack "${pack.name}": ${err.message}`;
                throw err;
            }
        };

    return Object.freeze({
        name: pack.name,
        dir: pack.dir,
        manifest: pack.manifest,
        /** The manifest's default settings with this game's changes (see game.js). Frozen. */
        settings: pack.settings ?? Object.freeze({}),
        world,
        /** See modules/commands/registry.js; pass { override: true } to replace an existing verb. */
        registerCommand: attributed(registerCommand),
        /** See modules/npcs/behaviors.js; pass { override: true } to replace an existing behavior. */
        registerBehavior: attributed(registerBehavior),
        /**
         * Replace how checks resolve (see modules/checks/registry.js). Core
         * registers a default, so pass { override: true }.
         */
        registerCheckResolver: attributed(registerCheckResolver),
        /** A condition content can use in a "when" (see modules/conditions.js). */
        registerCondition: attributed(registerCondition),
        /**
         * Decide who notices what someone does (see modules/notice.js). One per
         * game; pass { override: true } to replace another pack's.
         */
        registerNoticeRule: attributed(registerNoticeRule),
        /** A short status for players' prompts, like "sneaking" (see modules/promptStatus.js). */
        registerPromptStatus: attributed(registerPromptStatus),
        /**
         * A question for new characters, after core's (see modules/creation.js);
         * pass { override: true } to replace another pack's step with the same key.
         */
        registerCreationStep: attributed(registerCreationStep),
        /** Listen for an engine event (see modules/events.js). */
        on: attributed(on),
        /** Refuse a deliberate `quit` while something's going on (see modules/commands/quit.js). */
        registerQuitBlocker: attributed(registerQuitBlocker),
        /** Recurring job on the engine scheduler; the label is prefixed with the pack name. */
        every: attributed((label, intervalMs, fn) => every(`${pack.name}: ${label}`, intervalMs, fn)),
        /** One-off job on the engine scheduler; the label is prefixed with the pack name. */
        after: attributed((label, delayMs, fn) => after(`${pack.name}: ${label}`, delayMs, fn)),
    });
}
