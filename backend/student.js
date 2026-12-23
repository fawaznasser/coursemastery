// What belongs to the student rather than to one course: study days (streak),
// the weekly leaderboard and exam plans. Kept in the progress table:
//   userId = the student, courseId = "__profile__": study days, this week's
//     answers and the leaderboard name
//   userId = the student, courseId = "__plans__": exam plans
//   userId = "__board__#2026-12-21" (the Monday), courseId = the student: one
//     leaderboard row, only for students who chose to appear
const { createHash } = require("node:crypto");
const { GetCommand, PutCommand, DeleteCommand, QueryCommand } = require("@aws-sdk/lib-dynamodb");

const PROFILE = "__profile__";
const PLANS = "__plans__";
const BOARD_PREFIX = "__board__#";

const STREAK_GOAL = 10;        // answers and cards that make a study day
const KEEP_DAYS = 400;
const POINTS = { easy: 1, medium: 2, hard: 3 };
const MIN_RANKED = 20;         // answers needed before a student is ranked
const DAY_CAP = 250;           // answers a day that can count for the board
const BOARD_ROWS = 50;
const MAX_PLANS = 6;
const MAX_PLAN_ITEMS = 300;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

class BadRequest extends Error {}

const isDay = value => typeof value === "string" && DAY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const mondayOf = day => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

// The student's own calendar day. No time zone is more than a day from UTC.
function studentDay(day, now = new Date()) {
    const utc = now.toISOString().slice(0, 10);
    if (day === undefined || day === null || day === "") return utc;
    if (!isDay(day) || day < addDays(utc, -1) || day > addDays(utc, 1)) throw new BadRequest("Invalid day");
    return day;
}

// A streak still stands while today is not finished yet.
function streakOf(days, today) {
    const done = day => (days?.[day] || 0) >= STREAK_GOAL;
    let day = done(today) ? today : addDays(today, -1);
    let current = 0;
    while (done(day)) { current += 1; day = addDays(day, -1); }
    return { current, today: days?.[today] || 0, goal: STREAK_GOAL };
}

const publicId = sub => createHash("sha256").update(`coursemastery-board:${sub}`).digest("hex").slice(0, 16);
const accuracy = week => (week?.answered ? week.right / week.answered : 0);
const scoreOf = week => Math.round((week?.points || 0) * accuracy(week));

