// Private usage statistics for the admin page.
//
// One small item per day per course (plus one "__site__" item per day) is kept
// in the feedback table:
//   id: "__stats__#2026-12-17#Stat 230", type: "stats"
//   users:   string set of hashed student ids (never the raw id or email)
//   opens:   times the course was opened
//   answers: questions answered
//   ch:<chapterId>: times that chapter was opened
// The site item also counts visits and guest loads.
const { createHash } = require("node:crypto");
const { UpdateCommand, ScanCommand } = require("@aws-sdk/lib-dynamodb");

const STATS_PREFIX = "__stats__#";
const SITE_KEY = "__site__";
const TIME_ZONE = "Asia/Beirut";
const EVENTS = new Set(["visit", "course", "chapter", "answers"]);
const MAX_DAYS = 120;

function dayKey(date = new Date()) {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

function hashUser(sub) {
    return createHash("sha256").update(`coursemastery:${sub}`).digest("hex").slice(0, 16);
}

function validateActivity(body) {
    if (!body || typeof body !== "object") return "Invalid activity";
    if (!EVENTS.has(body.event)) return "Unknown activity event";
    if (body.event !== "visit") {
        if (typeof body.courseId !== "string" || !body.courseId.trim() || body.courseId.length > 200) return "Invalid courseId";
    }
    if (body.event === "chapter") {
        if (typeof body.chapterId !== "string" || !body.chapterId.trim() || body.chapterId.length > 200) return "Invalid chapterId";
    }
    if (body.event === "answers") {
        if (!Number.isInteger(body.count) || body.count < 1 || body.count > 500) return "Invalid answer count";
    }
    return null;
}

async function recordActivity(db, table, sub, body, now = new Date()) {
    const day = dayKey(now);
    const userHash = hashUser(sub);
    const updates = [];

    // Every event marks the student as active on the site today.
    const siteAdd = ["#users :u"];
    if (body.event === "visit") siteAdd.push("visits :one");
    updates.push({
        TableName: table,
        Key: { id: `${STATS_PREFIX}${day}#${SITE_KEY}` },
        UpdateExpression: `SET #type = :t, #day = :d, courseId = :site ADD ${siteAdd.join(", ")}`,
        ExpressionAttributeNames: { "#type": "type", "#day": "day", "#users": "users" },
        ExpressionAttributeValues: {
            ":t": "stats", ":d": day, ":site": SITE_KEY, ":u": new Set([userHash]),
            ...(body.event === "visit" ? { ":one": 1 } : {})
        }
    });

    if (body.event !== "visit") {
        const courseId = body.courseId.trim();
        const names = { "#type": "type", "#day": "day", "#users": "users" };
        const values = { ":t": "stats", ":d": day, ":c": courseId, ":u": new Set([userHash]) };
        const add = ["#users :u"];
        if (body.event === "course") {
            add.push("opens :n");
            values[":n"] = 1;
        } else if (body.event === "chapter") {
            names["#ch"] = `ch:${body.chapterId.trim()}`;
            add.push("#ch :n");
            values[":n"] = 1;
        } else if (body.event === "answers") {
            add.push("answers :n");
            values[":n"] = body.count;
        }
        updates.push({
            TableName: table,
            Key: { id: `${STATS_PREFIX}${day}#${courseId}` },
            UpdateExpression: `SET #type = :t, #day = :d, courseId = :c ADD ${add.join(", ")}`,
            ExpressionAttributeNames: names,
            ExpressionAttributeValues: values
        });
    }

    await Promise.all(updates.map((u) => db.send(new UpdateCommand(u))));
}

async function recordGuestLoad(db, table, now = new Date()) {
    const day = dayKey(now);
    await db.send(new UpdateCommand({
        TableName: table,
        Key: { id: `${STATS_PREFIX}${day}#${SITE_KEY}` },
        UpdateExpression: "SET #type = :t, #day = :d, courseId = :site ADD guestLoads :one",
        ExpressionAttributeNames: { "#type": "type", "#day": "day" },
        ExpressionAttributeValues: { ":t": "stats", ":d": day, ":site": SITE_KEY, ":one": 1 }
    }));
}

async function loadStatItems(db, table, days) {
    const since = dayKey(new Date(Date.now() - (days - 1) * 86_400_000));
    const items = [];
    let ExclusiveStartKey;
    do {
        const page = await db.send(new ScanCommand({
            TableName: table,
            FilterExpression: "begins_with(id, :p) AND #day >= :since",
            ExpressionAttributeNames: { "#day": "day" },
            ExpressionAttributeValues: { ":p": STATS_PREFIX, ":since": since },
            ExclusiveStartKey
        }));
        items.push(...(page.Items || []));
        ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
}

function usersOf(item) {
    const u = item?.users;
    if (!u) return [];
    if (u instanceof Set) return [...u];
    if (Array.isArray(u)) return u;
    if (Array.isArray(u.values)) return u.values;
    return [];
}

// Turns raw day items into totals for the admin page. Student hashes are only
// counted here; they never leave the backend.
function summarizeStats(items, days, today = dayKey()) {
    const dayList = [];
    for (let i = days - 1; i >= 0; i--) {
        const d = new Date(`${today}T12:00:00Z`);
        d.setUTCDate(d.getUTCDate() - i);
        dayList.push(d.toISOString().slice(0, 10));
    }
    const inLast = (day, n) => dayList.slice(-n).includes(day);

    const daily = Object.fromEntries(dayList.map((d) => [d, { day: d, students: 0, visits: 0, guestLoads: 0, answers: 0 }]));
    const siteUsers = { 1: new Set(), 7: new Set(), [days]: new Set() };
    const courses = {};

    for (const item of items) {
        const day = item.day;
        if (!daily[day]) continue;
        const users = usersOf(item);
        if (item.courseId === SITE_KEY) {
            daily[day].students = users.length;
            daily[day].visits = Number(item.visits || 0);
            daily[day].guestLoads = Number(item.guestLoads || 0);
            for (const n of [1, 7, days]) if (inLast(day, n)) users.forEach((u) => siteUsers[n].add(u));
            continue;
        }
        const c = courses[item.courseId] ||= { courseId: item.courseId, users7: new Set(), usersAll: new Set(), opens: 0, answers: 0, chapters: {} };
        users.forEach((u) => c.usersAll.add(u));
        if (inLast(day, 7)) users.forEach((u) => c.users7.add(u));
        c.opens += Number(item.opens || 0);
        c.answers += Number(item.answers || 0);
        daily[day].answers += Number(item.answers || 0);
        for (const [key, value] of Object.entries(item)) {
            if (key.startsWith("ch:")) {
                const chapterId = key.slice(3);
                c.chapters[chapterId] = (c.chapters[chapterId] || 0) + Number(value || 0);
            }
        }
    }

    return {
        days,
        today,
        students: { today: siteUsers[1].size, last7: siteUsers[7].size, [`last${days}`]: siteUsers[days].size, period: siteUsers[days].size },
        daily: Object.values(daily),
        courses: Object.values(courses).map((c) => ({
            courseId: c.courseId,
            students7: c.users7.size,
            students: c.usersAll.size,
            opens: c.opens,
            answers: c.answers,
            chapters: Object.entries(c.chapters)
                .map(([chapterId, opens]) => ({ chapterId, opens }))
                .sort((a, b) => b.opens - a.opens)
        })).sort((a, b) => b.students - a.students || b.answers - a.answers)
    };
}

module.exports = {
    STATS_PREFIX, SITE_KEY, MAX_DAYS,
    dayKey, hashUser, validateActivity, recordActivity, recordGuestLoad, loadStatItems, summarizeStats
};
