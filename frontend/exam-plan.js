// Turns an exam date and a list of chapters into a day-by-day plan, and a plan
// into a file any calendar app can open. Days are "2026-12-23" texts in the
// student's own time zone. A plan item is { day, type, chapters, done }:
//   learn  = lesson and first questions    review = cards and mistakes, 3 days later
//   exam   = a timed exam                  mixed  = everything, shuffled, near the end
const DAY_MS = 86_400_000;
const REVIEW_AFTER = 3;
export const MAX_ITEMS = 300;

export function localDay(date = new Date()) {
    const two = n => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}
const utc = day => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day, n) => new Date(utc(day) + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from, to) => Math.round((utc(to) - utc(from)) / DAY_MS);
export const weekday = day => new Date(utc(day)).getUTCDay(); // 0 = Sunday
export const isOff = (plan, day) => (plan.off || []).includes(weekday(day)) || (plan.offDates || []).includes(day);

// Days left for studying: from today up to the day before the exam.
export function studyDays(plan, from) {
    const days = [];
    for (let day = from; day < plan.date; day = addDays(day, 1)) if (!isOff(plan, day)) days.push(day);
    return days;
}

// info(chapterId) -> { questions, state, exam }: size, mastery, timed exam or not.
// `known` maps chapters already learned to the day it was; they only come back
// in the reviews.
export function buildItems(plan, today, info, known = new Map()) {
    let days = studyDays(plan, today);
    if (!days.length) days = [today];
    const exams = plan.chapters.filter(id => info(id).exam);
    const topics = plan.chapters.filter(id => !info(id).exam);
    const fresh = topics.filter(id => !known.has(id));

    // The last fifth of the time is for exams and mixed practice.
    let last = days.length < 2 ? 0 : days.length < 4 ? 1 : Math.min(7, Math.max(Math.round(days.length / 5), Math.min(exams.length + 1, Math.floor(days.length / 3))));
    if (!fresh.length) last = Math.max(last, Math.min(days.length, exams.length + 1, 7));
    const early = days.slice(0, days.length - last);
    const late = days.slice(days.length - last);
    const items = [];

    // New chapters in order, bigger ones get more room, mastered ones less.
    const learnDays = early.length ? early : days;
    const weight = id => (1 + Math.min(2, (info(id).questions || 0) / 60)) * (info(id).state === "mastered" ? 0.4 : 1);
    const total = fresh.reduce((sum, id) => sum + weight(id), 0);
    const review = new Map();
    let before = 0;
    for (const id of fresh) {
        const start = Math.floor(before / total * learnDays.length + 1e-9);
        before += weight(id);
        const end = Math.max(start + 1, Math.floor(before / total * learnDays.length + 1e-9));
        const mine = learnDays.slice(start, Math.min(end, start + 2));
        for (const day of mine) items.push({ day, type: "learn", chapters: [id] });
        const back = early.find(day => daysBetween(mine.at(-1), day) >= REVIEW_AFTER);
        if (back) review.set(back, [...(review.get(back) || []), id]);
    }
    // Learned earlier: one review spread over the days before the end.
    const old = topics.filter(id => known.has(id));
    old.forEach((id, i) => {
        const ready = early.filter(d => daysBetween(known.get(id), d) >= REVIEW_AFTER);
        if (!ready.length) return;
        const day = ready[Math.floor(i / old.length * ready.length)];
        review.set(day, [...(review.get(day) || []), id]);
    });
    for (const [day, chapters] of review) items.push({ day, type: "review", chapters });

    // Timed exams as late as possible, but the very last day stays light.
    if (late.length) {
        const examDays = late.length > 1 ? late.slice(0, -1).slice(-exams.length || late.length) : late;
        exams.forEach((id, i) => items.push({ day: examDays[Math.min(examDays.length - 1, i)], type: "exam", chapters: [id] }));
        const free = late.filter(day => !items.some(item => item.type === "exam" && item.day === day));
        const mixed = free.length ? free : [late.at(-1)];
        if (topics.length) {
            mixed.forEach((day, i) => {
                const part = i === mixed.length - 1 ? topics
                    : topics.filter((_, k) => Math.floor(k / topics.length * (mixed.length - 1)) === i);
                items.push({ day, type: "mixed", chapters: part.length ? part : topics });
            });
        }
    }
    return sortItems(items).slice(0, MAX_ITEMS);
}

