// Character creation steps that packs add (see ARCHITECTURE.md's
// "Character creation"). Core asks for a name, a password, a description
// and (with recognition) a short description; a pack registers more
// questions, asked after those, in game order:
//
//   pack.registerCreationStep({
//       key: 'background',
//       prompt: (character) => `What's your background? (drifter, rancher, ...)`,
//       answer: (character, input) => {
//           if (!BACKGROUNDS[input]) return { retry: "That's not one of the choices." };
//           character.components.western = { background: input };
//       },
//       needed: (character) => !character.components.western?.background,
//   });
//
// The prompt may be text or a function of the character.
//
// `answer` returns nothing when the step is done, `{ note }` to say
// something as it moves on, or `{ retry }` to ask again (the retry text,
// then the prompt anew, so a prompt can show a fresh roll).
//
// Without `needed`, a step is asked of new characters only. With it, the
// step is asked whenever `needed` says yes, of new and returning
// characters alike: that's how a game that adds a step later asks the
// characters made before it. It's checked when the step comes up, so it can
// depend on earlier answers.
//
// A step that throws is logged and skipped, so a broken pack can't keep
// anyone from logging in. Packs that give out things rather than ask
// (starting gear, their own data) listen for `characterCreated` instead.
import { assertValidKey } from './content/keys.js';

const steps = [];

/**
 * @param {{ key: string, prompt: string|((character: object) => string),
 *   answer: (character: object, input: string) => ({ retry?: string, note?: string }|undefined),
 *   needed?: (character: object) => boolean }} step
 * @param {{ override?: boolean }} [options] - Replace a step with the same key.
 */
export function registerCreationStep(step, { override = false } = {}) {
    assertValidKey(String(step?.key ?? ''), 'creation step');
    if (typeof step.prompt !== 'string' && typeof step.prompt !== 'function') {
        throw new Error(`Creation step "${step.key}" needs a prompt (text or a function).`);
    }
    if (typeof step.answer !== 'function') {
        throw new Error(`Creation step "${step.key}" needs an answer function.`);
    }
    if (step.needed !== undefined && typeof step.needed !== 'function') {
        throw new Error(`Creation step "${step.key}"'s needed must be a function.`);
    }
    const at = steps.findIndex((s) => s.key === step.key);
    if (at !== -1 && !override) {
        throw new Error(`Creation step "${step.key}" is already registered; pass { override: true } to replace it.`);
    }
    if (at === -1 && override) {
        throw new Error(`Creation step "${step.key}" overrides nothing.`);
    }
    if (at === -1) {
        steps.push(step);
    } else {
        steps[at] = step;
    }
}

/** The registered steps, in registration order (core's own come before these, see login.js). */
export function creationSteps() {
    return steps;
}
