import test from "node:test";
import assert from "node:assert/strict";
import { addDays, buildItems, daysBetween, isOff, localDay, missed, respread, studyDays, toIcs, toggleDayOff } from "../exam-plan.js";
import { createActivity } from "../activity.js";

const today = "2026-12-23";
const ids = n => Array.from({ length: n }, (_, i) => `c${i + 1}`);
const info = id => ({ questions: 60, state: "new", exam: id.startsWith("mock") });
const plan = (n, days, extra = {}) => ({ id: "p1", courseId: "X", name: "Final", date: addDays(today, days), chapters: ids(n), off: [], offDates: [], items: [], ...extra });

test("every chapter is learned, in order, before the exam and never on a day off", () => {
    for (const n of [1, 3, 8, 15, 40]) for (const days of [1, 2, 3, 5, 9, 14, 30, 90]) for (const off of [[], [0, 6], [5]]) for (const mocks of [0, 1, 3]) {
        const p = plan(n, days, { off });
        p.chapters = [...p.chapters, ...Array.from({ length: mocks }, (_, i) => `mock-${i + 1}`)];
        const items = buildItems(p, today, info);
        const open = studyDays(p, today);
        const where = `${n} chapters, ${days} days, off ${off}, ${mocks} mocks`;
        assert.deepEqual([...new Set(items.filter(i => i.type === "learn").flatMap(i => i.chapters))], ids(n), where);
        assert.ok(items.every(i => i.day >= today && i.day < p.date), where);
        if (open.length) assert.ok(items.every(i => open.includes(i.day)), where);
        if (open.length > 1) {
            assert.equal(new Set(items.filter(i => i.type === "exam").flatMap(i => i.chapters)).size, mocks, where);
            assert.equal(items.at(-1).type, "mixed", where);
            assert.equal(items.at(-1).day, open.at(-1), where);
        }
        const load = open.map(d => items.filter(i => i.day === d && i.type === "learn").length);
        assert.ok(Math.max(...load, 0) - Math.min(...load.slice(0, Math.max(1, load.findLastIndex(x => x)))) <= Math.max(3, Math.ceil(n / open.length)), where);
    }
});

test("each chapter comes back at least 3 days after it was learned", () => {
    const items = buildItems(plan(6, 21), today, info);
    const learned = Object.fromEntries(items.filter(i => i.type === "learn").map(i => [i.chapters[0], i.day]));
    const reviews = items.filter(i => i.type === "review");
    assert.ok(reviews.length >= 4);
    for (const r of reviews) for (const id of r.chapters) assert.ok(daysBetween(learned[id], r.day) >= 3);
});

test("planning again keeps what is done and moves the rest forward", () => {
    const p = plan(8, 20);
    p.items = buildItems(p, today, info).map((item, i) => (i < 3 ? { ...item, done: true } : item));
    const later = addDays(today, 8);
    assert.ok(missed(p, later).length > 0);
    const items = respread(p, later, info);
    assert.equal(items.filter(i => i.done).length, 3);
    assert.equal(missed({ ...p, items }, later).length, 0);
    const done = new Set(p.items.filter(i => i.done && i.type === "learn").flatMap(i => i.chapters));
    const open = new Set(p.items.filter(i => !i.done && i.type === "learn").flatMap(i => i.chapters));
    const again = new Set(items.filter(i => !i.done && i.type === "learn").flatMap(i => i.chapters));
    assert.deepEqual([...again].sort(), ids(8).filter(id => open.has(id) || !done.has(id)).sort());
});

test("a day off passes its open tasks on", () => {
    const p = plan(8, 20);
    p.items = buildItems(p, today, info);
    const n = p.items.filter(i => i.day === today).length;
    const off = toggleDayOff(p, today);
    assert.ok(isOff(off, today));
    assert.equal(off.items.length, p.items.length);
    assert.equal(off.items.filter(i => i.day === today).length, 0);
    assert.ok(off.items.filter(i => i.day === addDays(today, 1)).length >= n);
    assert.equal(isOff(toggleDayOff(off, today), today), false);
});

test("the calendar file is valid", () => {
    const p = plan(3, 9);
    p.items = buildItems(p, today, info).map((item, i) => (i === 0 ? { ...item, done: true } : item));
    const ics = toIcs(p, { today, courseName: "Stat, 230; ünïcode درس ".repeat(4), label: i => `Learn, ${i.chapters[0]}`, time: "18:30", now: new Date("2026-12-23T10:00:00Z") });
    const lines = ics.split("\r\n");
    assert.ok(lines.every(l => new TextEncoder().encode(l).length <= 75));
    assert.ok(!/[^\r]\n/.test(ics));
    const flat = ics.replace(/\r\n /g, "");
    assert.equal(flat.match(/BEGIN:VEVENT/g).length, flat.match(/END:VEVENT/g).length);
    assert.equal(flat.match(/BEGIN:VEVENT/g).length, new Set(p.items.filter(i => !i.done).map(i => i.day)).size + 1);
    assert.match(flat, /DTSTART:\d{8}T183000\r\n/);
    assert.match(flat, /DTSTART;VALUE=DATE:20270101\r\nDTEND;VALUE=DATE:20270102/);
    assert.match(flat, /Stat\\, 230\\;/);
    assert.equal(new Set(flat.match(/UID:.*/g)).size, flat.match(/UID:.*/g).length);
});

test("days in the student's own zone", () => {
    assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

test("practice is counted once, kept while offline, and bad batches are dropped", async () => {
    const store = new Map();
    const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    const sent = [];
    let mode = "offline";
    const make = () => createActivity({ storage, storageKey: "a", today: () => today, send: async b => { if (mode === "offline") throw new Error("net"); if (mode === "bad") throw Object.assign(new Error(), { status: 400 }); sent.push(structuredClone(b)); return {}; } });
    let a = make();
    a.add(3, [{ key: "k", correct: true, level: "easy" }]);
    a.add(4);
    await a.flush();
    assert.equal(a.waiting(), 7);
    mode = "ok";
    a = make(); // the page was opened again
    a.add(2);
    await a.flush();
    await new Promise(r => setTimeout(r));
    await a.flush();
    assert.equal(sent.reduce((s, b) => s + b.count, 0), 9);
    assert.equal(new Set(sent.map(b => b.id)).size, sent.length);
    assert.equal(a.waiting(), 0);
    mode = "bad";
    a.add(6);
    await a.flush();
    assert.equal(a.waiting(), 0);
});
