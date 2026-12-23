// The page students see before they pick a course: what to do today, the exam
// calendar and the leaderboard.
import { addDays, buildItems, daysBetween, isOff, localDay, missed, respread, sortItems, studyDays, toIcs, toggleDayOff, weekday } from "./exam-plan.js?v=W5";
import { chapterMastery, studyLink } from "./study-plan.js?v=W3";
import { dayOf, readStates } from "./flip-view.js?v=W5";

const PAGES = [["today", "Today"], ["calendar", "Exam calendar"], ["board", "Leaderboard"]];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MAX_PLANS = 6;

const asDate = day => new Date(`${day}T12:00:00Z`);
const format = (day, options) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(asDate(day));
const longDay = day => format(day, { weekday: "long", day: "numeric", month: "long" });
const shortDay = day => format(day, { weekday: "short", day: "numeric", month: "short" });
const shortName = name => String(name || "").replace(/^Chapter\s+(\d+)\s*[:.—-]\s*/i, "$1. ");
const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const ordinal = n => `${n}${n % 100 > 10 && n % 100 < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] || "th"}`;
export const examIn = days => (days < 0 ? "is over" : days === 0 ? "is today" : days === 1 ? "is tomorrow" : `in ${days} days`);
const link = (courseId, chapterId, view) => `${studyLink(courseId, chapterId)}${view ? `&view=${view}` : ""}`;

// What is waiting, over all courses: cards due today, mistakes, weak chapters.
export function waiting(courses, records, todayNumber) {
    const cards = [];
    const mistakes = [];
    const weak = [];
    for (const course of courses) {
        const record = records?.[course.id];
        if (!record) continue;
        const chapters = new Map((course.chapters || []).map(ch => [String(ch.id), ch]));
        for (const [id, list] of Object.entries(record.cards || {})) {
            if (!chapters.has(id)) continue;
            const due = [...readStates(list).values()].filter(s => s.due <= todayNumber).length;
            if (due) cards.push({ course, chapter: chapters.get(id), count: due });
        }
        let count = 0;
        let most = null;
        for (const [id, n] of Object.entries(record.mistakes || {})) {
            if (!chapters.has(id)) continue;
            count += n;
            if (!most || n > most.count) most = { chapter: chapters.get(id), count: n };
        }
        if (count) mistakes.push({ course, count, chapter: most.chapter });
        for (const ch of chapterMastery(course, record)) if (ch.state === "weak") weak.push({ course, chapter: chapters.get(ch.id), pct: ch.pct });
    }
    const most = (a, b) => b.count - a.count;
    return { cards: cards.sort(most), mistakes: mistakes.sort(most), weak: weak.sort((a, b) => a.pct - b.pct) };
}

const card = "rounded-xl border border-slate-200 bg-white p-4 shadow-card md:p-5";
const title = "text-base font-extrabold text-slate-950";
const primary = "rounded-lg border border-blue-700 bg-blue-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60";
const plain = "rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-60";
const field = "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100";
const label = "mb-1 block text-xs font-bold text-slate-700";
const TYPE_TONE = {
    learn: "border-blue-300 bg-blue-50 text-blue-950", review: "border-violet-300 bg-violet-50 text-violet-950",
    exam: "border-rose-300 bg-rose-50 text-rose-950", mixed: "border-amber-300 bg-amber-50 text-amber-950"
};
const TYPE_WORD = { learn: "Learn", review: "Repeat", exam: "Timed exam", mixed: "Mixed practice" };

