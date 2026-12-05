import assert from 'assert/strict';
import { renderColors, stripColors, capitalizeFirst, escapeColors, lineBreaksToSpaces } from '../modules/color.js';

// {rgb} cube codes map onto the real xterm 256-color cube:
// index = 16 + 36r + 6g + b - so {500} is index 196, {050} is 46, etc.
{
    assert.equal(renderColors('{500red'), '\x1b[38;5;196mred\x1b[0m');
    assert.equal(renderColors('{050green'), '\x1b[38;5;46mgreen\x1b[0m');
    assert.equal(renderColors('{005blue'), '\x1b[38;5;21mblue\x1b[0m');
    assert.equal(renderColors('{555white'), '\x1b[38;5;231mwhite\x1b[0m');
}

// A trailing "}" is tolerated (and consumed) as well as a bare token, so
// either authoring habit works identically
{
    assert.equal(renderColors('{500}red'), renderColors('{500red'));
}

// Single-letter aliases resolve to the same cube formula; case carries
// bright vs dark, not a separate "bold" code
{
    assert.equal(renderColors('{Rred'), '\x1b[38;5;196mred\x1b[0m'); // R -> [5,0,0]
    assert.equal(renderColors('{Kblack'), renderColors('{kblack'), 'K and k both resolve to the same dark grey');
}

// Style letters: u/U underline, x/X reset - independent of the color codes
{
    assert.equal(renderColors('{uunderlined'), '\x1b[4munderlined\x1b[0m');
    assert.equal(renderColors('plain{xreset'), 'plain\x1b[0mreset\x1b[0m');
}

// A trailing reset is appended only when a token was actually used - a
// plain string with no color in it round-trips completely unchanged
{
    assert.equal(renderColors('nothing to see here'), 'nothing to see here');
}

// An unrecognized "{" (not a valid 3-digit or 1-letter payload) is left
// alone as literal text, not eaten
{
    assert.equal(renderColors('{abc} and {9 and {'), '{abc} and {9 and {');
}

// stripColors removes tokens (both bare and trailing-brace forms) without
// touching anything else, and never throws on malformed-looking input
{
    assert.equal(stripColors('{500Room Name{x'), 'Room Name');
    assert.equal(stripColors('{500}Room Name{x}'), 'Room Name');
    assert.equal(stripColors('no color here'), 'no color here');
    assert.doesNotThrow(() => stripColors('{ { {500 {zzz'));
}

// {/ is a line break: a color still on stops there; with color off it's a
// plain newline
{
    assert.equal(renderColors('One.{/Two.'), 'One.\nTwo.', 'no color, no reset');
    assert.equal(renderColors('{RRed.{/}Plain.'), '\x1b[38;5;196mRed.\x1b[0m\nPlain.\x1b[0m');
    assert.equal(renderColors('{RRed.{x{/Plain.'), '\x1b[38;5;196mRed.\x1b[0m\nPlain.\x1b[0m', 'already reset');
    assert.equal(stripColors('{ROne.{x{/Two.'), 'One.\nTwo.');
    assert.equal(lineBreaksToSpaces('One.{/Two.{/}Three.'), 'One. Two. Three.');
    assert.equal(capitalizeFirst('{/two'), '{/Two');
}

// "{{" is a literal "{": a code shown, not used
{
    assert.equal(renderColors('{{R is red, {{/ a new line'), '{R is red, {/ a new line');
    assert.equal(stripColors('{{R and {{500'), '{R and {500');
    assert.equal(lineBreaksToSpaces('{{/ stays, {/ goes'), '{{/ stays,   goes');
    const typed = 'Jars.{/A {Ccold{x draft, {{ and all.';
    assert.equal(renderColors(escapeColors(typed)), typed, 'escapeColors shows codes as typed');
}

// capitalizeFirst skips past any leading tokens to capitalize the first
// real letter, instead of mangling the token itself
{
    assert.equal(capitalizeFirst('hello'), 'Hello');
    assert.equal(capitalizeFirst('{Cyour room{x'), '{CYour room{x');
    assert.equal(capitalizeFirst('{500}{utext'), '{500}{uText', 'multiple leading tokens are all skipped');
}

console.log('All tests passed');
