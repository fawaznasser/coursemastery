import test from "node:test";
import assert from "node:assert/strict";
import { buildProfile, checkQuestion, codeFacts, findPhrase, gradeCode, gradeText, parseRuleLine, questionPoints, stripCode, tokenize } from "../grader.js";

const profile = buildProfile({ synonyms: "water = h2o\nmembrane = plasma membrane", keepApart: "" });
const finds = (line, text, p = profile) => {
    const tokens = tokenize(text);
    tokens.original = text;
    return findPhrase(line, tokens, { profile: p, vocabulary: new Set() });
};

test("words must come in order, with a few words allowed between", () => {
    assert.ok(finds("water moves low high", "Water always moves from an area of low solute to one of high solute.").found);
    const wrong = finds("water moves low high", "Water moves from high solute to low solute.");
    assert.equal(wrong.found, false);
    assert.equal(wrong.scattered, true);
    assert.equal(finds("water energy", "Water crosses slowly through tiny protein channels embedded inside every living membrane using energy").found, false);
    assert.ok(finds("water ... energy", "Water crosses slowly through tiny protein channels embedded inside every living membrane using energy").found);
});

test("word forms, alternatives, prefixes, joined words and synonyms", () => {
    assert.ok(finds("molecule diffuse", "the molecules are diffusing").found);
    assert.ok(finds("solvent|water crosses", "H₂O crosses it").found);
    assert.ok(finds("diffus*", "by simple diffusion").found);
    assert.ok(finds("carbon_dioxide|co2 released", "CO2 is released").found);
    assert.ok(finds("carbon_dioxide|co2 released", "Carbon dioxide gets released").found);
    assert.equal(finds("carbon_dioxide", "carbon and dioxide").found, false);
    assert.ok(finds("membrane", "through the plasma membrane").found);
    assert.ok(finds("supply & demand", "Demand falls. Supply rises.").found);
    assert.equal(finds("supply & demand", "Demand falls.").found, false);
});

test("typos are forgiven, but look-alike terms are not", () => {
    const hit = finds("osmosis", "This is osmsis");
    assert.ok(hit.found);
    assert.deepEqual(hit.typos, [["osmsis", "osmosis"]]);
    assert.equal(finds("absorption", "adsorption").found, false);
    assert.equal(finds("hypertonic", "hypotonic").found, false);
    assert.equal(finds("mitosis", "meiosis").found, false);
    assert.equal(finds("afferent", "efferent").found, false);
    assert.equal(finds('"osmosis"', "osmsis").found, false);
    assert.equal(finds("prophage", "prophase", buildProfile({ keepApart: "prophage, prophase" })).found, false);
});

test("a negated statement is not the idea", () => {
    const hit = finds("requires energy", "Osmosis does not require energy");
    assert.equal(hit.found, false);
    assert.equal(hit.negated, true);
    assert.ok(finds("not require energy", "Osmosis does not require energy").found);
    assert.ok(finds("no|without energy", "It happens without any energy").found);
    assert.ok(finds("water moves gradient", "Water does not need energy and moves down its gradient").found);
    assert.ok(finds("requires energy", "It not only requires energy, it needs a pump").found);
    assert.ok(finds("requires energy", "Diffusion doesn't require energy. Active transport requires energy.").found);
});

test("numbers match by value", () => {
    assert.ok(finds("#12.5~0.1", "x = 12.45").found);
    assert.equal(finds("#12.5~0.1", "x = 12.7").found, false);
    assert.equal(finds("#3", "x = -3").found, false);
    assert.ok(finds("#-3", "x = −3").found);
    assert.ok(finds("#1500", "it costs 1,500 units").found);
    assert.ok(finds("#5%", "alpha = 0.05").found);
    assert.ok(finds("p < 0.05", "since p < .05 we reject").found);
    assert.ok(finds("#3", "5-3").found);
});

const osmosis = {
    kind: "text",
    ideas: [
        { label: "Water moves", points: 2, accept: "water moves|diffuses", partial: "movement" },
        { label: "Toward more solute", points: 2, accept: "low high solute\ntoward|to higher|more solute" },
        { label: "Passive", points: 1, accept: "passive\nno|without|not energy|atp" }
    ],
    flaws: [{ message: "Solute is not what moves in osmosis.", match: "solute|solutes moves|diffuses", penalty: 1 }],
    modelAnswer: "Water moves from low solute to higher solute without energy."
};

test("partial marks, missed ideas and flaws", () => {
    const full = gradeText(osmosis, osmosis.modelAnswer, profile);
    assert.deepEqual([full.earned, full.possible], [5, 5]);
    const half = gradeText(osmosis, "Movement of stuff, passive.", profile);
    assert.equal(half.earned, 2);
    assert.deepEqual(half.items.map(i => i.status), ["partial", "missed", "full"]);
    const flawed = gradeText(osmosis, "Solutes move across. It is passive.", profile);
    assert.equal(flawed.flaws.length, 1);
    assert.equal(flawed.earned, 0);
    const empty = gradeText(osmosis, "  ", profile);
    assert.deepEqual([empty.earned, empty.possible, empty.blank], [0, 5, true]);
});

