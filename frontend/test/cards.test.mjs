import test from "node:test";
import assert from "node:assert/strict";
import { dayOf, nextState, pickSession, readStates, summary, writeStates } from "../flip-view.js";
import { shuffled, speedQuestions } from "../speed-view.js";

test("a known card waits longer each time, a missed one starts over", () => {
    let s;
    const gaps = [];
    for (let day = 100, i = 0; i < 6; i += 1) { s = nextState(s, true, day); gaps.push(s.due - day); day = s.due; }
    assert.deepEqual(gaps, [1, 3, 7, 16, 35, 35]);
    assert.deepEqual(nextState({ box: 4, due: 9 }, false, 200), { box: 0, due: 200 });
    assert.equal(nextState({ box: 0, due: 200 }, true, 200).due, 201);
});

test("states survive saving, stay short, and bad text is ignored", () => {
    const map = new Map([["1z141z3", { box: 5, due: 20810 }], ["a", { box: 0, due: 20445 }]]);
    const list = writeStates(map);
    assert.ok(list.every(t => t.length <= 32));
    assert.deepEqual([...readStates([...list, "junk", "x.9.1", ""])], [...map]);
});

test("a round has overdue cards first, then new ones, and skips the rest", () => {
    const cards = ["a", "b", "c", "d"].map(key => ({ key }));
    const st = { a: { box: 2, due: 12 }, b: { box: 1, due: 9 }, c: { box: 1, due: 10 } };
    const of = c => st[c.key];
    assert.deepEqual(pickSession(cards, of, 10).map(c => c.key), ["b", "c", "d"]);
    assert.equal(pickSession(cards, of, 10, 2).length, 2);
    assert.deepEqual(summary(cards, of, 10), { due: 2, fresh: 1, later: 1, known: 0, next: 12 });
    assert.equal(dayOf(Date.now() + 86_400_000) - dayOf(), 1);
});

test("the speed round uses only quick questions", () => {
    const q = (question, answerIndex = 0) => ({ question, options: ["1", "2"], answerIndex });
    assert.equal(speedQuestions([q("In your head: 2 × 3"), q("Explain"), q("In your head: x", -1)]).length, 1);
    assert.deepEqual(shuffled([1, 2, 3, 4]).sort(), [1, 2, 3, 4]);
});
