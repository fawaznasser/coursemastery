const test = require("node:test");
const assert = require("node:assert/strict");

const student = require("../student");
const reports = require("../reports");
const T = student._test;

// A small stand-in for the table: one Map, with the conditions we use.
function fakeDb() {
    const items = new Map();
    const key = k => k.id ?? `${k.userId}|${k.courseId}`;
    const fail = () => { throw Object.assign(new Error("condition"), { name: "ConditionalCheckFailedException" }); };
    return {
        items,
        async send({ constructor: { name }, input }) {
            if (name === "GetCommand") return { Item: structuredClone(items.get(key(input.Key))) };
            if (name === "PutCommand") {
                const old = items.get(key(input.Item));
                if (input.ConditionExpression?.startsWith("attribute_not") && old) fail();
                if (input.ConditionExpression?.startsWith("rev") && old?.rev !== input.ExpressionAttributeValues[":rev"]) fail();
                items.set(key(input.Item), structuredClone(input.Item));
                return {};
            }
            if (name === "UpdateCommand") {
                const old = items.get(key(input.Key)) || { ...input.Key, n: 0 };
                if (old.n >= input.ExpressionAttributeValues[":max"]) fail();
                items.set(key(input.Key), { ...old, n: old.n + 1 });
                return {};
            }
            if (name === "DeleteCommand") { items.delete(key(input.Key)); return {}; }
            if (name === "QueryCommand") return { Items: [...items.values()].filter(i => i.userId === input.ExpressionAttributeValues[":u"]).map(i => structuredClone(i)) };
            throw new Error(name);
        }
    };
}
const today = new Date().toISOString().slice(0, 10);
const monday = T.mondayOf(today);
let n = 0;
const answers = (count, correct, level = "medium", tag = "q") => Array.from({ length: count }, (_, i) => ({ key: `${tag}${i}`, correct, level }));
const activity = (list, extra = {}) => ({ id: `batch-${n += 1}`, day: today, count: list.length, answers: list, ...extra });
const call = (db, sub, id, method, body, isAdmin = false) => student.handle({ db, table: "P", sub, isAdmin, id, method, query: { day: today }, body });

test("streaks count days in a row and survive an unfinished today", () => {
    const d = i => T.addDays("2026-12-23", -i);
    const days = { [d(1)]: 10, [d(2)]: 12, [d(3)]: 40, [d(5)]: 10 };
    assert.equal(T.streakOf(days, "2026-12-23").current, 3);
    assert.equal(T.streakOf({ ...days, [d(0)]: 9 }, "2026-12-23").current, 3);
    assert.equal(T.streakOf({ ...days, [d(0)]: 10 }, "2026-12-23").current, 4);
    assert.equal(T.streakOf({ [d(2)]: 50 }, "2026-12-23").current, 0);
    assert.equal(T.mondayOf("2026-12-27"), "2026-12-21");
    assert.equal(T.mondayOf("2026-12-28"), "2026-12-28");
});

test("a question counts once a week, a resent batch once, and a day has a limit", () => {
    let p = T.applyActivity({}, activity(answers(10, true)));
    assert.deepEqual([p.week.points, p.week.right, p.week.answered, p.days[today], p.best], [20, 10, 10, 10, 1]);
    const again = activity([...answers(10, true), ...answers(10, false, "hard", "w")]);
    p = T.applyActivity(p, again);
    assert.deepEqual([p.week.points, p.week.answered, T.scoreOf(p.week), p.days[today]], [20, 20, 10, 30]);
    assert.equal(T.applyActivity(p, again), p);
    p = T.applyActivity(p, activity(answers(400, true, "easy", "z")));
    assert.equal(p.week.answered, T.DAY_CAP);
    assert.throws(() => T.applyActivity(p, activity([], { count: 5, day: "2020-01-01" })), student.BadRequest);
    assert.throws(() => T.applyActivity(p, activity([{ key: "a", correct: true, level: "constructor" }])), student.BadRequest);
});

test("late work joins two runs of study days into the best streak", () => {
    const d = i => T.addDays(today, -i);
    const p = T.applyActivity({ days: { [d(3)]: 10, [d(1)]: 10, [today]: 10 }, best: 2 }, activity([], { count: 10, day: d(2) }));
    assert.equal(p.best, 4);
});

