import test from "node:test";
import assert from "node:assert/strict";
import { chapterMastery, isStruggling, linkedChapters, mastery, planBoxHtml, planCourseIds, polishAdvice, studyLink } from "../study-plan.js";
import { gradeText, tokenize } from "../grader.js";

const base = { id: "Basic Math", name: "Basic Math", chapters: [{ id: "b1", name: "Chapter 1: Logs", mcqCount: 25 }, { id: "b2", name: "Chapter 2: Trig <b>", mcqCount: 25 }] };
const course = { id: "Adv", name: "Advanced", chapters: [{ id: "x", name: "Chapter 1: X", mcqCount: 5 }, { id: "m", name: "Mock", writtenCount: 5 }], plan: { courses: ["Basic Math"], chapters: { x: [{ courseId: "Basic Math", chapterId: "b1" }, { courseId: "Basic Math", chapterId: "b2" }, { courseId: "Gone", chapterId: "z" }] }, mocks: { m: { minutes: 60 } } } };
const ctx = progress => ({ course, courses: [course, base], progressOf: () => progress });

test("mastery looks at the latest answers and needs enough of them", () => {
    assert.equal(mastery("").state, "new");
    assert.equal(mastery("111").state, "started");
    assert.equal(mastery("1".repeat(9)).state, "ok");
    assert.equal(mastery("1111111100").state, "mastered");
    assert.equal(mastery("11100").state, "weak");
    assert.equal(mastery("0".repeat(10) + "1".repeat(20)).pct, 100);
    assert.equal(mastery("11111", 5).state, "mastered");
});

test("struggling needs at least 8 recent answers under 60%", () => {
    assert.equal(isStruggling("0000000"), false);
    assert.equal(isStruggling("00000001"), true);
    assert.equal(isStruggling("0000000000" + "1111111111"), false);
});

test("advice: weak base first, then untried, then the lesson", () => {
    const bad = "0000000000";
    assert.equal(polishAdvice(ctx({ recentAnswers: {} }), "x", "1111111111"), null);
    const weak = polishAdvice(ctx({ recentAnswers: { b1: "1111111111", b2: "10010" } }), "x", bad);
    assert.deepEqual([weak.kind, weak.links.map(l => l.chapterId)], ["polish", ["b2"]]);
    assert.equal(polishAdvice(ctx({ recentAnswers: { b1: "1111111111" } }), "x", bad).kind, "check");
    assert.equal(polishAdvice(ctx({ recentAnswers: { b1: "1111111111", b2: "1111111111" } }), "x", bad).kind, "lesson");
    assert.equal(polishAdvice(ctx(undefined), "x", bad), null);
});

test("links to missing courses are skipped and names are escaped", () => {
    assert.equal(linkedChapters(ctx({}), "x").length, 2);
    assert.deepEqual(planCourseIds(course), ["Basic Math", "Gone"]);
    assert.match(planBoxHtml(ctx({}), "x"), /Trig &lt;b&gt;/);
    assert.equal(studyLink("Basic Math", "b1", { courseId: "Adv", chapterId: "x" }), "/index.html?course=Basic+Math&chapter=b1&from=Adv&fromChapter=x");
    assert.deepEqual(chapterMastery(course, {}).map(c => c.id), ["x"]);
});

test("numbers in lists are read one by one", () => {
    const values = text => tokenize(text).filter(t => t.kind === "num").map(t => t.value);
    assert.deepEqual(values("[1,2,3] and 1,000,000 or 12,5"), [1, 2, 3, 1000000, 12, 5]);
    assert.equal(gradeText({ ideas: [{ points: 1, accept: "#1 #2 #3" }] }, "a is [1,2,3]").earned, 1);
});
