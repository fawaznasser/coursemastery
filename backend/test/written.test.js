const test = require("node:test");
const assert = require("node:assert/strict");

// A small in-memory DynamoDB, so whole requests can be tested.
const { DynamoDBDocumentClient } = require("@aws-sdk/lib-dynamodb");
const table = new Map();
DynamoDBDocumentClient.prototype.send = async function send(command) {
    const input = command.input;
    const copy = value => JSON.parse(JSON.stringify(value));
    switch (command.constructor.name) {
        case "GetCommand": return { Item: table.has(input.Key.id) ? copy(table.get(input.Key.id)) : undefined };
        case "PutCommand": table.set(input.Item.id, copy(input.Item)); return {};
        case "DeleteCommand": table.delete(input.Key.id); return {};
        case "ScanCommand": return { Items: input.Segment ? [] : [...table.values()].map(copy) };
        case "BatchWriteCommand":
            for (const request of Object.values(input.RequestItems)[0]) {
                if (request.PutRequest) table.set(request.PutRequest.Item.id, copy(request.PutRequest.Item));
                else table.delete(request.DeleteRequest.Key.id);
            }
            return {};
        default: throw new Error(`Unexpected ${command.constructor.name}`);
    }
};

const { handler, _test } = require("../courses");
const progress = require("../progress");

const question = {
    id: "q1",
    prompt: "Explain osmosis.",
    difficulty: "medium",
    parts: [
        { kind: "text", prompt: "Define it.", ideas: [{ label: "Water moves", points: 2, accept: "water moves" }], flaws: [], modelAnswer: "Water moves..." },
        { kind: "code", language: "python", solution: "def f(x):\n    return x", starter: "def f(x):\n    ", tests: [{ call: "f(1)", expected: "1", points: 1 }], checkpoints: [] }
    ]
};
const mcq = { question: "Q", options: ["A", "B"], answerIndex: 0, difficulty: "easy", explanation: "" };

async function call(method, path, body, params = {}) {
    const res = await handler({
        httpMethod: method, path, pathParameters: params, body: body && JSON.stringify(body),
        requestContext: { authorizer: { claims: { sub: "u", "cognito:groups": ["admin"] } } }
    });
    return { status: res.statusCode, body: JSON.parse(res.body || "null") };
}

test("written questions survive saves from pages that don't know about them", async () => {
    const base = { id: "C 1", name: "Course", description: "", chapters: [{ id: "a", name: "Chapter 1", mcqs: [mcq], flips: [], written: [question] }, { id: "b", name: "Chapter 2", mcqs: [], flips: [] }] };
    assert.equal((await call("POST", "/courses", { ...base, grading: { synonyms: "water = h2o" } })).status, 200);
    const chapters = async () => (await call("GET", "/courses/C%201/chapters")).body;
    const saved = (await chapters())[0].written;
    assert.equal(saved.length, 1);
    assert.equal(saved[0].id, "q1");
    assert.equal(saved[0].parts[1].tests[0].expected, "1");

    // Older page: chapter save, then whole-course save, without `written`.
    assert.equal((await call("PUT", "/courses/C%201/chapters/a", { name: "Chapter 1", mcqs: [mcq, mcq], flips: [] })).status, 200);
    assert.equal((await chapters())[0].written.length, 1);
    assert.equal((await chapters())[0].mcqs.length, 2);
    const { written, ...oldChapter } = base.chapters[0];
    assert.equal((await call("PUT", "/courses/C%201", { ...base, chapters: [oldChapter, base.chapters[1]] }, { id: "C%201" })).status, 200);
    assert.deepEqual((await chapters())[0].written, saved);

    const list = (await call("GET", "/courses?summary=1")).body;
    assert.equal(list[0].chapters[0].writtenCount, 1);
    assert.equal(list[0].grading.synonyms, "water = h2o");

    // An explicit empty list removes them.
    assert.equal((await call("PUT", "/courses/C%201/chapters/a", { name: "Chapter 1", mcqs: [], flips: [], written: [] })).status, 200);
    assert.equal((await chapters())[0].written.length, 0);
    assert.equal([...table.keys()].filter(k => k.includes("written-")).length, 0);
});

test("rejects broken written questions", () => {
    const check = change => _test.validateChapter({ name: "c", written: [{ ...question, ...change }] });
    assert.equal(check({}), null);
    assert.match(check({ parts: [] }), /at least one part/);
    assert.match(check({ difficulty: "x" }), /difficulty/);
    assert.match(check({ id: "" }), /id/);
    assert.match(check({ parts: [{ kind: "text", ideas: [{ points: -1 }] }], prompt: "x" }), /0 or more/);
    assert.match(check({ parts: [{ kind: "code", language: "cobol", tests: [{}] }] }), /language/);
    assert.match(_test.validateChapter({ name: "c", written: [question, question] }), /same id/);
});

test("keeps the best written mark", async () => {
    const save = async pct => JSON.parse((await progress.handler({
        httpMethod: "POST", pathParameters: { courseId: "C" }, body: JSON.stringify({ writtenScore: { key: "a:q1", pct } }),
        requestContext: { authorizer: { claims: { sub: "u" } } }
    })).body);
    table.clear();
    const send = DynamoDBDocumentClient.prototype.send;
    let item;
    DynamoDBDocumentClient.prototype.send = async c => (c.constructor.name === "GetCommand" ? { Item: item } : ((item = c.input.Item), {}));
    assert.equal((await save(80)).writtenScores["a:q1"], 80);
    assert.equal((await save(40)).writtenScores["a:q1"], 80);
    DynamoDBDocumentClient.prototype.send = send;
    assert.match(progress._test.validateProgress({ writtenScore: { key: "a", pct: 120 } }), /0-100/);
});

test("activity is only recorded for real courses and chapters", async () => {
    table.clear();
    const seen = [];
    const send = DynamoDBDocumentClient.prototype.send;
    DynamoDBDocumentClient.prototype.send = async function (c) {
        if (c.constructor.name === "UpdateCommand") { seen.push(c.input.Key.id); return {}; }
        return send.call(this, c);
    };
    await call("POST", "/courses", { id: "C 1", name: "Course", description: "", chapters: [{ id: "a", name: "Chapter 1" }] });
    const act = async body => (await handler({ httpMethod: "POST", path: "/activity", body: JSON.stringify(body), requestContext: { authorizer: { claims: { sub: "u" } } } })).statusCode;
    assert.equal(await act({ event: "visit" }), 204);
    assert.equal(await act({ event: "course", courseId: "C 1" }), 204);
    assert.equal(await act({ event: "chapter", courseId: "C 1", chapterId: "a" }), 204);
    seen.length = 0;
    assert.equal(await act({ event: "course", courseId: "made up" }), 404);
    assert.equal(await act({ event: "chapter", courseId: "C 1", chapterId: "zzz" }), 404);
    assert.equal(await act({ event: "answers", courseId: "__site_settings__", count: 1 }), 404);
    assert.equal(seen.length, 0);
    DynamoDBDocumentClient.prototype.send = send;
});