test("nobody is on the board without choosing a name, and hiding removes the row", async () => {
    const db = fakeDb();
    await call(db, "sub-a", "__me__", "POST", { activity: activity(answers(20, true)) });
    let board = await call(db, "sub-b", "__board__", "GET");
    assert.equal(board.thisWeek.total, 0);
    board = await call(db, "sub-a", "__board__", "POST", { board: { hidden: false, name: " Night  Owl " } });
    assert.deepEqual(board.thisWeek.rows, [{ rank: 1, name: "Night Owl", score: 40, answered: 20, accuracy: 100, me: true }]);
    board = await call(db, "sub-b", "__board__", "GET");
    assert.equal(JSON.stringify(board).includes("sub-a"), false);
    assert.equal(board.thisWeek.rows[0].me, undefined);
    await assert.rejects(call(db, "sub-b", "__board__", "POST", { board: { hidden: false, name: "night-owl" } }), /already using/);
    await call(db, "sub-b", "__board__", "POST", { board: { hidden: false, name: "بومة" } });
    await call(db, "sub-b", "__me__", "POST", { activity: activity(answers(30, true, "hard")) });
    board = await call(db, "sub-a", "__board__", "GET");
    assert.deepEqual(board.thisWeek.rows.map(r => [r.rank, r.name, r.me]), [[1, "بومة", undefined], [2, "Night Owl", true]]);
    board = await call(db, "sub-a", "__board__", "POST", { board: { hidden: true } });
    assert.deepEqual([board.thisWeek.total, board.me.hidden, board.me.would], [1, true, 2]);
    // Work done while hidden stays off the board.
    await call(db, "sub-a", "__me__", "POST", { activity: activity(answers(5, true, "easy", "k")) });
    assert.equal(db.items.has(`__board__#${monday}|sub-a`), false);
});

test("only an admin can take a name down", async () => {
    const db = fakeDb();
    await call(db, "sub-a", "__me__", "POST", { activity: activity(answers(20, true)) });
    await call(db, "sub-a", "__board__", "POST", { board: { hidden: false, name: "Rude" } });
    const id = T.publicId("sub-a");
    await assert.rejects(call(db, "sub-b", "__board__", "POST", { remove: id }), e => e === "Forbidden");
    assert.equal((await call(db, "boss", "__board__", "GET", null, true)).thisWeek.rows[0].id, id);
    assert.equal((await call(db, "boss", "__board__", "POST", { remove: id }, true)).thisWeek.total, 0);
    const me = await call(db, "sub-a", "__me__", "GET");
    assert.deepEqual([me.board.name, me.board.hidden, me.board.removed], [null, true, true]);
});

test("names", () => {
    for (const bad of ["a", "x".repeat(21), "<b>hi</b>", "a@b.com", "Admin", "Course Mastery", "...", null]) assert.throws(() => T.cleanName(bad), student.BadRequest);
    for (const good of ["Badminton fan", "ليلى", "J.J-2"]) assert.equal(T.cleanName(good), good);
});

test("exam plans are checked, saved, replaced and deleted", async () => {
    const db = fakeDb();
    const plan = { id: "plan-1", courseId: "EECE 230", name: "Final", date: "2027-01-20", chapters: ["c1"], off: [0], offDates: [], items: [{ day: "2027-01-02", type: "learn", chapters: ["c1"], done: true, junk: 1 }] };
    await call(db, "a", "__me__", "POST", { plan });
    await call(db, "a", "__me__", "POST", { plan: { ...plan, name: "Final exam" } });
    let me = await call(db, "a", "__me__", "GET");
    assert.equal(me.plans.length, 1);
    assert.equal(me.plans[0].name, "Final exam");
    assert.deepEqual(me.plans[0].items[0], { day: "2027-01-02", type: "learn", chapters: ["c1"], done: true });
    for (const bad of [{ date: "2027-02-31" }, { chapters: [] }, { off: [7] }, { name: " " }, { items: [{ day: "2027-01-02", type: "x", chapters: ["c1"] }] }]) {
        await assert.rejects(call(db, "a", "__me__", "POST", { plan: { ...plan, ...bad } }), student.BadRequest);
    }
    me = await call(db, "a", "__me__", "POST", { deletePlan: "plan-1" });
    assert.deepEqual(me.plans, []);
    assert.equal(await call(db, "a", "__other__", "GET"), null);
});

test("two tabs saving at once lose nothing", async () => {
    const db = fakeDb();
    await Promise.all(Array.from({ length: 4 }, (_, i) => call(db, "a", "__me__", "POST", { activity: activity(answers(3, true, "easy", `t${i}-`)) })));
    assert.equal((await call(db, "a", "__me__", "GET")).streak.today, 12);
});

test("a report is kept once per student and question, with a daily limit", async () => {
    const db = fakeDb();
    const report = { courseId: "Bio 201", chapterId: "c1", key: "k1", kind: "mcq", reason: "wrong", question: "What is X?", note: "B is right" };
    assert.equal(reports.validateReport(report), null);
    for (const bad of [{ reason: "" }, { kind: "user" }, { question: "" }, { note: "x".repeat(601) }]) assert.ok(reports.validateReport({ ...report, ...bad }));
    await reports.saveReport(db, "F", "sub-a", report);
    await reports.saveReport(db, "F", "sub-a", { ...report, note: "changed" });
    const saved = [...db.items.values()].filter(i => i.type === "report");
    assert.deepEqual([saved.length, saved[0].note, JSON.stringify(saved).includes("sub-a")], [1, "changed", false]);
    for (let i = 2; i < reports.MAX_PER_DAY; i += 1) assert.equal(await reports.saveReport(db, "F", "sub-a", report), true);
    assert.equal(await reports.saveReport(db, "F", "sub-a", report), false);
});
