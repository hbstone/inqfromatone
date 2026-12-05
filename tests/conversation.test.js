// What's just been said around an NPC (modules/npcs/conversation.js), and
// how a higher tier sees it (brainContext.js).
import assert from 'assert/strict';
import { World } from '../modules/World.js';
import { Npc } from '../modules/Npc.js';
import { say } from '../modules/commands/say.js';
import { sayto } from '../modules/commands/sayto.js';
import { ask } from '../modules/commands/ask.js';
import { emote } from '../modules/commands/emote.js';
import { brainContext, renderBrainContext } from '../modules/npcs/brainContext.js';
import {
    listenToConversations,
    noteSpeech,
    recentTalk,
    RECENT_MAX,
    RECENT_MINUTES,
} from '../modules/npcs/conversation.js';
import { rememberSaid } from '../modules/npcs/knowledge.js';
import { adjustSentiment } from '../modules/npcs/relationships.js';
import { gameMinutes } from '../modules/gameClock.js';
import { setHigherTier } from '../modules/npcs/switchboard.js';
import { reset as resetScheduler } from '../modules/scheduler.js';
import { makeCharacter, lastMessage, nextAnswer } from './helpers.js';

listenToConversations();

const TIME = { hour: 12, phase: 'day' };

const KEEPER = {
    id: 'test/grounds/keeper',
    name: 'an old groundskeeper',
    keywords: ['groundskeeper', 'keeper'],
    toldReply: { emote: 'nods.', escalate: true },
    topics: [{ keywords: ['rake'], says: 'Had her for years.' }],
};

function setUp(template = KEEPER) {
    const world = new World();
    const yard = world.getRoomById(world.addRoom('Yard', 'A yard.', 'test/grounds/yard'));
    const keeper = new Npc(template, yard.id);
    const dog = new Npc({ id: 'test/grounds/dog', name: 'a yellow dog', keywords: ['dog'] }, yard.id);
    const alice = makeCharacter('Alice');
    const bob = makeCharacter('Bob');
    for (const c of [keeper, dog, alice, bob]) {
        yard.addCharacter(c);
    }
    return { world, yard, keeper, dog, alice, bob };
}

const view = (npc, asker, room) => brainContext(npc, { asker, room, time: TIME, now: gameMinutes() });

// Said and done in the room: an NPC that can escalate follows it, its own
// scripted answers included; one that can't (the dog) keeps nothing
{
    const { world, yard, keeper, dog, alice, bob } = setUp();
    say(world, ['Morning', 'all.'], bob);
    emote(world, ['holds', 'up', 'a', 'brass', 'key.'], alice);
    sayto(world, ['keeper', 'Nice', 'rake.'], alice);
    await nextAnswer();
    ask(world, ['keeper', 'about', 'the', 'weather'], bob);
    await nextAnswer();

    assert.deepEqual(
        recentTalk(keeper).map(({ kind, by, to, text, says }) => [kind, by?.seenAs ?? 'self', to?.seenAs, text, says]),
        [
            ['say', 'Bob', undefined, 'Morning all.', undefined],
            ['emote', 'Alice', undefined, 'holds up a brass key.', undefined],
            ['say', 'Alice', undefined, 'Nice rake.', undefined],
            ['answer', 'self', 'Alice', undefined, 'Had her for years.'],
            ['ask', 'Bob', undefined, 'the weather', undefined],
            ['answer', 'self', 'Bob', undefined, undefined], // an emote: doesn't know
        ],
    );
    assert.equal(recentTalk(dog).length, 0);

    const text = renderBrainContext(view(keeper, alice, yard), {
        asked: 'Could it be yours?',
        kind: 'say',
    });
    assert.match(text, /^What has been said and done around you just now, oldest first:$/m);
    assert.match(text, /^- "Bob" said: "Morning all\."$/m);
    assert.match(text, /^- The one asking \(doing\): "holds up a brass key\."$/m);
    assert.match(text, /^- The one asking said to you: "Nice rake\."$/m);
    assert.match(text, /^- You, to the one asking: "Had her for years\."$/m);
    assert.match(text, /^- "Bob" asked you about "the weather"$/m);
    assert.ok(text.indexOf('just now, oldest first') < text.indexOf('They say to you'), 'before the question');
}

// Only what it could perceive: nothing heard while it can't hear
{
    const { world, keeper, alice } = setUp({ ...KEEPER, senses: { hearing: false } });
    say(world, ['Hello?'], alice);
    emote(world, ['waves.'], alice);
    assert.deepEqual(
        recentTalk(keeper).map((line) => line.kind),
        ['emote'],
    );
}

