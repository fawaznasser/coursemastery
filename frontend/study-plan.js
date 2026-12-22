// "Recommended first", what a chapter builds on, and the "polish this first"
// message. Works from the course's study plan (set in the admin page) and the
// student's latest answers per chapter ("1101...", newest last).
const WINDOW = 20;          // latest answers looked at for mastery
const MASTERED_AFTER = 10;  // answers needed before a chapter can be mastered
const MASTERED_PCT = 80;
const WEAK_PCT = 70;
const JUDGE_AFTER = 5;      // fewer answers than this say nothing yet
const STRUGGLE_WINDOW = 10;
const STRUGGLE_AFTER = 8;
const STRUGGLE_PCT = 60;

const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const share = line => Math.round((line.split("1").length - 1) / line.length * 100);

// { answered, pct, state }: new, started, weak, ok or mastered.
export function mastery(recent, questionCount = Infinity) {
    const line = String(recent || "").slice(-WINDOW);
    if (!line) return { answered: 0, pct: 0, state: "new" };
    const pct = share(line);
    const enough = line.length >= Math.min(MASTERED_AFTER, Math.max(1, questionCount));
    const state = enough && pct >= MASTERED_PCT ? "mastered"
        : line.length < JUDGE_AFTER ? "started"
            : pct < WEAK_PCT ? "weak" : "ok";
    return { answered: line.length, pct, state };
}

export function isStruggling(recent) {
    const line = String(recent || "").slice(-STRUGGLE_WINDOW);
    return line.length >= STRUGGLE_AFTER && share(line) < STRUGGLE_PCT;
}

const shortName = name => String(name || "").replace(/^Chapter\s+\d+\s*[:.—-]\s*/i, "") || String(name || "");
const questionCount = ch => (ch.mcqs?.length ?? ch.mcqCount ?? 0) + (ch.written?.length ?? ch.writtenCount ?? 0);

// ctx: { course, courses, progressOf(courseId) } ; progressOf gives the saved
// progress, or undefined while it is still loading.
export function linkedChapters(ctx, chapterId) {
    return (ctx.course.plan?.chapters?.[chapterId] || []).map(link => {
        const course = ctx.courses.find(c => c.id === link.courseId);
        const chapter = course?.chapters?.find(ch => String(ch.id) === link.chapterId);
        if (!chapter) return null;
        const progress = ctx.progressOf(link.courseId);
        return { ...link, courseName: course.name, name: shortName(chapter.name), loading: progress === undefined, ...mastery(progress?.recentAnswers?.[link.chapterId], questionCount(chapter)) };
    }).filter(Boolean);
}

export function planCourseIds(course) {
    const linked = Object.values(course?.plan?.chapters || {}).flat().map(link => link.courseId);
    return [...new Set([...(course?.plan?.courses || []), ...linked])].filter(id => id !== course.id);
}

export function chapterMastery(course, progress) {
    const mocks = course.plan?.mocks || {};
    return (course.chapters || [])
        .filter(ch => questionCount(ch) > 0 && !mocks[ch.id] && !/mock/i.test(ch.name || ""))
        .map(ch => ({ id: String(ch.id), name: shortName(ch.name), ...mastery(progress?.recentAnswers?.[ch.id], questionCount(ch)) }));
}

export function studyLink(courseId, chapterId, from) {
    const params = new URLSearchParams({ course: courseId });
    if (chapterId) params.set("chapter", chapterId);
    if (from?.courseId) {
        params.set("from", from.courseId);
        if (from.chapterId) params.set("fromChapter", from.chapterId);
    }
    return `/index.html?${params}`;
}

const TONES = {
    new: ["not started", "border-slate-300 bg-white text-slate-700"],
    started: ["started", "border-slate-300 bg-white text-slate-700"],
    weak: ["needs polish", "border-rose-300 bg-rose-50 text-rose-900"],
    ok: ["getting there", "border-amber-300 bg-amber-50 text-amber-950"],
    mastered: ["mastered", "border-emerald-300 bg-emerald-50 text-emerald-950"]
};

function chip(item, href) {
    const [word, tone] = TONES[item.state];
    const detail = item.loading ? "" : item.state === "new" || item.state === "started" ? word : `${item.pct}%, ${word}`;
    return `<a href="${esc(href)}" class="inline-block rounded-lg border px-2.5 py-1 text-xs font-bold hover:underline ${tone}">${esc(item.name)}${detail ? ` <span class="font-medium">(${detail})</span>` : ""}</a>`;
}

