// A timed exam: a chapter of written questions answered against the clock and
// marked together at the end. The clock runs from the start time, so closing or
// refreshing the page neither loses answers nor gives extra time.
import { LANGUAGES, partLetter, RUNNABLE } from "./grader.js?v=W3";
import { tryPython, warmUp } from "./code-runner.js?v=W3";
import { createWrittenView, esc, markQuestion, resultHtml, wireCodeBox } from "./written-view.js?v=W3";

const BIG_PASTE = 80;           // characters from outside the page in one go
const AWAY_AFTER_MS = 5_000;
const AWAY_ALLOWED_MS = 60_000;

const button = "rounded-lg border px-4 py-2 text-sm font-bold shadow-sm disabled:opacity-60";
const primary = `${button} border-indigo-700 bg-indigo-600 text-white hover:bg-indigo-700`;
const secondary = `${button} border-slate-300 bg-white text-slate-700 hover:bg-slate-50`;

export function clockText(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    const two = n => String(n).padStart(2, "0");
    return `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

function lengthText(minutes) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return [h ? `${h} h` : "", m ? `${m} min` : ""].filter(Boolean).join(" ");
}

// Was this sat like an exam? Facts only; the grade never changes.
export function conditions(state) {
    const reasons = [];
    if (state.pastes) reasons.push(`${state.pastes} large paste${state.pastes > 1 ? "s" : ""} from outside the page`);
    if (state.awayMs >= AWAY_ALLOWED_MS) reasons.push(`away from the page ${state.leaves} time${state.leaves > 1 ? "s" : ""}, ${lengthText(Math.max(1, Math.round(state.awayMs / 60_000)))} in total`);
    return { ok: !reasons.length, reasons };
}

export function totalGrade(problems, results) {
    const possible = problems.reduce((n, p) => n + p.points, 0);
    const earned = problems.reduce((n, p, i) => n + p.points * (results[i]?.pct || 0) / 100, 0);
    return { possible, earned: Math.round(earned * 10) / 10, pct: possible ? Math.round(earned / possible * 100) : 0 };
}

// ctx: { courseId, chapterId, title, mock, grading, rich, questions(), best(),
//        onFinished(pct), chapterLink(id) -> { name, href } | null }
export function createMockView(ctx) {
    const storageKey = `cm-mock:${ctx.courseId}:${ctx.chapterId}`;
    let root = null;
    let state = null;
    let practice = null;
    let confirming = "";
    let marking = false;
    let copied = "";
    const trials = new Map();

    try { state = JSON.parse(localStorage.getItem(storageKey) || "null"); } catch { /* start fresh */ }

    const problems = () => ctx.questions().map(q => ({
        q,
        points: ctx.mock.problems?.[q.id]?.points || 20,
        chapters: ctx.mock.problems?.[q.id]?.chapters || []
    }));
    const running = () => Boolean(state && !state.finishedAt);
    const answersOf = q => (state.answers[q.id] ||= q.parts.map(p => p.starter || ""));
    const save = () => { try { localStorage.setItem(storageKey, JSON.stringify(state)); } catch { /* kept in memory */ } };

    function begin() {
        const now = Date.now();
        state = { startedAt: now, endsAt: now + ctx.mock.minutes * 60_000, lastSeen: now, answers: {}, pastes: 0, leaves: 0, awayMs: 0 };
        practice = null;
        trials.clear();
        problems().forEach(p => answersOf(p.q));
        save();
        warmUp();
        render();
    }

    function tick() {
        if (!running() || marking) return;
        const now = Date.now();
        if (!document.hidden && document.hasFocus() && root?.isConnected) {
            const gap = Math.min(now, state.endsAt) - state.lastSeen;
            if (gap > AWAY_AFTER_MS) { state.leaves += 1; state.awayMs += gap; save(); }
            const minute = Math.floor(state.lastSeen / 10_000) !== Math.floor(now / 10_000);
            state.lastSeen = now;
            if (minute) save();
        }
        if (now >= state.endsAt) { if (root?.isConnected) finish(true); return; }
        const left = state.endsAt - now;
        const clock = root?.querySelector("[data-mock-clock]");
        if (!clock) return;
        clock.textContent = `${clockText(left)} left`;
        clock.classList.toggle("text-rose-700", left < 10 * 60_000);
        const say = root.querySelector("[data-mock-say]");
        const text = left < 60_000 ? "Less than 1 minute left." : left < 10 * 60_000 ? "Less than 10 minutes left." : "";
        if (say.textContent !== text) say.textContent = text;
    }
    setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    window.addEventListener("focus", tick);
    window.addEventListener("pagehide", () => { if (running()) save(); });

    async function finish(timeUp) {
        if (marking) return;
        marking = true;
        state.finishedAt ||= Math.min(Date.now(), state.endsAt);
        // Time ran out while the page was closed: that counts as being away.
        const gap = state.finishedAt - state.lastSeen;
        if (gap > AWAY_AFTER_MS) { state.leaves += 1; state.awayMs += gap; }
        state.lastSeen = state.finishedAt;
        state.timeUp = timeUp || state.timeUp || false;
        save();
        render();
        await mark();
    }

    async function mark() {
        marking = true;
        const list = problems();
        const results = [];
        const tell = text => { const el = root?.querySelector("[data-mock-status]"); if (el) el.textContent = text; };
        state.markFailed = false;
        for (const [i, p] of list.entries()) {
            tell(`Marking problem ${i + 1} of ${list.length}...`);
            try {
                const result = await markQuestion(p.q, answersOf(p.q).slice(), ctx.grading, text => tell(`Problem ${i + 1} of ${list.length}: ${text}`));
                if (result.parts.some(part => part.notes.some(n => n.startsWith("The code could not be run")))) state.markFailed = true;
                results.push(result);
            } catch (err) {
                console.error("MOCK MARKING ERROR:", err);
                state.markFailed = true;
                results.push(null);
            }
        }
        marking = false;
        state.results = state.markFailed ? null : results;
        state.pct = state.markFailed ? null : totalGrade(list, results).pct;
        save();
        if (!state.markFailed) ctx.onFinished(state.pct);
        render();
    }

    function introHtml(list) {
        const best = ctx.best();
        const total = list.reduce((n, p) => n + p.points, 0);
        return `
            <div class="rounded-lg border border-indigo-200 bg-white p-4 md:p-5">
                <h4 class="text-lg font-extrabold text-slate-950">${esc(ctx.title)}</h4>
                <p class="mt-1 text-sm font-bold text-slate-700">${list.length} problems, ${total} points, ${lengthText(ctx.mock.minutes)}${best === undefined ? "" : `. Your best so far: ${best}%`}</p>
                <ul class="mt-3 list-disc space-y-1 pl-5 text-sm font-medium leading-relaxed text-slate-700">
                    <li>Read all the problems first, then start with the ones you find easiest.</li>
                    <li>You can run your code to test it. Marks and solutions show only at the end.</li>
                    <li>Your answers are saved as you type. The clock keeps running if you close or refresh the page.</li>
                    <li>When time runs out, whatever you have written is marked.</li>
                    <li>Your result will say if it was done under exam conditions: no large pastes from outside, and less than 1 minute away from this page. It never changes your grade.</li>
                </ul>
                <div class="mt-4 flex flex-wrap gap-3">
                    <button type="button" data-mock-start class="${primary}">Start the ${lengthText(ctx.mock.minutes)} exam</button>
                    <button type="button" data-mock-practice class="${secondary}">Practise without the clock</button>
                </div>
            </div>`;
    }

    function partHtml(p, n, part, i) {
        const answer = answersOf(p.q)[i];
        const id = `mock-${n}-${i}`;
        const isCode = part.kind === "code";
        const several = p.q.parts.length > 1;
        const typed = (part.tests || []).some(t => !t.call);
        const trial = trials.get(`${p.q.id}:${i}`) || { input: "", html: "" };
        return `
            <div class="mt-3">
                ${part.prompt ? `<div class="mb-1 text-sm font-bold text-slate-900">${several ? `(${partLetter(i)}) ` : ""}${ctx.rich.block(part.prompt)}</div>` : ""}
                <label for="${id}" class="mb-1 block text-xs font-bold text-slate-600">Your ${isCode ? `${esc(LANGUAGES[part.language] || part.language)} code` : "answer"}</label>
                <textarea id="${id}" data-mock-answer="${n}:${i}" ${isCode ? 'spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off"' : ""} rows="${isCode ? Math.min(28, Math.max(12, answer.split("\n").length + 2)) : 6}"
                    class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm leading-relaxed text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 ${isCode ? "overflow-x-auto font-mono" : ""}">${esc(answer)}</textarea>
                ${isCode && RUNNABLE.has(part.language) ? `
                    <div class="mt-2 rounded-lg border border-slate-200 bg-slate-50 p-3">
                        <label for="${id}-try" class="mb-1 block text-xs font-bold text-slate-600">${typed ? "Input for a test run, one value per line" : "Test your code, for example by calling your function"}</label>
                        <textarea id="${id}-try" data-mock-input="${n}:${i}" rows="2" spellcheck="false" class="w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-xs text-slate-900">${esc(trial.input)}</textarea>
                        <button type="button" data-mock-run="${n}:${i}" class="mt-1 rounded border border-slate-400 bg-white px-3 py-1.5 text-xs font-bold text-slate-800 hover:bg-slate-100">Run my code</button>
                        <div data-mock-output="${n}:${i}" role="status">${trial.html}</div>
                    </div>` : ""}
            </div>`;
    }

    function runningHtml(list) {
        const blank = list.filter(p => answersOf(p.q).every((a, i) => !a.trim() || a.trim() === (p.q.parts[i].starter || "").trim())).length;
        return `
            <div class="sticky top-0 z-10 mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-300 bg-white px-3 py-2 shadow-card">
                <span data-mock-clock class="font-mono text-lg font-extrabold text-slate-950" role="timer">${clockText(state.endsAt - Date.now())} left</span>
                <nav class="flex flex-wrap gap-1" aria-label="Problems">${list.map((p, n) => `<a href="#mock-problem-${n}" class="rounded border border-slate-300 px-2 py-1 text-xs font-bold text-slate-700 hover:bg-slate-50">${n + 1}</a>`).join("")}</nav>
                <button type="button" data-mock-submit class="rounded-lg border border-indigo-700 bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700">Submit</button>
                <span data-mock-say role="status" class="sr-only"></span>
            </div>
            ${confirming === "submit" ? `
                <div class="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm font-bold text-amber-950" role="alertdialog" aria-label="Submit the exam?">
                    Submit now?${blank ? ` ${blank} problem${blank > 1 ? "s are" : " is"} still blank.` : ""} You can't change your answers afterwards.
                    <div class="mt-2 flex gap-2"><button type="button" data-mock-yes class="${primary}">Yes, submit</button><button type="button" data-mock-no class="${secondary}">Keep working</button></div>
                </div>` : ""}
            ${list.map((p, n) => `
                <section id="mock-problem-${n}" class="mb-5 scroll-mt-20 rounded-lg border border-slate-200 bg-white p-4">
                    <h4 class="mb-2 text-base font-extrabold text-slate-950">Problem ${n + 1} <span class="text-sm font-bold text-slate-600">(${p.points} points)</span></h4>
                    <div class="text-sm font-medium leading-relaxed text-slate-900">${ctx.rich.block(p.q.prompt)}</div>
                    ${p.q.parts.map((part, i) => partHtml(p, n, part, i)).join("")}
                </section>`).join("")}`;
    }

    function doneHtml(list) {
        if (marking) return `<div class="rounded-lg border border-indigo-200 bg-white p-4 text-sm font-bold text-slate-800">${state.timeUp ? "Time is up. " : ""}<span data-mock-status role="status">Marking your exam...</span></div>`;
        if (!state.results) {
            return `<div class="rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm font-bold text-amber-950">Your answers are saved, but they could not all be marked because Python did not start.
                <div class="mt-3"><button type="button" data-mock-remark class="${primary}">Mark again</button></div></div>`;
        }
        const total = totalGrade(list, state.results);
        const how = conditions(state);
        const review = new Map();
        list.forEach((p, i) => { if ((state.results[i]?.pct || 0) < 70) p.chapters.forEach(id => { const c = ctx.chapterLink(id); if (c) review.set(id, c); }); });
        const used = Math.max(1, Math.round((state.finishedAt - state.startedAt) / 60_000));
        return `
            <div class="mb-4 rounded-lg border border-slate-300 bg-white p-4">
                <div class="text-2xl font-extrabold text-slate-950">${total.earned} / ${total.possible} <span class="text-lg">(${total.pct}%)</span></div>
                <p class="mt-1 text-sm font-medium text-slate-700">${state.timeUp ? "Time ran out" : "Finished"} after ${lengthText(used)}.</p>
                <p class="mt-2 inline-block rounded-lg border px-3 py-1.5 text-sm font-bold ${how.ok ? "border-emerald-300 bg-emerald-50 text-emerald-950" : "border-amber-300 bg-amber-50 text-amber-950"}">${how.ok ? "✓ Exam conditions" : `Not exam conditions: ${how.reasons.join("; ")}`}</p>
                ${review.size ? `<div class="mt-3"><div class="text-sm font-extrabold text-slate-950">Chapters to review</div><ul class="mt-1 list-disc pl-5 text-sm font-bold">${[...review.values()].map(c => `<li><a class="text-blue-800 hover:underline" href="${esc(c.href)}">${esc(c.name)}</a></li>`).join("")}</ul></div>` : ""}
                <div class="mt-4 flex flex-wrap gap-3">
                    <button type="button" data-mock-practice class="${secondary}">${practice ? "Hide practice" : "Keep working without the clock"}</button>
                    ${confirming === "again"
                        ? `<span class="text-sm font-bold text-slate-800">This clears these answers.</span><button type="button" data-mock-start class="${primary}">Start again</button><button type="button" data-mock-no class="${secondary}">Cancel</button>`
                        : `<button type="button" data-mock-again class="${secondary}">Take it again</button>`}
                </div>
            </div>
            <div data-mock-practice-root></div>
            ${practice ? "" : list.map((p, n) => {
                const result = state.results[n];
                return `
                <details class="mb-3 rounded-lg border border-slate-200 bg-white p-4">
                    <summary class="cursor-pointer text-base font-extrabold text-slate-950">Problem ${n + 1}: ${Math.round(p.points * (result?.pct || 0) / 10) / 10} / ${p.points} points</summary>
                    <div class="mt-2 text-sm font-medium leading-relaxed text-slate-900">${ctx.rich.block(p.q.prompt)}</div>
                    ${p.q.parts.map((part, i) => `
                        <div class="mt-3 text-xs font-bold text-slate-600">Your answer</div>
                        <pre class="mt-1 max-h-80 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-900 ${part.kind === "code" ? "font-mono" : "whitespace-pre-wrap font-sans"}">${esc(answersOf(p.q)[i].trim() || "(blank)")}</pre>
                        <p class="mt-2 text-xs font-medium text-slate-600">The checks below are out of their own points, scaled to the ${p.points} for this problem.</p>
                        ${result ? resultHtml(part, result.parts[i], ctx.rich) : ""}`).join("")}
                </details>`;
            }).join("")}`;
    }

    function mountPractice(element) {
        practice.mount(element);
    }

    function openPractice(keepAnswers) {
        if (keepAnswers) {
            for (const { q } of problems()) {
                try { localStorage.setItem(`cm-written:${ctx.courseId}:${q.key}`, JSON.stringify(answersOf(q))); } catch { /* starts blank */ }
            }
        }
        practice = createWrittenView({ courseId: ctx.courseId, grading: ctx.grading, rich: ctx.rich, questions: ctx.questions, best: () => undefined, onMarked: () => {} });
    }

    async function tryRun(key, area, out) {
        const [n, i] = key.split(":").map(Number);
        const p = problems()[n];
        const typed = (p.q.parts[i].tests || []).some(t => !t.call);
        const show = html => {
            trials.set(`${p.q.id}:${i}`, { input: area.value, html });
            const el = root?.querySelector(`[data-mock-output="${key}"]`) || out;
            el.innerHTML = html;
        };
        const box = (text, tone = "bg-slate-900 text-slate-100") => `<pre class="mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded p-2 font-mono text-xs ${tone}">${esc(text)}</pre>`;
        show(box("Running..."));
        try {
            const r = await tryPython(answersOf(p.q)[i], typed ? { stdin: area.value } : { call: area.value }, text => show(box(text)));
            show(r.error ? box(`${r.out ? `${r.out}\n` : ""}${r.error}`, "bg-rose-50 text-rose-950") : box([r.out, r.value].filter(x => x !== undefined && x !== "").join("\n") || "(nothing printed)"));
        } catch (err) {
            console.error("TRY RUN ERROR:", err);
            show(box("Python could not start. Try again.", "bg-rose-50 text-rose-950"));
        }
    }

    function render() {
        if (!root?.isConnected) return;
        const list = problems();
        if (!list.length) { root.textContent = "This exam has no problems yet."; return; }
        if (!state) {
            root.innerHTML = practice ? `<div class="mb-3"><button type="button" data-mock-back class="${secondary}">Back to the exam page</button></div><div data-mock-practice-root></div>` : introHtml(list);
        } else root.innerHTML = running() ? runningHtml(list) : doneHtml(list);

        const on = (name, run) => root.querySelectorAll(`[data-mock-${name}]`).forEach(el => { el.onclick = () => run(el); });
        on("start", () => { confirming = ""; begin(); });
        on("back", () => { practice = null; render(); });
        on("practice", () => { if (practice) practice = null; else openPractice(Boolean(state)); render(); });
        on("submit", () => { confirming = "submit"; render(); root.scrollIntoView({ block: "start" }); });
        on("again", () => { confirming = "again"; render(); });
        on("no", () => { confirming = ""; render(); });
        on("yes", () => { confirming = ""; finish(false); });
        on("remark", () => { marking = true; render(); mark(); });
        on("run", el => {
            const key = el.getAttribute("data-mock-run");
            tryRun(key, root.querySelector(`[data-mock-input="${key}"]`), root.querySelector(`[data-mock-output="${key}"]`));
        });
        root.querySelectorAll("[data-mock-input]").forEach(area => {
            const [n, i] = area.getAttribute("data-mock-input").split(":").map(Number);
            const key = `${list[n].q.id}:${i}`;
            area.oninput = () => trials.set(key, { ...(trials.get(key) || { html: "" }), input: area.value });
        });
        const practiceRoot = root.querySelector("[data-mock-practice-root]");
        if (practice && practiceRoot) mountPractice(practiceRoot);

        root.querySelectorAll("[data-mock-answer]").forEach(area => {
            const [n, i] = area.getAttribute("data-mock-answer").split(":").map(Number);
            const { q } = list[n];
            if (q.parts[i].kind === "code") wireCodeBox(area);
            const remember = () => { copied = `${copied}\n${area.value.slice(area.selectionStart, area.selectionEnd)}`.slice(-50_000); };
            area.addEventListener("copy", remember);
            area.addEventListener("cut", remember);
            area.addEventListener("dragstart", remember);
            // Text that arrives in one go: fine if it was copied from this exam.
            const own = text => {
                const flat = s => s.replace(/\s+/g, "");
                return flat(`${copied}\n${Object.values(state.answers).flat().join("\n")}\n${list.map(p => p.q.prompt).join("\n")}`).includes(flat(text));
            };
            let handled = false;
            const arrived = text => {
                handled = true;
                if (text.length >= BIG_PASTE && !own(text)) { state.pastes += 1; save(); }
            };
            area.addEventListener("paste", event => arrived(event.clipboardData?.getData("text") || ""));
            area.addEventListener("drop", event => arrived(event.dataTransfer?.getData("text") || ""));
            area.addEventListener("input", event => {
                const before = answersOf(q)[i];
                const jump = area.value.length - before.length;
                if (!handled && jump >= BIG_PASTE && !/^history/.test(event.inputType || "")) { state.pastes += 1; }
                handled = false;
                answersOf(q)[i] = area.value;
                save();
            });
        });
    }

    return {
        running,
        mount(element) {
            root = element;
            if (running() && Date.now() >= state.endsAt && !marking) { finish(true); return; }
            // Closed while marking: finish the job.
            if (state?.finishedAt && !state.results && !state.markFailed && !marking) { marking = true; render(); mark(); return; }
            render();
            tick();
        }
    };
}
