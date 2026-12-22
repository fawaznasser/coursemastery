const test = require("node:test");
const assert = require("node:assert/strict");
const { DynamoDBDocumentClient } = require("@aws-sdk/lib-dynamodb");

const table = new Map();
const copy = value => JSON.parse(JSON.stringify(value));
const keyOf = k => k.id ?? `${k.userId}|${k.courseId}`;
DynamoDBDocumentClient.prototype.send = async function send(command) {
    const input = command.input;
    switch (command.constructor.name) {
        case "GetCommand": return { Item: table.has(keyOf(input.Key)) ? copy(table.get(keyOf(input.Key))) : undefined };
        case "PutCommand": table.set(keyOf(input.Item), copy(input.Item)); return {};
        case "DeleteCommand": table.delete(keyOf(input.Key)); return {};
        case "ScanCommand": return { Items: input.Segment ? [] : [...table.values()].map(copy) };
        case "BatchWriteCommand":
            for (const request of Object.values(input.RequestItems)[0]) {
                if (request.PutRequest) table.set(request.PutRequest.Item.id, copy(request.PutRequest.Item));
                else table.delete(request.DeleteRequest.Key.id);
            }
            return {};
        default: throw new Error(command.constructor.name);
    }
};
const { handler } = require("../courses");
const progress = require("../progress");
const { validatePlan, normalizePlan } = require("../plan");

const call = async (method, path, body, groups = ["admin"]) => {
    const id = path.match(/^\/courses\/([^/?]+)$/)?.[1];
    const res = await handler({
        httpMethod: method, path, pathParameters: id ? { id } : {}, body: body && JSON.stringify(body),
        requestContext: { authorizer: { claims: { sub: "u", "cognito:groups": groups } } }
    });
    return { status: res.statusCode, body: JSON.parse(res.body || "null") };
};
const mcq = { question: "Q", options: ["A", "B"], answerIndex: 0, difficulty: "easy", explanation: "" };
const course = { id: "Adv 1", name: "Advanced", description: "", grading: { synonyms: "a = b" }, chapters: [{ id: "x", name: "Chapter 1", mcqs: [mcq], flips: [], lesson: "# L" }] };
const plan = { courses: ["Basic Math", "Basic Math"], chapters: { x: [{ courseId: "Basic Math", chapterId: "ch-6" }] }, mocks: { x: { minutes: 90, problems: { q1: { points: 40, chapters: ["x"] } } } } };

test("saving the study plan leaves chapters and questions alone, and other saves keep it", async () => {
    table.clear();
    assert.equal((await call("POST", "/courses", course)).status, 200);
    const before = (await call("GET", "/courses/Adv%201/chapters")).body;
    const saved = await call("PUT", "/courses/Adv%201", { planOnly: true, plan });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.plan.courses, ["Basic Math"]);
    assert.deepEqual((await call("GET", "/courses/Adv%201/chapters")).body, before);

    const summary = async () => (await call("GET", "/courses?summary=1")).body[0];
    assert.equal((await summary()).plan.mocks.x.minutes, 90);
    assert.equal((await summary()).grading.synonyms, "a = b");

    // An older admin page saves the course, a chapter, or adds one, without the plan.
    await call("PUT", "/courses/Adv%201", course);
    assert.equal((await summary()).plan.chapters.x.length, 1);
    await call("PUT", "/courses/Adv%201/chapters/x", { name: "Chapter 1", mcqs: [], flips: [] });
    await call("POST", "/courses/Adv%201/chapters", { name: "Chapter 2" });
    assert.equal((await summary()).plan.chapters.x.length, 1);
    assert.equal((await summary()).chapters.length, 2);
});

test("the study plan is for admins and real courses only", async () => {
    assert.equal((await call("PUT", "/courses/Adv%201", { planOnly: true, plan }, [])).status, 403);
    assert.equal((await call("PUT", "/courses/None", { planOnly: true, plan })).status, 404);
    assert.equal((await call("PUT", "/courses/__site_settings__", { planOnly: true, plan })).status, 404);
    assert.equal((await call("PUT", "/courses/Adv%201", { planOnly: true })).status, 400);
    assert.equal((await call("PUT", "/courses/Adv%201", { planOnly: true, plan: { mocks: { x: { minutes: 0 } } } })).status, 400);
});

test("rejects broken plans and tidies good ones", () => {
    assert.equal(validatePlan(undefined), null);
    assert.equal(validatePlan(plan), null);
    assert.match(validatePlan({ courses: "x" }), /list/);
    assert.match(validatePlan({ chapters: { a: [{ courseId: "c" }] } }), /chapter id/);
    assert.match(validatePlan({ mocks: { a: { minutes: 5, problems: { q: { points: -1 } } } } }), /above 0/);
    assert.deepEqual(normalizePlan({ chapters: { a: [] } }), { courses: [], chapters: {}, mocks: {} });
    assert.equal(normalizePlan(undefined), undefined);
});

test("recent answers are kept per chapter, newest last, up to 30", async () => {
    table.clear();
    const save = async body => JSON.parse((await progress.handler({
        httpMethod: "POST", pathParameters: { courseId: "C" }, body: JSON.stringify(body), requestContext: { authorizer: { claims: { sub: "u" } } }
    })).body);
    for (let i = 0; i < 32; i += 1) await save({ answer: { chapterId: "a", correct: i > 1 } });
    await save({ answer: { chapterId: "b", correct: true }, writtenScore: { key: "b:q", pct: 50 } });
    const last = await save({ answer: { chapterId: "a", correct: false } });
    assert.equal(last.recentAnswers.a, `${"1".repeat(29)}0`);
    assert.equal(last.recentAnswers.b, "1");
    assert.equal(last.writtenScores["b:q"], 50);
    assert.match(progress._test.validateProgress({ answer: { chapterId: "a" } }), /answer/);
});
