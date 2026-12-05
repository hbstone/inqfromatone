// Engine-side command registry (see ARCHITECTURE.md).
//
// Core ships a handful of built-in verbs (see index.js), but the registry
// itself is theme-agnostic: a content pack registers its own verbs by
// calling registerCommand the same way core does, without editing this file
// or index.js.
//
// Lookup is case-insensitive and accepts abbreviations, MUD-style: `n` for
// north, `l` for look. An abbreviation resolves to the *first-registered*
// command it's a prefix of, so registration order is the priority order
// for ambiguous prefixes (`s` is south, not say, because index.js
// registers south first). Packs register after core, so core's verbs win
// an ambiguous prefix and a pack can't accidentally hijack `n`. An exact
// name always beats an abbreviation, whatever the order.

const commands = new Map(); // lowercase name -> { handler, abbreviate }

/**
 * Register a command handler under a verb name.
 * @param {string} name - The verb a player types to invoke this command
 *   (stored lowercase; lookup is case-insensitive).
 * @param {(world: object, args: string[], character: object, socket: object) => (string|void)} handler
 * @param {{ abbreviate?: boolean, override?: boolean, lineBreaks?: boolean }} [options] -
 *   abbreviate: false requires the full name - for verbs too consequential
 *   to trigger by a stray letter, like `quit`. override: true replaces an
 *   already-registered verb (a pack theming `time`, say); it keeps the
 *   original's place in abbreviation priority, and its abbreviate setting
 *   unless one is given. Without it, a name clash is an error, so two packs
 *   can't silently fight over a verb. lineBreaks: true keeps a typed {/
 *   (see modules/color.js) as a line break; otherwise runCommand makes it
 *   a space. For text only the one it's sent to sees (`tell`), or that's
 *   content (building), never anything shown to a room. Not carried over
 *   by an override.
 */
export function registerCommand(name, handler, { abbreviate, override = false, lineBreaks = false } = {}) {
    const key = name.toLowerCase();
    const existing = commands.get(key);
    if (existing && !override) {
        throw new Error(`Command "${key}" is already registered (pass { override: true } to replace it).`);
    }
    if (!existing && override) {
        throw new Error(`Command "${key}" can't be overridden: nothing registered it yet.`);
    }
    // Map.set on an existing key keeps its insertion position, so an
    // override keeps the original's abbreviation priority.
    commands.set(key, { handler, abbreviate: abbreviate ?? existing?.abbreviate ?? true, lineBreaks });
}

/**
 * Resolve what a player typed to a registered command.
 * @param {string} input - The typed verb (any case, possibly abbreviated).
 * @returns {{ name: string, handler: Function, lineBreaks: boolean }|undefined}
 *   The canonical command name, its handler and whether it takes line
 *   breaks, or undefined if nothing matches.
 */
export function resolveCommand(input) {
    const typed = input.toLowerCase();
    if (!typed) {
        return undefined;
    }

    const exact = commands.get(typed);
    if (exact) {
        return { name: typed, handler: exact.handler, lineBreaks: exact.lineBreaks };
    }

    for (const [name, entry] of commands) {
        if (entry.abbreviate && name.startsWith(typed)) {
            return { name, handler: entry.handler, lineBreaks: entry.lineBreaks };
        }
    }
    return undefined;
}

/**
 * Describe what a typed verb would run, without running it - the `n?`
 * lookup (see game.js). Also says when the word is the start of a command
 * that has to be typed in full, so `k?` explains why `k` alone does
 * nothing.
 * @param {string} typed - The verb as the player typed it. Echoed back in
 *   quotes, which also keeps writeToSocket's capitalize-the-first-letter
 *   from turning `n` into `N`.
 * @returns {string}
 */
export function explainCommand(typed) {
    if (!typed) {
        return 'Type a command followed by ? to see what it would run, e.g. n?';
    }

    const resolved = resolveCommand(typed);
    if (resolved) {
        return `"${typed}" is ${resolved.name}.`;
    }

    const lower = typed.toLowerCase();
    const fullWordOnly = Array.from(commands.entries())
        .filter(([name, entry]) => !entry.abbreviate && name.startsWith(lower))
        .map(([name]) => name);
    if (fullWordOnly.length > 0) {
        return `"${typed}" doesn't match any command. (${fullWordOnly.join(', ')} must be typed in full.)`;
    }
    return `"${typed}" doesn't match any command.`;
}

/**
 * Every registered command, alphabetical - for the `commands` listing.
 * @returns {{ name: string, abbreviate: boolean }[]}
 */
export function listCommands() {
    return Array.from(commands.entries())
        .map(([name, entry]) => ({ name, abbreviate: entry.abbreviate }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Look up the handler for what a player typed - see resolveCommand.
 * @param {string} input
 * @returns {Function|undefined}
 */
export function getCommand(input) {
    return resolveCommand(input)?.handler;
}