function cleanName(raw) {
    const name = String(raw ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
    if (name.length < 2 || name.length > 20) throw new BadRequest("A name needs 2 to 20 characters.");
    if (!/^[\p{L}\p{M}\p{N} ._-]+$/u.test(name) || !/[\p{L}\p{N}]/u.test(name)) throw new BadRequest("Use letters, numbers, spaces, dots or dashes only.");
    if (/^admin|^moderator|coursemastery/i.test(name.replace(/[ ._-]/g, ""))) throw new BadRequest("That name is reserved. Pick another one.");
    return name;
}
const sameName = name => name.toLowerCase().replace(/[ ._-]/g, "");

// { id, day, count, answers: [{ key, correct, level }] }. `count` is everything
// that was practised, `answers` only what can count for the leaderboard.
function applyActivity(profile, activity, now = new Date()) {
    if (!activity || typeof activity !== "object") throw new BadRequest("Invalid activity");
    if (typeof activity.id !== "string" || !/^[\w-]{6,40}$/.test(activity.id)) throw new BadRequest("Invalid activity id");
    const list = activity.answers ?? [];
    if (!Number.isInteger(activity.count) || activity.count < 1 || activity.count > 500) throw new BadRequest("Invalid activity count");
    if (!Array.isArray(list) || list.length > activity.count) throw new BadRequest("Invalid activity answers");
    for (const a of list) {
        if (!a || typeof a.key !== "string" || !/^[\w-]{1,40}$/.test(a.key) || typeof a.correct !== "boolean" || !Object.hasOwn(POINTS, a.level)) {
            throw new BadRequest("Invalid activity answer");
        }
    }
    // Sent while offline or on a closing page, a batch can arrive twice.
    if ((profile.batches || []).includes(activity.id)) return profile;
    // An old batch (a laptop closed for days) still counts, on its own day.
    const utc = now.toISOString().slice(0, 10);
    if (!isDay(activity.day) || activity.day > addDays(utc, 1) || activity.day < addDays(utc, -14)) throw new BadRequest("Invalid day");
    const day = activity.day;

    const days = { ...(profile.days || {}), [day]: Math.min(9999, (profile.days?.[day] || 0) + activity.count) };
    for (const old of Object.keys(days).sort().slice(0, -KEEP_DAYS)) delete days[old];

    const id = mondayOf(day);
    let week = profile.week;
    if (!week || id > week.id) week = { id, points: 0, right: 0, answered: 0, seen: [], daily: {} };
    if (id === week.id) {
        // Each question counts once a week, the first time it is answered.
        const seen = new Set(week.seen);
        week = { ...week, daily: { ...week.daily } };
        for (const a of list) {
            if (seen.has(a.key) || (week.daily[day] || 0) >= DAY_CAP) continue;
            seen.add(a.key);
            week.daily[day] = (week.daily[day] || 0) + 1;
            week.answered += 1;
            if (a.correct) { week.right += 1; week.points += POINTS[a.level]; }
        }
        week.seen = [...seen];
    }

    // The run of days that contains this one, which may not end today.
    let run = 0;
    for (let d = day; (days[d] || 0) >= STREAK_GOAL; d = addDays(d, -1)) run += 1;
    if (run) for (let d = addDays(day, 1); (days[d] || 0) >= STREAK_GOAL; d = addDays(d, 1)) run += 1;
    return { ...profile, days, week, best: Math.max(profile.best || 0, run), batches: [...(profile.batches || []), activity.id].slice(-40) };
}

const text = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max;

function cleanPlan(plan) {
    if (!plan || typeof plan !== "object") throw new BadRequest("Invalid plan");
    if (typeof plan.id !== "string" || !/^[\w-]{4,40}$/.test(plan.id)) throw new BadRequest("Invalid plan id");
    if (!text(plan.courseId, 200)) throw new BadRequest("Choose a course");
    if (!text(plan.name, 80)) throw new BadRequest("Give the exam a name");
    if (!isDay(plan.date)) throw new BadRequest("Choose the exam date");
    const strings = (list, max, len, what) => {
        if (!Array.isArray(list) || list.length > max || list.some(x => !text(x, len))) throw new BadRequest(`Invalid ${what}`);
        return [...new Set(list)];
    };
    const chapters = strings(plan.chapters, 120, 200, "chapters");
    if (!chapters.length) throw new BadRequest("Choose at least one chapter");
    const off = Array.isArray(plan.off) ? [...new Set(plan.off)] : [];
    if (off.length > 6 || off.some(d => !Number.isInteger(d) || d < 0 || d > 6)) throw new BadRequest("Invalid days off");
    const offDates = Array.isArray(plan.offDates) ? [...new Set(plan.offDates)] : [];
    if (offDates.length > 200 || offDates.some(d => !isDay(d))) throw new BadRequest("Invalid days off");
    if (!Array.isArray(plan.items) || plan.items.length > MAX_PLAN_ITEMS) throw new BadRequest("Too many things in this plan");
    const items = plan.items.map(item => {
        if (!item || !isDay(item.day) || !["learn", "review", "mixed", "exam"].includes(item.type)) throw new BadRequest("Invalid plan item");
        return { day: item.day, type: item.type, chapters: strings(item.chapters, 120, 200, "plan item"), ...(item.done === true ? { done: true } : {}) };
    });
    return { id: plan.id, courseId: plan.courseId.trim(), name: plan.name.trim(), date: plan.date, chapters, off, offDates, items };
}

// Everything the Today page needs, without the parts it doesn't use.
function summarizeRecords(records, today) {
    const courses = {};
    let profile = {};
    let plans = [];
    for (const item of records) {
        if (item.courseId === PROFILE) { profile = item; continue; }
        if (item.courseId === PLANS) { plans = item.plans || []; continue; }
        const cards = {};
        for (const [key, list] of Object.entries(item.lessonChecks || {})) if (key.startsWith("cards:")) cards[key.slice(6)] = list;
        const mistakes = {};
        for (const [key, list] of Object.entries(item.mistakes || {})) if (list?.length) mistakes[key] = list.length;
        courses[item.courseId] = {
            updatedAt: item.updatedAt,
            activeChapterId: item.activeChapterId || null,
            recentAnswers: item.recentAnswers || {},
            writtenScores: item.writtenScores || {},
            mistakes,
            cards
        };
    }
    return { courses, plans, ...publicProfile(profile, today) };
}

function publicProfile(profile, today) {
    const recent = {};
    for (let i = 0; i < 28; i += 1) { const d = addDays(today, -i); if (profile.days?.[d]) recent[d] = profile.days[d]; }
    const streak = streakOf(profile.days, today);
    const week = profile.week?.id === mondayOf(today) ? profile.week : null;
    return {
        streak: { ...streak, best: Math.max(profile.best || 0, streak.current), days: recent },
        board: { name: profile.board?.name || null, hidden: profile.board?.hidden !== false, removed: profile.board?.removed === true },
        week: { score: scoreOf(week), answered: week?.answered || 0, right: week?.right || 0, needed: Math.max(0, MIN_RANKED - (week?.answered || 0)) }
    };
}

function rankRows(rows, sub, withIds = false) {
    const list = rows.filter(r => r.answered >= MIN_RANKED && r.name)
        .sort((a, b) => b.score - a.score || b.right / b.answered - a.right / a.answered || a.answered - b.answered || String(a.name).localeCompare(String(b.name)));
    let rank = 0;
    const ranked = list.map((r, i) => {
        if (i === 0 || r.score !== list[i - 1].score) rank = i + 1;
        return {
            rank, name: r.name, score: r.score, answered: r.answered, accuracy: Math.round(r.right / r.answered * 100),
            ...(r.courseId === sub ? { me: true } : {}),
            ...(withIds ? { id: publicId(r.courseId) } : {})
        };
    });
    return { total: ranked.length, rows: ranked.filter((r, i) => i < BOARD_ROWS || r.me) };
}

// ---- Storage

async function readItem(db, table, userId, courseId) {
    return (await db.send(new GetCommand({ TableName: table, Key: { userId, courseId }, ConsistentRead: true }))).Item;
}

async function queryAll(db, table, userId) {
    const items = [];
    let ExclusiveStartKey;
    do {
        const page = await db.send(new QueryCommand({
            TableName: table,
            KeyConditionExpression: "userId = :u",
            ExpressionAttributeValues: { ":u": userId },
            ExclusiveStartKey
        }));
        items.push(...(page.Items || []));
        ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
}

// Read, change and write back; tried again if another tab wrote in between.
async function changeItem(db, table, userId, courseId, change) {
    for (let attempt = 0; ; attempt += 1) {
        const current = await readItem(db, table, userId, courseId);
        const base = current || { userId, courseId };
        const next = change(base);
        if (next === base) return base;
        try {
            await db.send(new PutCommand({
                TableName: table,
                Item: { ...next, rev: (current?.rev || 0) + 1, updatedAt: new Date().toISOString() },
                ...(current
                    ? { ConditionExpression: "rev = :rev", ExpressionAttributeValues: { ":rev": current.rev || 0 } }
                    : { ConditionExpression: "attribute_not_exists(userId)" })
            }));
            return next;
        } catch (err) {
            if (err?.name !== "ConditionalCheckFailedException" || attempt >= 4) throw err;
        }
    }
}

async function writeBoardRow(db, table, sub, profile) {
    if (!profile.week) return;
    const Key = { userId: `${BOARD_PREFIX}${profile.week.id}`, courseId: sub };
    const show = profile.board?.hidden === false && profile.board.name;
    if (!show) { await db.send(new DeleteCommand({ TableName: table, Key })); return; }
    if (!profile.week.answered) return;
    await db.send(new PutCommand({
        TableName: table,
        Item: { ...Key, name: profile.board.name, score: scoreOf(profile.week), right: profile.week.right, answered: profile.week.answered }
    }));
}

async function setBoard(db, table, sub, board, today) {
    if (!board || typeof board !== "object" || typeof board.hidden !== "boolean") throw new BadRequest("Invalid leaderboard choice");
    const thisWeek = mondayOf(today);
    const weeks = [thisWeek, addDays(thisWeek, -7)];
    let name = null;
    if (!board.hidden) {
        name = cleanName(board.name);
        for (const week of weeks) {
            const rows = await queryAll(db, table, `${BOARD_PREFIX}${week}`);
            if (rows.some(r => r.courseId !== sub && sameName(r.name || "") === sameName(name))) throw new BadRequest("Someone is already using that name. Pick another one.");
        }
    }
    const profile = await changeItem(db, table, sub, PROFILE, p => ({ ...p, board: { name: name || p.board?.name || null, hidden: board.hidden } }));
    if (board.hidden) {
        for (const week of new Set([...weeks, profile.week?.id].filter(Boolean))) {
            await db.send(new DeleteCommand({ TableName: table, Key: { userId: `${BOARD_PREFIX}${week}`, courseId: sub } }));
        }
    } else await writeBoardRow(db, table, sub, profile);
    return profile;
}

// Admin: takes a name off the board. The student has to choose another one.
async function removeName(db, table, id, today) {
    const thisWeek = mondayOf(today);
    let found = null;
    for (const week of [thisWeek, addDays(thisWeek, -7)]) {
        for (const row of await queryAll(db, table, `${BOARD_PREFIX}${week}`)) {
            if (publicId(row.courseId) !== id) continue;
            found = row.courseId;
            await db.send(new DeleteCommand({ TableName: table, Key: { userId: row.userId, courseId: row.courseId } }));
        }
    }
    if (!found) throw new BadRequest("That name is not on the board any more.");
    await changeItem(db, table, found, PROFILE, p => ({ ...p, board: { name: null, hidden: true, removed: true } }));
}

async function loadBoard(db, table, sub, today, isAdmin) {
    const week = mondayOf(today);
    const last = addDays(week, -7);
    const [profile, now, before] = await Promise.all([
        readItem(db, table, sub, PROFILE), queryAll(db, table, `${BOARD_PREFIX}${week}`), queryAll(db, table, `${BOARD_PREFIX}${last}`)
    ]);
    const me = publicProfile(profile || {}, today);
    const board = rankRows(now, sub, isAdmin);
    // A hidden student can still see, privately, where they would stand.
    const would = me.board.hidden && !me.week.needed ? 1 + now.filter(r => r.answered >= MIN_RANKED && r.score > me.week.score).length : null;
    return { week, ends: addDays(week, 6), minAnswers: MIN_RANKED, thisWeek: board, lastWeek: { week: last, ...rankRows(before, sub, isAdmin) }, me: { ...me.board, ...me.week, would } };
}

// Handles /progress/__me__ and /progress/__board__. Returns the body to send,
// or null for an id this file doesn't know.
async function handle({ db, table, sub, isAdmin, id, method, query, body }) {
    const today = studentDay(method === "GET" ? query?.day : body?.today);
    if (id === "__board__" && method === "GET") return loadBoard(db, table, sub, today, isAdmin);
    if (id === "__board__" && method === "POST") {
        if (body.remove !== undefined) {
            if (!isAdmin) throw "Forbidden";
            await removeName(db, table, String(body.remove), today);
        } else await setBoard(db, table, sub, body.board, today);
        return loadBoard(db, table, sub, today, isAdmin);
    }
    if (id === "__me__" && method === "GET") return summarizeRecords(await queryAll(db, table, sub), today);
    if (id === "__me__" && method === "POST") {
        if (body.activity !== undefined) {
            const profile = await changeItem(db, table, sub, PROFILE, p => applyActivity(p, body.activity));
            if (profile.board?.hidden === false) await writeBoardRow(db, table, sub, profile);
            return publicProfile(profile, today);
        }
        if (body.plan !== undefined) {
            const plan = cleanPlan(body.plan);
            const saved = await changeItem(db, table, sub, PLANS, p => {
                const plans = (p.plans || []).slice();
                const at = plans.findIndex(x => x.id === plan.id);
                if (at >= 0) plans[at] = plan; else plans.push(plan);
                if (plans.length > MAX_PLANS) throw new BadRequest(`You can plan ${MAX_PLANS} exams at once. Delete an old one first.`);
                return { ...p, plans };
            });
            return { plans: saved.plans };
        }
        if (body.deletePlan !== undefined) {
            const saved = await changeItem(db, table, sub, PLANS, p => ({ ...p, plans: (p.plans || []).filter(x => x.id !== body.deletePlan) }));
            return { plans: saved.plans };
        }
        throw new BadRequest("Nothing to save");
    }
    return null;
}

module.exports = {
    BadRequest, handle,
    _test: { addDays, mondayOf, studentDay, streakOf, cleanName, applyActivity, cleanPlan, rankRows, scoreOf, summarizeRecords, publicProfile, publicId, STREAK_GOAL, DAY_CAP }
};