// ctx: { esc, api, courses(), page, onPage(name), onProfile(profile), flush() }
export function createHomeView(ctx) {
    const { esc, api } = ctx;
    let root = null;
    let page = PAGES.some(([id]) => id === ctx.page) ? ctx.page : "today";
    let me = null;
    let failed = false;
    let board = null;
    let boardWeek = "thisWeek";
    let message = "";
    let editing = null;   // the exam form: a draft plan, or null
    let planId = null;    // the plan shown in the calendar
    let picked = localDay();
    let month = null;
    let moving = null;    // the plan item being moved
    let removing = false;

    const today = () => localDay();
    const course = id => ctx.courses().find(c => c.id === id);
    const chapterOf = (courseId, id) => (course(courseId)?.chapters || []).find(ch => String(ch.id) === id);
    const chapterName = (courseId, id) => shortName(chapterOf(courseId, id)?.name || "A chapter that was removed");
    const plans = () => (me?.plans || []).slice().sort((a, b) => a.date.localeCompare(b.date));
    const coming = () => plans().filter(p => p.date >= today());
    const info = courseId => id => {
        const c = course(courseId);
        const ch = chapterOf(courseId, id);
        const state = c && chapterMastery(c, me?.courses?.[courseId]).find(m => m.id === id)?.state;
        return { questions: ch?.mcqCount ?? ch?.mcqs?.length ?? 0, state, exam: Boolean(c?.plan?.mocks?.[id]?.minutes) };
    };

    // A big chapter gets two days: the lesson first, more questions after.
    const secondDay = (plan, item) => item.type === "learn" && plan.items.find(i => i.type === "learn" && i.chapters[0] === item.chapters[0]) !== item;
    function taskText(plan, item) {
        const names = item.chapters.map(id => chapterName(plan.courseId, id));
        if (secondDay(plan, item)) return `Practise: ${names[0]}`;
        if (item.type === "exam") return `${TYPE_WORD.exam}: ${names[0]}`;
        if (item.type === "mixed" && item.chapters.length > 3) return `${TYPE_WORD.mixed}: ${many(names.length, "chapter")}`;
        return `${TYPE_WORD[item.type]}: ${names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.join(", ")}`;
    }
    const taskHint = { learn: "Read the lesson, then do about 20 questions", review: "Flip cards first, then your mistakes", exam: "Phone away, full time, no notes", mixed: "Questions from all of these, in any order" };
    const taskLink = (plan, item) => (item.type === "mixed" ? `${link(plan.courseId, null, "assessment")}&chapter=all`
        : link(plan.courseId, item.chapters[0], { learn: secondDay(plan, item) ? "" : "lesson", review: "memory", exam: "" }[item.type]));

    // ---- Saving

    async function load() {
        try {
            await ctx.flush?.();
            me = await api.getMe(today());
            me.courses ||= {};
            me.plans ||= [];
            failed = false;
            if (me.streak) ctx.onProfile?.(me);
        } catch (err) {
            console.error("TODAY PAGE LOAD ERROR:", err);
            failed = true;
            me = null;
        }
        render();
    }

    async function savePlan(plan) {
        const before = me.plans;
        me.plans = before.some(p => p.id === plan.id) ? before.map(p => (p.id === plan.id ? plan : p)) : [...before, plan];
        message = "";
        render();
        try {
            me.plans = (await api.saveMe({ plan })).plans;
            return true;
        } catch (err) {
            console.error("PLAN SAVE ERROR:", err);
            me.plans = before;
            message = errorText(err, "The plan could not be saved. Check your connection and try again.");
            render();
            return false;
        }
    }
    const errorText = (err, fallback) => (err?.status === 400 && err.message ? err.message : fallback);

    // ---- Today

    function streakHtml() {
        const s = me.streak || { current: 0, today: 0, goal: 10, best: 0, days: {} };
        const done = s.today >= s.goal;
        const days = Array.from({ length: 14 }, (_, i) => addDays(today(), i - 13));
        return `
            <section class="${card}" aria-label="Your streak">
                <div class="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
                    <div>
                        <div class="text-3xl font-extrabold tracking-tight text-slate-950">${many(s.current, "day")} in a row</div>
                        <p class="mt-1 text-sm font-medium text-slate-700">${done ? `Today counts. ${s.today} answers and cards so far.`
                            : s.current ? `${s.goal - s.today} more ${s.goal - s.today === 1 ? "answer or card" : "answers or cards"} today to keep it going.`
                            : `${s.goal - s.today} more ${s.goal - s.today === 1 ? "answer or card" : "answers or cards"} and today counts.`}${s.best > s.current ? ` Your best is ${s.best}.` : ""}</p>
                    </div>
                    <div class="flex items-end gap-1" role="img" aria-label="Study days in the last two weeks: ${days.filter(d => (s.days?.[d] || 0) >= s.goal).length} of 14">
                        ${days.map(d => {
                            const n = s.days?.[d] || 0;
                            return `<div class="text-center"><div class="h-5 w-4 rounded ${n >= s.goal ? "bg-emerald-600" : n ? "bg-emerald-200" : "bg-slate-200"} ${d === today() ? "ring-2 ring-slate-900 ring-offset-1" : ""}" title="${esc(shortDay(d))}: ${n}"></div><div class="mt-1 text-[10px] font-bold text-slate-600">${WEEKDAYS[weekday(d)][0]}</div></div>`;
                        }).join("")}
                    </div>
                </div>
                ${done ? "" : `<div class="mt-3 h-2 overflow-hidden rounded bg-slate-200"><div class="h-full bg-emerald-600" style="width:${Math.min(100, s.today / s.goal * 100)}%"></div></div>`}
            </section>`;
    }

    function taskHtml(plan, item, extra = "") {
        const index = plan.items.indexOf(item);
        return `
            <li class="flex items-start gap-3 rounded-lg border ${item.done ? "border-slate-200 bg-slate-50" : TYPE_TONE[item.type]} px-3 py-2.5">
                <input type="checkbox" id="task-${esc(plan.id)}-${index}" data-home-done="${esc(plan.id)}:${index}" ${item.done ? "checked" : ""} class="mt-0.5 h-5 w-5 shrink-0 accent-emerald-600" />
                <div class="min-w-0 flex-1">
                    <label for="task-${esc(plan.id)}-${index}" class="block text-sm font-bold ${item.done ? "text-slate-600 line-through" : ""}">${esc(taskText(plan, item))}</label>
                    ${item.done ? "" : `<span class="text-xs font-medium text-slate-700">${secondDay(plan, item) ? "20 more questions, then try to explain the lesson out loud" : taskHint[item.type]}.</span>`}
                    ${extra}
                </div>
                ${item.done || !course(plan.courseId) ? "" : `<a href="${esc(taskLink(plan, item))}" class="shrink-0 rounded-lg border border-slate-400 bg-white px-3 py-1.5 text-xs font-bold text-slate-900 hover:bg-slate-100">Start</a>`}
            </li>`;
    }

    function plansTodayHtml() {
        const list = coming();
        if (!list.length) {
            return `
                <section class="${card} flex flex-wrap items-center justify-between gap-3">
                    <div class="min-w-0 flex-1 basis-60">
                        <h3 class="${title}">Exam coming up?</h3>
                        <p class="mt-1 text-sm font-medium text-slate-700">Give the date and the chapters. You get a plan for every day until then, and you can move anything around.</p>
                    </div>
                    <button type="button" data-home-new class="${primary}">Plan an exam</button>
                </section>`;
        }
        return list.map(plan => {
            const left = daysBetween(today(), plan.date);
            const late = missed(plan, today());
            const items = plan.items.filter(item => item.day === today());
            const next = plan.items.find(item => !item.done && item.day > today());
            return `
                <section class="${card}">
                    <div class="flex flex-wrap items-baseline justify-between gap-2">
                        <h3 class="${title}">${esc(course(plan.courseId)?.name || plan.courseId)} ${esc(plan.name)} <span class="${left <= 3 ? "text-rose-700" : "text-blue-700"}">${examIn(left)}</span></h3>
                        <button type="button" data-home-open="${esc(plan.id)}" class="text-xs font-bold text-blue-700 underline">Open the calendar</button>
                    </div>
                    ${late.length ? `
                        <div class="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2">
                            <span class="text-sm font-bold text-amber-950">${many(late.length, "thing")} left over from earlier days</span>
                            <button type="button" data-home-spread="${esc(plan.id)}" class="${plain}">Spread over the days left</button>
                        </div>` : ""}
                    ${items.length ? `<ul class="mt-3 space-y-2">${items.map(item => taskHtml(plan, item)).join("")}</ul>`
                        : `<p class="mt-2 text-sm font-medium text-slate-700">${left === 0 ? "Good luck today." : `Nothing planned today.${next ? ` Next: ${esc(taskText(plan, next))}, ${esc(shortDay(next.day))}.` : ""}`}</p>`}
                </section>`;
        }).join("");
    }

    function waitingHtml() {
        const w = waiting(ctx.courses(), me.courses, dayOf());
        const row = (href, main, side, end) => `
            <li><a href="${esc(href)}" class="flex items-center justify-between gap-3 rounded-lg px-2 py-2 hover:bg-slate-50">
                <span class="min-w-0"><span class="block text-sm font-bold text-slate-950">${esc(main)}</span><span class="block text-xs font-medium text-slate-600">${esc(side)}</span></span>
                <span class="shrink-0 text-sm font-extrabold text-slate-800">${esc(end)}</span></a></li>`;
        const group = (name, why, rows, total) => (rows.length ? `
            <div class="py-3 first:pt-0 last:pb-0">
                <h4 class="px-2 text-sm font-extrabold text-slate-950">${name}</h4>
                <p class="px-2 text-xs font-medium text-slate-600">${why}</p>
                <ul class="mt-1">${rows.slice(0, 4).join("")}</ul>
                ${total > 4 ? `<p class="px-2 text-xs font-medium text-slate-600">and ${total - 4} more</p>` : ""}
            </div>` : "");
        const html = group("Flip cards to repeat today", "Right before you would forget them.", w.cards.map(x => row(link(x.course.id, String(x.chapter.id), "memory"), shortName(x.chapter.name), x.course.name, many(x.count, "card"))), w.cards.length)
            + group("Your mistakes", "Questions you got wrong and haven't fixed yet.", w.mistakes.map(x => row(link(x.course.id, String(x.chapter.id), "mistakes"), x.course.name, `Most are in ${shortName(x.chapter.name)}`, String(x.count))), w.mistakes.length)
            + group("Needs polish", "Chapters where under 70% of your latest answers were right.", w.weak.map(x => row(link(x.course.id, String(x.chapter.id)), shortName(x.chapter.name), x.course.name, `${x.pct}%`)), w.weak.length);
        const recent = Object.entries(me.courses).filter(([id, r]) => course(id) && r.updatedAt).sort((a, b) => b[1].updatedAt.localeCompare(a[1].updatedAt)).slice(0, 3);
        const go = recent.length ? `
            <section class="${card}">
                <h3 class="${title}">Carry on where you stopped</h3>
                <div class="mt-3 flex flex-wrap gap-2">${recent.map(([id, r]) => `<a href="${esc(link(id, chapterOf(id, r.activeChapterId) ? r.activeChapterId : null))}" class="${plain} text-sm">${esc(course(id).name)}${chapterOf(id, r.activeChapterId) ? `<span class="block text-xs font-medium text-slate-600">${esc(chapterName(id, r.activeChapterId))}</span>` : ""}</a>`).join("")}</div>
            </section>` : "";
        const basics = ctx.courses().filter(c => /^Basic /.test(c.name || ""));
        const start = recent.length ? "" : `
            <section class="${card}">
                <h3 class="${title}">Pick a course to begin</h3>
                <p class="mt-1 text-sm font-medium text-slate-700">Choose any course from the library.${basics.length ? " Not sure your base is solid? Start with one of these:" : ""}</p>
                ${basics.length ? `<div class="mt-3 flex flex-wrap gap-2">${basics.map(c => `<a href="${esc(link(c.id))}" class="${plain}">${esc(c.name)}</a>`).join("")}</div>` : ""}
            </section>`;
        return `${html ? `<section class="${card}"><h3 class="mb-2 px-2 ${title}">Worth doing now</h3><div class="divide-y divide-slate-200">${html}</div></section>` : ""}${go}${start}`;
    }

    const todayHtml = () => `${streakHtml()}${plansTodayHtml()}${waitingHtml()}`;

    // ---- Exam calendar

    function newDraft() {
        const recent = Object.entries(me.courses).sort((a, b) => String(b[1].updatedAt).localeCompare(String(a[1].updatedAt))).find(([id]) => course(id))?.[0];
        const courseId = recent || ctx.courses()[0]?.id || "";
        return { id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, courseId, name: "Final", date: "", chapters: null, off: [], offDates: [], items: [], fresh: true };
    }
    const allChapters = courseId => (course(courseId)?.chapters || []).map(ch => String(ch.id));

    function formHtml() {
        const d = editing;
        const chapters = course(d.courseId)?.chapters || [];
        const on = new Set(d.chapters || allChapters(d.courseId));
        return `
            <form data-home-form class="${card} space-y-4">
                <h3 class="${title}">${d.fresh ? "Plan an exam" : "Change this exam"}</h3>
                <div class="grid gap-3 sm:grid-cols-2">
                    <div><label class="${label}" for="planCourse">Course</label>
                        <select id="planCourse" class="${field}" ${d.fresh ? "" : "disabled"}>${ctx.courses().map(c => `<option value="${esc(c.id)}" ${c.id === d.courseId ? "selected" : ""}>${esc(c.id === c.name ? c.name : `${c.id}: ${c.name}`)}</option>`).join("")}</select></div>
                    <div><label class="${label}" for="planName">Exam</label><input id="planName" class="${field}" maxlength="80" required value="${esc(d.name)}" placeholder="Quiz 1, Midterm, Final" /></div>
                    <div><label class="${label}" for="planDate">Date</label><input id="planDate" type="date" class="${field}" required min="${addDays(today(), 1)}" max="${addDays(today(), 366)}" value="${esc(d.date)}" /></div>
                    <fieldset><legend class="${label}">Days I don't study</legend>
                        <div class="flex flex-wrap gap-1.5">${[1, 2, 3, 4, 5, 6, 0].map(w => `<label class="cursor-pointer rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold text-slate-700 has-[:checked]:border-slate-800 has-[:checked]:bg-slate-800 has-[:checked]:text-white has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-blue-500"><input type="checkbox" class="sr-only" name="off" value="${w}" ${d.off.includes(w) ? "checked" : ""} />${WEEKDAYS[w]}</label>`).join("")}</div>
                    </fieldset>
                </div>
                <fieldset>
                    <legend class="${label}">Chapters in the exam</legend>
                    <div class="mb-2 flex gap-2"><button type="button" data-home-all="1" class="${plain}">All</button><button type="button" data-home-all="" class="${plain}">None</button></div>
                    <div class="grid max-h-72 gap-1 overflow-y-auto rounded-lg border border-slate-200 p-2 sm:grid-cols-2">
                        ${chapters.map(ch => `<label class="flex items-start gap-2 rounded px-1 py-1 text-sm font-medium text-slate-800 hover:bg-slate-50"><input type="checkbox" name="chapter" value="${esc(ch.id)}" ${on.has(String(ch.id)) ? "checked" : ""} class="mt-0.5 h-4 w-4 shrink-0 accent-blue-600" /><span>${esc(shortName(ch.name))}</span></label>`).join("") || `<p class="text-sm text-slate-600">This course has no chapters yet.</p>`}
                    </div>
                </fieldset>
                <p data-home-form-error role="alert" class="text-sm font-bold text-rose-700"></p>
                <div class="flex flex-wrap gap-2">
                    <button type="submit" class="${primary}">${d.fresh ? "Make my plan" : "Save and plan again"}</button>
                    <button type="button" data-home-cancel class="${plain}">Cancel</button>
                </div>
            </form>`;
    }

    function monthHtml(plan) {
        const first = `${month}-01`;
        const monday = day => addDays(day, -((weekday(day) + 6) % 7));
        const firstDay = [today(), ...plan.items.map(i => i.day)].sort()[0];
        // Weeks before the plan started have nothing to show.
        const start = [monday(first), firstDay.slice(0, 7) === month ? monday(firstDay) : ""].sort().at(-1);
        const end = addDays(`${addDays(first, 32).slice(0, 7)}-01`, -1);
        const cells = [];
        for (let d = start; d <= end || (weekday(d) !== 1); d = addDays(d, 1)) cells.push(d);
        const firstMonth = firstDay.slice(0, 7);
        return `
            <div class="flex items-center justify-between gap-2">
                <button type="button" data-home-month="-1" ${month <= firstMonth ? "disabled" : ""} class="${plain}" aria-label="Previous month">←</button>
                <h4 class="text-sm font-extrabold text-slate-950" aria-live="polite">${esc(format(first, { month: "long", year: "numeric" }))}</h4>
                <button type="button" data-home-month="1" ${month >= plan.date.slice(0, 7) ? "disabled" : ""} class="${plain}" aria-label="Next month">→</button>
            </div>
            <div class="mt-3 grid grid-cols-7 gap-1">
                ${[1, 2, 3, 4, 5, 6, 0].map(w => `<div class="text-center text-xs font-bold text-slate-600">${WEEKDAYS[w]}</div>`).join("")}
                ${cells.map(d => {
                    const items = plan.items.filter(i => i.day === d);
                    const exam = d === plan.date;
                    const off = isOff(plan, d) && !exam;
                    const target = moving && d >= today() && d < plan.date;
                    const tone = exam ? "border-rose-600 bg-rose-600 text-white" : target ? "border-blue-500 bg-blue-50 text-slate-950" : off ? "border-slate-200 bg-slate-100 text-slate-600" : d < today() ? "border-slate-200 bg-slate-50 text-slate-600" : "border-slate-200 bg-white text-slate-950";
                    const words = `${longDay(d)}${exam ? `, ${plan.name}` : ""}${off ? ", day off" : ""}${items.length ? `, ${many(items.length, "thing")}` : ""}`;
                    return `
                        <button type="button" data-home-day="${d}" aria-label="${esc(words)}" aria-pressed="${d === picked}" class="flex min-h-14 min-w-0 flex-col justify-start overflow-hidden rounded-lg border p-1 text-left hover:border-blue-500 md:min-h-24 ${tone} ${d.slice(0, 7) === month || exam ? "" : "opacity-50"} ${d === picked ? "ring-2 ring-blue-600" : ""}">
                            <span class="flex justify-between text-xs font-extrabold"><span class="${d === today() ? "rounded bg-slate-900 px-1 text-white" : ""}">${Number(d.slice(8))}</span>${off ? `<span class="hidden text-[10px] font-bold md:inline">off</span>` : ""}</span>
                            ${exam ? `<span class="mt-1 block truncate text-[11px] font-extrabold">${esc(plan.name)}</span>` : ""}
                            <span class="mt-1 flex flex-wrap gap-0.5 md:hidden">${items.slice(0, 6).map(i => `<span class="h-2 w-2 rounded-full ${i.done ? "bg-slate-300" : { learn: "bg-blue-600", review: "bg-violet-600", exam: "bg-rose-600", mixed: "bg-amber-500" }[i.type]}"></span>`).join("")}</span>
                            <span class="hidden space-y-0.5 md:mt-1 md:block">${items.slice(0, 3).map(i => `<span draggable="${i.done ? "false" : "true"}" data-home-drag="${plan.items.indexOf(i)}" class="block truncate rounded border px-1 text-[11px] font-bold ${i.done ? "border-slate-200 bg-slate-50 text-slate-600 line-through" : `cursor-grab ${TYPE_TONE[i.type]}`}">${esc(i.chapters.length === 1 ? chapterName(plan.courseId, i.chapters[0]) : TYPE_WORD[i.type])}</span>`).join("")}${items.length > 3 ? `<span class="block text-[11px] font-bold">+${items.length - 3}</span>` : ""}</span>
                        </button>`;
                }).join("")}
            </div>
            <div class="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs font-bold text-slate-700">${Object.entries({ learn: "bg-blue-600", review: "bg-violet-600", exam: "bg-rose-600", mixed: "bg-amber-500" }).map(([t, c]) => `<span class="inline-flex items-center gap-1.5"><span class="h-2 w-2 rounded-full ${c}"></span>${TYPE_WORD[t]}</span>`).join("")}</div>`;
    }

    function dayHtml(plan) {
        const items = plan.items.filter(i => i.day === picked);
        const open = picked >= today() && picked < plan.date;
        const weekly = plan.off.includes(weekday(picked));
        const button = (attr, text) => `<button type="button" ${attr} class="text-xs font-bold text-slate-800 underline">${text}</button>`;
        return `
            <section class="${card}" aria-label="The chosen day">
                <h4 class="${title}">${esc(longDay(picked))}${picked === today() ? " (today)" : ""}</h4>
                ${picked === plan.date ? `<p class="mt-2 text-sm font-medium text-slate-700">${esc(plan.name)}. Sleep well the night before.</p>` : ""}
                ${items.length ? `<ul class="mt-3 space-y-2">${items.map(item => {
                    const i = plan.items.indexOf(item);
                    return taskHtml(plan, item, item.done ? "" : `<div class="mt-1 flex gap-4">${button(`data-home-move="${i}"`, moving === item ? "Cancel the move" : "Move")}${button(`data-home-remove="${i}"`, "Remove")}</div>`);
                }).join("")}</ul>` : picked === plan.date ? "" : `<p class="mt-2 text-sm font-medium text-slate-700">${isOff(plan, picked) ? "Day off." : "Nothing here."}</p>`}
                ${open ? `
                    <form data-home-add class="mt-4 flex flex-wrap items-end gap-2">
                        <div class="w-full sm:w-auto"><label class="${label}" for="addType">Add</label><select id="addType" class="${field}">${["learn", "review"].map(t => `<option value="${t}">${TYPE_WORD[t]}</option>`).join("")}</select></div>
                        <div class="min-w-0 flex-1 basis-40"><label class="${label}" for="addChapter">Chapter</label><select id="addChapter" class="${field}">${plan.chapters.map(id => `<option value="${esc(id)}">${esc(chapterName(plan.courseId, id))}</option>`).join("")}</select></div>
                        <button type="submit" class="${plain} py-2.5">Add</button>
                    </form>
                    ${weekly ? `<p class="mt-3 text-xs font-medium text-slate-600">${WEEKDAYS[weekday(picked)]} is one of your days off. You can still add things to it.</p>` : `<button type="button" data-home-off class="mt-3 ${plain}">${isOff(plan, picked) ? "Study on this day after all" : "Make this a day off"}</button>`}` : ""}
            </section>`;
    }

    function calendarHtml() {
        if (editing) return formHtml();
        const list = plans();
        if (!list.length) return plansTodayHtml();
        if (!list.some(p => p.id === planId)) { planId = (coming()[0] || list.at(-1)).id; picked = today(); month = null; }
        const plan = list.find(p => p.id === planId);
        month ||= (today() <= plan.date ? today() : plan.date).slice(0, 7);
        const left = daysBetween(today(), plan.date);
        const total = plan.items.length;
        const done = plan.items.filter(i => i.done).length;
        const free = studyDays(plan, today()).length;
        const late = left > 0 ? missed(plan, today()) : [];
        return `
            <div class="flex flex-wrap gap-2">
                ${list.map(p => `<button type="button" data-home-plan="${esc(p.id)}" aria-pressed="${p.id === planId}" class="rounded-lg border px-3 py-2 text-left text-xs font-bold ${p.id === planId ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"}">${esc(p.courseId)} ${esc(p.name)}<span class="block font-medium">${esc(shortDay(p.date))}</span></button>`).join("")}
                ${list.length < MAX_PLANS ? `<button type="button" data-home-new class="${plain}">+ Another exam</button>` : ""}
            </div>
            <section class="${card}">
                <h3 class="text-xl font-extrabold text-slate-950">${esc(course(plan.courseId)?.name || plan.courseId)} ${esc(plan.name)} <span class="${left <= 3 ? "text-rose-700" : "text-blue-700"}">${examIn(left)}</span></h3>
                <p class="mt-1 text-sm font-medium text-slate-700">${done} of ${total} done${left > 0 ? `, ${many(free, "study day")} left` : ""}.</p>
                <div class="mt-2 h-2 overflow-hidden rounded bg-slate-200"><div class="h-full bg-emerald-600" style="width:${total ? done / total * 100 : 0}%"></div></div>
                ${late.length ? `<div class="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2"><span class="text-sm font-bold text-amber-950">${many(late.length, "thing")} left over from earlier days</span><button type="button" data-home-spread="${esc(plan.id)}" class="${plain}">Spread over the days left</button></div>` : ""}
                ${moving ? `<p role="status" class="mt-3 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2 text-sm font-bold text-blue-950">Now choose the new day for "${esc(taskText(plan, moving))}".</p>` : ""}
                <div class="mt-4">${monthHtml(plan)}</div>
                <p class="mt-3 text-xs font-medium text-slate-600">Choose a day to see it, add to it or take it off.<span class="hidden md:inline"> You can also drag a task to another day.</span></p>
            </section>
            ${dayHtml(plan)}
            ${left > 0 ? `
                <section class="${card}">
                    <h4 class="${title}">Get reminded by your phone</h4>
                    <p class="mt-1 text-sm font-medium text-slate-700">Download the plan and open it: your calendar app adds every study day with a reminder. In Google Calendar, use Settings, then Import, on a computer.</p>
                    <div class="mt-3 flex flex-wrap items-end gap-2">
                        <div><label class="${label}" for="icsTime">Remind me at</label><input id="icsTime" type="time" value="${esc(savedTime())}" class="${field}" /></div>
                        <button type="button" data-home-ics class="${primary}">Download for my calendar</button>
                    </div>
                    <p class="mt-2 text-xs font-medium text-slate-600">The file is a copy. If you change the plan here later, download it again.</p>
                </section>` : ""}
            <div class="flex flex-wrap gap-2">
                ${left > 0 ? `<button type="button" data-home-edit class="${plain}">Change the date or chapters</button><button type="button" data-home-spread="${esc(plan.id)}" class="${plain}">Plan the rest again</button>` : ""}
                ${removing ? `<span class="inline-flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900">Delete this plan for good? <button type="button" data-home-delete="yes" class="rounded-lg border border-rose-700 bg-rose-600 px-3 py-2 text-xs font-bold text-white hover:bg-rose-700">Delete</button><button type="button" data-home-delete="no" class="${plain}">Keep it</button></span>`
                    : `<button type="button" data-home-delete="ask" class="${plain}">Delete this plan</button>`}
            </div>`;
    }
    const savedTime = () => { try { return /^\d\d:\d\d$/.exec(localStorage.getItem("cm-ics-time") || "")?.[0] || "18:00"; } catch { return "18:00"; } };

    // ---- Leaderboard

    async function loadBoard(send) {
        try {
            board = await (send ? api.saveBoard({ ...send, today: today() }) : api.getBoard(today()));
            if (!board?.me) { board = null; throw new Error("The leaderboard is not available yet"); }
            message = "";
            if (me) me.board = { name: board.me.name, hidden: board.me.hidden };
            return true;
        } catch (err) {
            console.error("LEADERBOARD ERROR:", err);
            message = errorText(err, "The leaderboard could not be loaded. Try again in a moment.");
            return false;
        } finally {
            render();
        }
    }

    function boardHtml() {
        if (!board) return `<section class="${card} text-sm font-medium text-slate-700">${message ? "" : "Loading..."}</section>`;
        const mine = board.me;
        const shown = board[boardWeek];
        const list = shown.rows;
        const place = board.thisWeek.rows.find(r => r.me)?.rank;
        const standing = mine.needed ? `Answer ${many(mine.needed, "more question", "more questions")} this week to be ranked.`
            : mine.hidden ? `You would be ${ordinal(mine.would)}.` : `You are ${ordinal(place || 1)} of ${board.thisWeek.total}.`;
        return `
            <section class="${card}">
                <h3 class="${title}">Your week: ${many(mine.score, "point")}</h3>
                <p class="mt-1 text-sm font-medium text-slate-700">${mine.answered ? `${mine.right} right out of ${mine.answered}. ` : ""}${standing}</p>
                ${mine.hidden ? `
                    ${mine.removed ? `<p class="mt-3 text-sm font-bold text-rose-700">Your name was taken off by an admin. Please choose a different one.</p>` : ""}
                    <form data-home-join class="mt-4 flex flex-wrap items-end gap-2">
                        <div class="min-w-0 flex-1 basis-52"><label class="${label}" for="boardName">You are hidden. To appear, choose a nickname</label><input id="boardName" class="${field}" maxlength="20" minlength="2" required autocomplete="off" value="${esc(mine.name || "")}" /></div>
                        <button type="submit" class="${primary}">Show me</button>
                    </form>
                    <p class="mt-2 text-xs font-medium text-slate-600">Everyone who is signed in can see the nickname, your points and your accuracy. Nothing else. It doesn't have to be your real name.</p>`
                    : `<div class="mt-3 flex flex-wrap items-center gap-3 text-sm font-medium text-slate-700"><span>You appear as <strong class="text-slate-950">${esc(mine.name)}</strong>.</span><button type="button" data-home-hide class="${plain}">Hide me</button></div>`}
            </section>
            <section class="${card}">
                <div class="flex flex-wrap items-center justify-between gap-2">
                    <h3 class="${title}">${boardWeek === "thisWeek" ? `This week, until ${esc(shortDay(board.ends))}` : `Last week, from ${esc(shortDay(shown.week))}`}</h3>
                    <div class="flex gap-1">${[["thisWeek", "This week"], ["lastWeek", "Last week"]].map(([id, t]) => `<button type="button" data-home-week="${id}" aria-pressed="${boardWeek === id}" class="rounded-lg border px-3 py-1.5 text-xs font-bold ${boardWeek === id ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white text-slate-700"}">${t}</button>`).join("")}</div>
                </div>
                ${list.length ? `
                    <table class="mt-3 w-full text-left text-sm">
                        <thead><tr class="border-b border-slate-300 text-xs font-bold text-slate-600"><th class="w-10 py-2">#</th><th class="py-2">Name</th><th class="py-2 text-right">Right</th><th class="py-2 text-right">Points</th>${list[0].id ? "<th></th>" : ""}</tr></thead>
                        <tbody>${list.map(r => `<tr class="border-b border-slate-100 ${r.me ? "bg-blue-50 font-extrabold" : "font-medium"} text-slate-900"><td class="py-2 font-extrabold">${r.rank}</td><td class="break-words py-2" dir="auto">${esc(r.name)}${r.me ? " (you)" : ""}</td><td class="py-2 text-right">${r.accuracy}%</td><td class="py-2 text-right font-extrabold">${r.score}</td>${r.id ? `<td class="py-2 pl-3 text-right"><button type="button" data-home-kick="${esc(r.id)}" class="text-xs font-bold text-rose-700 underline">Remove</button></td>` : ""}</tr>`).join("")}</tbody>
                    </table>` : `<p class="mt-3 text-sm font-medium text-slate-700">${boardWeek === "thisWeek" ? "Nobody is on the board yet this week." : "Nobody was on the board last week."}</p>`}
                <p class="mt-3 text-xs font-medium leading-relaxed text-slate-600">An easy question is worth 1 point, medium 2, hard 3. The total is multiplied by the share you got right, so careful beats fast. A question counts once a week, the first time you answer it. You need ${board.minAnswers} answers to be ranked. Everyone starts from zero on Monday.</p>
            </section>`;
    }

    // ---- Page

    function show(next) {
        page = next;
        message = "";
        moving = null;
        removing = false;
        ctx.onPage?.(page);
        render();
        if (page === "board") loadBoard();
    }

    function render() {
        if (!root?.isConnected) return;
        const body = failed ? `<section class="${card}"><h3 class="${title}">This page could not be loaded</h3><p class="mt-1 text-sm font-medium text-slate-700">Your courses still work. Check your connection, then try again.</p><button type="button" data-home-retry class="mt-3 ${primary}">Try again</button></section>`
            : !me ? `<section class="${card} text-sm font-medium text-slate-700">Loading...</section>`
            : page === "calendar" ? calendarHtml() : page === "board" ? boardHtml() : todayHtml();
        root.innerHTML = `
            <div class="space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-3">
                    <h2 class="text-xl font-extrabold tracking-tight text-slate-950">${esc(longDay(today()))}</h2>
                    <nav class="flex flex-wrap gap-1" aria-label="Pages">${PAGES.map(([id, name]) => `<button type="button" data-home-page="${id}" ${page === id ? 'aria-current="page"' : ""} class="rounded-lg border px-3 py-2 text-xs font-bold ${page === id ? "border-blue-700 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-800 hover:bg-slate-50"}">${name}</button>`).join("")}</nav>
                </div>
                ${message ? `<p role="alert" class="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-bold text-rose-900">${esc(message)}</p>` : ""}
                ${body}
            </div>`;
        wire();
    }

    function wire() {
        const on = (name, run, event = "onclick") => root.querySelectorAll(`[data-home-${name}]`).forEach(el => { el[event] = e => run(el.getAttribute(`data-home-${name}`), el, e); });
        const plan = plans().find(p => p.id === planId);
        const change = next => savePlan(next);

        on("page", show);
        on("retry", () => { failed = false; render(); load(); });
        on("new", () => { editing = newDraft(); page = "calendar"; ctx.onPage?.(page); render(); root.querySelector("#planCourse")?.focus(); });
        on("open", id => { planId = id; picked = today(); month = null; show("calendar"); });
        on("done", (ref, el) => {
            const [id, index] = [ref.slice(0, ref.lastIndexOf(":")), Number(ref.slice(ref.lastIndexOf(":") + 1))];
            const p = me.plans.find(x => x.id === id);
            change({ ...p, items: p.items.map((item, i) => (i === index ? { ...item, done: el.checked } : item)) });
        }, "onchange");
        on("spread", id => {
            const p = me.plans.find(x => x.id === id);
            moving = null;
            change({ ...p, items: respread(p, today(), info(p.courseId)) });
        });

        // The exam form
        const form = root.querySelector("[data-home-form]");
        if (form) {
            const read = () => ({
                ...editing,
                name: form.querySelector("#planName").value.trim(),
                date: form.querySelector("#planDate").value,
                off: [...form.querySelectorAll("[name=off]:checked")].map(x => Number(x.value)),
                chapters: [...form.querySelectorAll("[name=chapter]:checked")].map(x => x.value)
            });
            form.querySelector("#planCourse").onchange = e => { editing = { ...read(), courseId: e.target.value, chapters: null }; render(); root.querySelector("#planCourse").focus(); };
            on("all", v => form.querySelectorAll("[name=chapter]").forEach(x => { x.checked = Boolean(v); }));
            on("cancel", () => { editing = null; render(); });
            form.onsubmit = async e => {
                e.preventDefault();
                const { fresh, ...next } = read();
                const say = text => { form.querySelector("[data-home-form-error]").textContent = text; };
                if (!next.chapters.length) return say("Choose at least one chapter.");
                if (next.off.length > 6) return say("Leave at least one day of the week for studying.");
                if (next.date <= today()) return say("The date has to be after today.");
                next.items = fresh ? buildItems(next, today(), info(next.courseId)) : respread(next, today(), info(next.courseId));
                const draft = { ...editing, ...next };
                editing = null;
                planId = next.id;
                picked = today();
                month = null;
                if (!await change(next)) { editing = draft; render(); }
            };
        }

        on("plan", id => { planId = id; picked = today(); month = null; moving = null; removing = false; render(); });
        on("month", n => { month = addDays(`${month}-15`, Number(n) * 30).slice(0, 7); render(); root.querySelector(`[data-home-month="${n}"]`)?.focus(); });
        const moveTo = (item, day) => {
            moving = null;
            if (day < today() || day >= plan.date || item.day === day) { render(); return; }
            picked = day;
            change({ ...plan, items: sortItems(plan.items.map(i => (i === item ? { ...i, day } : i))) });
        };
        on("day", day => {
            if (moving) { moveTo(moving, day); return; }
            picked = day;
            render();
            root.querySelector(`[data-home-day="${day}"]`)?.focus({ preventScroll: true });
        });
        on("move", i => { moving = moving === plan.items[i] ? null : plan.items[i]; render(); if (moving) root.querySelector(`[data-home-day="${picked}"]`)?.focus(); });
        on("remove", i => change({ ...plan, items: plan.items.filter((_, k) => k !== Number(i)) }));
        on("add", (_, el, e) => {
            e.preventDefault();
            change({ ...plan, items: sortItems([...plan.items, { day: picked, type: el.querySelector("#addType").value, chapters: [el.querySelector("#addChapter").value] }]) });
        }, "onsubmit");
        on("off", () => change(toggleDayOff(plan, picked)));
        root.querySelectorAll("[data-home-drag]").forEach(el => {
            el.ondragstart = e => { e.dataTransfer.setData("text/plain", el.getAttribute("data-home-drag")); e.dataTransfer.effectAllowed = "move"; };
        });
        root.querySelectorAll("[data-home-day]").forEach(el => {
            const day = el.getAttribute("data-home-day");
            el.ondragover = e => { if (day >= today() && day < plan.date) e.preventDefault(); };
            el.ondrop = e => { e.preventDefault(); const item = plan.items[Number(e.dataTransfer.getData("text/plain"))]; if (item) moveTo(item, day); };
        });
        on("edit", () => { editing = { ...plan }; render(); });
        on("delete", async answer => {
            if (answer !== "yes") { removing = answer === "ask"; render(); return; }
            removing = false;
            try { me.plans = (await api.saveMe({ deletePlan: plan.id })).plans; message = ""; } catch (err) { console.error("PLAN DELETE ERROR:", err); message = "The plan could not be deleted. Try again in a moment."; }
            render();
        });
        on("ics", () => {
            const time = /^\d\d:\d\d$/.exec(root.querySelector("#icsTime").value)?.[0] || "18:00";
            try { localStorage.setItem("cm-ics-time", time); } catch {}
            const file = toIcs(plan, { label: item => taskText(plan, item), courseName: course(plan.courseId)?.name || plan.courseId, time, url: `${location.origin}/index.html`, today: today() });
            const a = document.createElement("a");
            a.href = URL.createObjectURL(new Blob([file], { type: "text/calendar" }));
            a.download = `${plan.courseId} ${plan.name}`.replace(/[^\p{L}\p{N} -]/gu, "").trim().replace(/ +/g, "-") + ".ics";
            document.body.append(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
        });

        // Leaderboard
        on("join", (_, el, e) => { e.preventDefault(); loadBoard({ board: { hidden: false, name: el.querySelector("#boardName").value } }); }, "onsubmit");
        on("hide", () => loadBoard({ board: { hidden: true } }));
        on("week", id => { boardWeek = id; render(); });
        on("kick", id => { if (confirm("Take this name off the board? The student will have to choose another one.")) loadBoard({ remove: id }); });
    }

    return {
        mount(element) {
            root = element;
            render();
            load();
            if (page === "board") loadBoard();
        },
        refresh: load
    };
}