test("steps out of sequence get half marks", () => {
    const part = { kind: "text", ordered: true, ideas: ["prophase", "metaphase", "anaphase", "telophase"].map(w => ({ label: w, points: 1, accept: w })) };
    assert.equal(gradeText(part, "Prophase, metaphase, anaphase, telophase").earned, 4);
    const swapped = gradeText(part, "Prophase, anaphase, metaphase, telophase");
    assert.equal(swapped.earned, 3.5);
    assert.equal(swapped.items.filter(i => i.status === "partial").length, 1);
});

const search = {
    kind: "code", language: "python",
    starter: "def binary_search(a, x):\n    pass",
    solution: "def binary_search(a, x):\n    low, high = 0, len(a) - 1\n    while low <= high:\n        mid = (low + high) // 2\n        if a[mid] == x:\n            return mid\n        if a[mid] < x:\n            low = mid + 1\n        else:\n            high = mid - 1\n    return -1",
    tests: [{ call: "binary_search([1, 3], 3)", expected: "1", points: 2 }],
    checkpoints: [
        { label: "Halves the range", points: 2, rules: "regex: //\\s*2" },
        { label: "Loop or recursion", points: 1, rules: "uses while\nuses recursion" },
        { label: "No built-in search", points: 1, rules: "not calls index && not uses in" }
    ],
    flaws: [{ message: "Checks every element.", match: "calls enumerate\ncalls range", penalty: 0 }]
};

test("code is marked on method even when it cannot be run", () => {
    const right = gradeCode(search, search.solution);
    assert.deepEqual([right.earned, right.possible], [4, 4]);
    assert.equal(right.notes.length, 1);
    const linear = gradeCode(search, "def binary_search(a, x):\n    # uses while and // 2\n    for i in range(len(a)):\n        if a[i] == x: return i\n    return -1");
    assert.equal(linear.earned, 0);
    assert.equal(linear.flaws[0].message, "Checks every element.");
    assert.equal(gradeCode(search, search.starter).earned, 0);
    assert.equal(gradeCode(search, "").earned, 0);
});

test("right output with the wrong method loses the method marks and says so", () => {
    const run = { tests: [{ status: "pass" }] };
    const r = gradeCode(search, "def binary_search(a, x):\n    return a.index(x)", run);
    assert.deepEqual([r.earned, r.possible], [2, 6]);
    assert.ok(r.flaws.some(f => /output is right/.test(f.message)));
});

test("reads Java and C++ structure", () => {
    const java = codeFacts("public class A { int fact(int n) { if (n < 2) return 1; return n * fact(n - 1); } void p() { for (int i=0;i<3;i++) { while (x) { y(); } } } }", "java");
    assert.deepEqual(java.recursive, ["fact"]);
    assert.equal(java.nested, true);
    const flat = codeFacts("int main() { for (int i = 0; i < f(3); i++) { a(); } for (;;) b(); /* for { for } */ return 0; }", "cpp");
    assert.equal(flat.nested, false);
    assert.deepEqual(flat.recursive, []);
    assert.equal(codeFacts("for (int i=0;i<n;i++)\n for (int j=0;j<n;j++) x++;", "java").nested, true);
    assert.equal(stripCode('x = "# not a comment"  # comment', "python").trim(), 'x = ""');
});

test("order rules and rule errors", () => {
    const part = { kind: "code", language: "java", checkpoints: [{ label: "o", points: 1, rules: "order: left<right mid|m return" }] };
    assert.equal(gradeCode(part, "while (left < right) { int m = 1; } return left;").earned, 1);
    assert.equal(gradeCode(part, "return m; left < right").earned, 0);
    assert.throws(() => parseRuleLine("while loop please"));
});

test("checkQuestion explains what is missing", () => {
    assert.deepEqual(checkQuestion({ prompt: "Q", parts: [osmosis, search] }, profile), []);
    assert.equal(questionPoints({ parts: [osmosis, search] }), 11);
    const bad = checkQuestion({ prompt: "", parts: [{ kind: "text", ideas: [{ label: "x", points: 1, accept: "#abc" }] }] });
    assert.equal(bad.length, 3);
});

test("languages the site cannot run are marked out of the method points only", () => {
    const part = { kind: "code", language: "java", solution: "int f(int n) { return n; }", tests: [{ call: "f(3)", expected: "3", points: 5 }], checkpoints: [{ label: "r", points: 2, rules: "uses return" }] };
    assert.equal(questionPoints({ parts: [part] }), 2);
    assert.equal(gradeCode(part, "").possible, 2);
    const r = gradeCode(part, part.solution);
    assert.deepEqual([r.earned, r.possible], [2, 2]);
    assert.match(r.notes[0], /f\(3\) should give 3/);
});