const ORDER = { learn: 0, review: 1, exam: 2, mixed: 3 };
export const sortItems = items => items.slice().sort((a, b) => a.day.localeCompare(b.day) || ORDER[a.type] - ORDER[b.type]);

export const missed = (plan, today) => plan.items.filter(item => !item.done && item.day < today);

// Plans the rest again from today. What is done stays done.
export function respread(plan, today, info) {
    const inPlan = new Set(plan.chapters);
    const done = plan.items.filter(item => item.done && item.chapters.some(id => inPlan.has(id)));
    const open = new Set(plan.items.filter(item => item.type === "learn" && !item.done).flatMap(item => item.chapters));
    const known = new Map(done.filter(item => item.type === "learn" && !open.has(item.chapters[0])).map(item => [item.chapters[0], item.day]));
    // Something done today already: the rest starts tomorrow.
    const tomorrow = addDays(today, 1);
    const from = done.some(item => item.day === today) && studyDays(plan, tomorrow).length ? tomorrow : today;
    const examsDone = new Set(done.filter(item => item.type === "exam").flatMap(item => item.chapters));
    const rest = buildItems({ ...plan, chapters: plan.chapters.filter(id => !examsDone.has(id)) }, from, info, known);
    return sortItems([...done, ...rest]).slice(-MAX_ITEMS);
}

// Makes a day free (or not). Its open tasks go to the next study day.
export function toggleDayOff(plan, day) {
    if (isOff(plan, day)) {
        // A weekly day off can't be opened for one date only, so its tasks can
        // still be put there by hand.
        return { ...plan, offDates: (plan.offDates || []).filter(d => d !== day) };
    }
    const next = { ...plan, offDates: [...(plan.offDates || []), day] };
    const target = studyDays(next, addDays(day, 1))[0] || studyDays(next, addDays(day, -7)).filter(d => d < day).at(-1);
    if (!target) return next;
    return { ...next, items: sortItems(plan.items.map(item => (item.day === day && !item.done ? { ...item, day: target } : item))) };
}

// ---- Calendar file (.ics), opened by the phone's own calendar app, which
// then does the reminding.
const icsText = value => String(value).replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");
function fold(line) {
    const encoder = new TextEncoder();
    const out = [];
    let part = "";
    let size = 0;
    for (const ch of line) {
        const n = encoder.encode(ch).length;
        if (size + n > 74) { out.push(part); part = " "; size = 1; }
        part += ch;
        size += n;
    }
    out.push(part);
    return out.join("\r\n");
}

// label(item) -> text of one task. time is "18:00".
export function toIcs(plan, { label, courseName, time = "18:00", url = "", today = localDay(), now = new Date() }) {
    const compact = day => day.replaceAll("-", "");
    const stamp = now.toISOString().replace(/[-:]|\.\d+/g, "");
    const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//CourseMastery//Exam plan//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH"];
    const event = (uid, rows) => lines.push("BEGIN:VEVENT", `UID:${uid}@coursemastery`, `DTSTAMP:${stamp}`, `SEQUENCE:${Math.floor(now.getTime() / 60_000) % 1_000_000_000}`, ...rows, ...(url ? [`URL:${url}`] : []), "END:VEVENT");
    const byDay = new Map();
    for (const item of plan.items) if (!item.done && item.day >= today) byDay.set(item.day, [...(byDay.get(item.day) || []), label(item)]);
    for (const [day, tasks] of [...byDay].sort()) {
        event(`${plan.id}-${day}`, [
            `DTSTART:${compact(day)}T${time.replace(":", "")}00`,
            "DURATION:PT1H",
            `SUMMARY:${icsText(`Study ${courseName}: ${tasks.length === 1 ? tasks[0] : `${tasks.length} things`}`)}`,
            `DESCRIPTION:${icsText(tasks.map(t => `- ${t}`).join("\n"))}`,
            "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(`Time to study ${courseName}`)}`, "TRIGGER:PT0M", "END:VALARM"
        ]);
    }
    event(`${plan.id}-exam`, [
        `DTSTART;VALUE=DATE:${compact(plan.date)}`,
        `DTEND;VALUE=DATE:${compact(addDays(plan.date, 1))}`,
        `SUMMARY:${icsText(`${plan.name}: ${courseName}`)}`,
        "TRANSP:TRANSPARENT",
        "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(`${plan.name} is tomorrow`)}`, "TRIGGER:-PT6H", "END:VALARM"
    ]);
    lines.push("END:VCALENDAR");
    return `${lines.map(fold).join("\r\n")}\r\n`;
}
