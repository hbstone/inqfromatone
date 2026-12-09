// Where a Dry Creek character comes from: a creation step (see
// modules/creation.js) that gives one stat a head start, by the pack's
// `backgroundBonus` setting. Kept in components.western.background.
// Western characters made before the question are asked at their next
// login.
import { adjustBaseStat } from '../../../modules/stats.js';

export const BACKGROUNDS = {
    drifter: { what: 'never stayed anywhere long enough to be missed', stat: 'grit' },
    rancher: { what: 'raised on cattle, fences and hard work', stat: 'strength' },
    gambler: { what: 'made a living reading faces across a card table', stat: 'wits' },
    preacher: { what: "a preacher's child, raised on sermons and supper visits", stat: 'charm' },
};

const PROMPT = [
    'Who were you before Dry Creek?',
    ...Object.entries(BACKGROUNDS).map(([name, { what, stat }]) => `  ${name.padEnd(9)} ${what} (${stat})`),
    'Choose one:',
].join('\n');

export function backgroundOf(character) {
    return character.components.western?.background ?? null;
}

/**
 * @param {{ backgroundBonus: number }} settings - The pack's settings.
 */
export function backgroundStep({ backgroundBonus }) {
    return {
        key: 'western-background',
        prompt: PROMPT,
        needed: (character) => !backgroundOf(character),
        answer(character, input) {
            const typed = input.trim().toLowerCase();
            const name = typed && Object.keys(BACKGROUNDS).find((key) => key.startsWith(typed));
            if (!name) {
                return { retry: "That's not one of the choices." };
            }
            character.components.western = { ...character.components.western, background: name };
            adjustBaseStat(character, BACKGROUNDS[name].stat, backgroundBonus);
        },
    };
}