export function planBoxHtml(ctx, chapterId) {
    const { course } = ctx;
    const from = { courseId: course.id, chapterId };
    const parts = [];

    if (ctx.returnTo) {
        parts.push(`<a href="${esc(ctx.returnTo.href)}" class="mb-3 inline-flex items-center rounded-lg border border-blue-700 bg-blue-600 px-3 py-2 text-xs font-bold text-white hover:bg-blue-700">← Back to ${esc(ctx.returnTo.label)}</a>`);
    }

    const links = chapterId ? linkedChapters(ctx, chapterId) : [];
    if (links.length) {
        parts.push(`
            <section class="mb-4 rounded-xl border border-sky-200 bg-sky-50 p-4">
                <h3 class="text-sm font-extrabold text-sky-950">This chapter builds on</h3>
                <div class="mt-2 flex flex-wrap gap-2">${links.map(l => chip(l, studyLink(l.courseId, l.chapterId, from))).join("")}</div>
            </section>`);
    }

    const first = chapterId ? [] : (course.plan?.courses || []).map(id => ctx.courses.find(c => c.id === id)).filter(Boolean);
    if (first.length) {
        const rows = first.map(base => {
            const progress = ctx.progressOf(base.id);
            const list = chapterMastery(base, progress);
            const done = list.filter(ch => ch.state === "mastered").length;
            const weak = list.filter(ch => ch.state === "weak" || ch.state === "ok").sort((a, b) => a.pct - b.pct).slice(0, 4);
            const all = list.length > 0 && done === list.length;
            return `
                <li class="rounded-lg border ${all ? "border-emerald-300 bg-emerald-50" : "border-sky-200 bg-white"} px-3 py-2">
                    <div class="flex flex-wrap items-center justify-between gap-2">
                        <a href="${esc(studyLink(base.id, null, from))}" class="text-sm font-extrabold text-blue-800 hover:underline">${esc(base.name)}</a>
                        <span class="text-xs font-bold text-slate-700">${progress === undefined ? "Loading..." : all ? "✓ All chapters mastered" : list.some(ch => ch.answered) ? `${done} of ${list.length} chapters mastered` : "Not started"}</span>
                    </div>
                    ${weak.length ? `<div class="mt-2 flex flex-wrap items-center gap-2">${weak.map(ch => chip(ch, studyLink(base.id, ch.id, from))).join("")}</div>` : ""}
                </li>`;
        });
        parts.push(`
            <section class="mb-4 rounded-xl border border-sky-200 bg-sky-50 p-4">
                <h3 class="text-sm font-extrabold text-sky-950">Recommended first</h3>
                <p class="mt-1 text-xs font-medium text-slate-700">This course is much easier with a strong base. A chapter counts as mastered at ${MASTERED_PCT}% right over your latest answers (at least ${MASTERED_AFTER}). You can start here anyway.</p>
                <ul class="mt-2 space-y-2">${rows.join("")}</ul>
            </section>`);
    }

    const own = chapterId ? [] : chapterMastery(course, ctx.progressOf(course.id));
    if (own.some(ch => ch.answered)) {
        parts.push(`
            <details class="mb-4 rounded-xl border border-slate-200 bg-white p-3">
                <summary class="cursor-pointer text-sm font-extrabold text-slate-900">Your chapters: ${own.filter(ch => ch.state === "mastered").length} of ${own.length} mastered</summary>
                <div class="mt-2 flex flex-wrap gap-2">${own.map(ch => chip(ch, studyLink(course.id, ch.id))).join("")}</div>
            </details>`);
    }
    return parts.join("");
}

// What to say to a student who is struggling in a chapter, or null.
export function polishAdvice(ctx, chapterId, recent) {
    if (!isStruggling(recent)) return null;
    const links = linkedChapters(ctx, chapterId).filter(l => !l.loading);
    if (!links.length) return null;
    const weak = links.filter(l => l.state === "weak").sort((a, b) => a.pct - b.pct);
    if (weak.length) return { kind: "polish", links: weak.slice(0, 3) };
    const untried = links.filter(l => l.state === "new" || l.state === "started");
    if (untried.length) return { kind: "check", links: untried.slice(0, 3) };
    return { kind: "lesson", links: [] };
}

export function polishHtml(advice, courseId, chapterId, chapterName) {
    const names = advice.links.map(l => `<strong>${esc(l.name)}</strong>${advice.kind === "polish" ? ` (${l.pct}%)` : ""}`);
    const list = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
    const text = {
        polish: `This chapter uses ${list}, where you still make mistakes. Polishing ${advice.links.length > 1 ? "them" : "it"} first should make these questions easier.`,
        check: `This chapter builds on ${list}, which you haven't practised here yet. Try a few questions there to see if that is what's slowing you down.`,
        lesson: `Your base for this chapter looks solid, so the new material is what needs work. Go through the lesson again, then come back to the questions.`
    }[advice.kind];
    const button = "inline-block rounded-lg border border-violet-700 bg-violet-600 px-3 py-2 text-xs font-bold text-white hover:bg-violet-700";
    return `
        <section class="mb-4 rounded-xl border border-violet-300 bg-violet-50 p-4" role="status">
            <h3 class="text-sm font-extrabold text-violet-950">${esc(shortName(chapterName))} is giving you trouble</h3>
            <p class="mt-1 text-sm font-medium leading-relaxed text-slate-800">${text}</p>
            <div class="mt-3 flex flex-wrap gap-2">
                ${advice.kind === "lesson"
                    ? `<button type="button" data-polish-lesson="${esc(chapterId)}" class="${button}">Open the lesson</button>`
                    : advice.links.map(l => `<a href="${esc(studyLink(l.courseId, l.chapterId, { courseId, chapterId }))}" class="${button}">Practise ${esc(l.name)}</a>`).join("")}
                <button type="button" data-polish-close class="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50">Keep going</button>
            </div>
        </section>`;
}