// Speech inside an emote needs hearing; the rest needs sight
const PEARLS = ['clutches', 'her', 'pearls.', '"Well,', 'I', 'never!"'];
{
    // Sees, can't hear: what she did, not what she said
    const { world, yard, keeper, alice } = setUp({ ...KEEPER, senses: { hearing: false } });
    emote(world, PEARLS, alice);
    const [line] = recentTalk(keeper);
    assert.equal(line.kind, 'emote');
    assert.equal(line.by.seenAs, 'Alice');
    assert.deepEqual(line.parts, [{ said: false, text: 'clutches her pearls.' }, { unheard: true }]);
    // The game's marker is outside the player's quoted words, so typing
    // it can't pass for the real thing
    emote(world, ['leans', 'in.', '(says', 'something', 'you', "can't", 'hear)'], alice);
    const text = renderBrainContext(view(keeper, alice, yard), { asked: 'Hm?' });
    assert.match(text, /^- The one asking \(doing\): "clutches her pearls\." \(says something you can't hear\)$/m);
    assert.match(text, /^- The one asking \(doing\): "leans in\. \(says something you can't hear\)"$/m);
}
{
    // Hears, can't see: what she said, from someone unseen; a wordless
    // emote isn't noticed at all
    const { world, yard, keeper, alice } = setUp({ ...KEEPER, senses: { sight: false } });
    emote(world, PEARLS, alice);
    emote(world, ['waves.'], alice);
    const talk = recentTalk(keeper);
    assert.equal(talk.length, 1);
    assert.equal(talk[0].kind, 'say');
    assert.equal(talk[0].text, 'Well, I never!');
    const text = renderBrainContext(view(keeper, alice, yard), { asked: 'Hm?' });
    assert.match(text, /^- Someone you couldn't see said: "Well, I never!"$/m);
    assert.ok(!/The one asking said/.test(text), "not tied to the asker, whom it didn't see say it");
}
{
    // A discreet NPC keeps an unseen voice out of everyone's context (it
    // can't know whose exchange it was) without counting it as something
    // it's keeping back
    const { world, yard, keeper, alice } = setUp({
        ...KEEPER,
        senses: { sight: false },
        discretion: { sharesWhen: { sentiment: { min: 1 } } },
    });
    emote(world, PEARLS, alice);
    const toAlice = view(keeper, alice, yard);
    assert.equal(toAlice.conversation.length, 0);
    assert.equal(toAlice.withheld, 0);
    assert.ok(!/rather not tell/.test(renderBrainContext(toAlice, { asked: 'Hm?' })));
}

// The latest RECENT_MAX lines, from the last RECENT_MINUTES game minutes
{
    const { yard, keeper, alice } = setUp();
    for (let i = 0; i < RECENT_MAX + 3; i++) {
        noteSpeech({ room: yard, speaker: alice, kind: 'say', text: `Line ${i}.` }, 1000);
    }
    assert.equal(recentTalk(keeper, 1000).length, RECENT_MAX);
    assert.equal(recentTalk(keeper, 1000).at(-1).text, `Line ${RECENT_MAX + 2}.`);
    assert.equal(recentTalk(keeper, 1000 + RECENT_MINUTES + 1).length, 0);
}

// A discreet NPC only sees its exchange with whoever's asking now: its
// answer to someone it trusts stays out of a stranger's context
{
    const { world, yard, keeper, alice, bob } = setUp({
        ...KEEPER,
        discretion: { sharesWhen: { sentiment: { min: 1 } } },
    });
    adjustSentiment(keeper, bob, 3, 'old friend');
    noteSpeech({ room: yard, speaker: bob, kind: 'say', text: 'Where did Carol go?', to: keeper });
    noteSpeech({ room: yard, speaker: keeper, kind: 'answer', answer: { says: 'West, to the mill.' }, to: bob });
    sayto(world, ['keeper', 'Lovely', 'day.'], alice);

    const toAlice = view(keeper, alice, yard);
    assert.ok(!JSON.stringify(toAlice.conversation).includes('mill'), "Bob's answer isn't shown to Alice");
    assert.ok(JSON.stringify(toAlice.conversation).includes('Lovely day'), 'her own exchange is');
    assert.ok(toAlice.withheld >= 2);
    assert.ok(JSON.stringify(view(keeper, bob, yard).conversation).includes('mill'), 'Bob sees his');
}

// An NPC whose toldReply escalates converses: everything said to it goes
// up, a topic it mentions being the usual answer, not a canned reply.
// Asking still answers from topics as written.
{
    const { world, alice } = setUp();
    const requests = [];
    setHigherTier((request) => {
        requests.push(request);
        return { says: 'Had her longer than my teeth.' };
    });
    try {
        sayto(world, ['keeper', 'Is', 'that', 'rake', 'old?'], alice);
        await nextAnswer();
        assert.equal(requests.length, 1, 'a topic mentioned in passing still goes up');
        assert.equal(requests[0].fallback.says, 'Had her for years.', 'with the topic as the usual answer');
        assert.match(lastMessage(alice), /Had her longer than my teeth/);

        ask(world, ['keeper', 'about', 'the', 'rake'], alice);
        await nextAnswer();
        assert.match(lastMessage(alice), /Had her for years\./);
        assert.equal(requests.length, 1, 'ask answers the unescalated topic as written');
    } finally {
        setHigherTier(null);
        resetScheduler();
    }
}

// A higher tier answering in turn works from the conversation as it stood
// when it was asked, plus the NPC's own answers since: not the question
// itself, nor anything asked after it
{
    const { world, alice, bob } = setUp();
    const views = [];
    setHigherTier(({ asked, view }) => {
        views.push(view.conversation.map((line) => line.text ?? line.says));
        return { says: `About ${asked}: yes.` };
    });
    try {
        say(world, ['Morning.'], bob);
        sayto(world, ['keeper', 'First', 'thing.'], alice);
        sayto(world, ['keeper', 'Second', 'thing.'], bob);
        await nextAnswer();
        await nextAnswer();
        assert.deepEqual(views, [['Morning.'], ['Morning.', 'First thing.', 'About First thing.: yes.']]);
        assert.equal(lastMessage(bob), 'An old groundskeeper says, "About Second thing.: yes."');
    } finally {
        setHigherTier(null);
        resetScheduler();
    }
}

// What it said lately that's in the conversation isn't listed twice
{
    const { world, yard, keeper, alice } = setUp();
    const now = gameMinutes();
    rememberSaid(keeper, alice, 'the key', { says: 'Long ago.' }, [], now - 120);
    rememberSaid(keeper, alice, 'it', { says: 'Might be.' }, [], now);
    sayto(world, ['keeper', 'Thanks.'], alice);
    assert.deepEqual(
        view(keeper, alice, yard).said.map((s) => s.says),
        ['Long ago.'],
    );
}

console.log('All tests passed');
