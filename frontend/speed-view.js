// Speed round: as many "In your head" questions as possible in 60 seconds.
const ROUND_MS = 60_000;
const WRONG_PAUSE_MS = 1200; // guessing costs time
export const MIN_QUESTIONS = 10;

export const speedQuestions = bank => bank.filter(q => /^In your head: /.test(q.question) && q.options.length > 1 && q.answerIndex >= 0);

export function shuffled(list, random = Math.random) {
    const out = list.slice();
    for (let i = out.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

const typing = el => Boolean(el?.closest?.("input, textarea, select, [contenteditable]"));

// ctx: { esc, rich(text), inline(text), optionTexts(options), number(i), questions(), best(), onDone(score, answers) }
export function createSpeedView(ctx) {
    let root = null;
    let run = null; // { deck, at, endsAt, right, answers, wrongPick }
    let result = null;
    let timer = null;

    const start = "rounded-lg border border-orange-700 bg-orange-700 px-5 py-3 text-sm font-bold text-white hover:bg-orange-800";

    function stop() {
        clearInterval(timer);
        timer = null;
        run = null;
    }

    function begin() {
        stop();
        result = null;
        run = { deck: shuffled(ctx.questions()), at: 0, endsAt: Date.now() + ROUND_MS, right: 0, answers: [], wrongPick: null };
        timer = setInterval(tick, 200);
        render();
    }

    function tick() {
        if (!run) return;
        if (!root?.isConnected) { stop(); return; }
        const left = run.endsAt - Date.now();
        if (left <= 0) { finish(); return; }
        const clock = root.querySelector("[data-speed-clock]");
        const bar = root.querySelector("[data-speed-bar]");
        if (clock) clock.textContent = `${Math.ceil(left / 1000)} s`;
        if (bar) bar.style.width = `${left / ROUND_MS * 100}%`;
    }

    function finish() {
        const { right, answers } = run;
        const before = ctx.best();
        stop();
        result = { right, answers, record: right > 0 && right > (before || 0) };
        ctx.onDone(right, answers);
        render();
        root?.querySelector("[data-speed-start]")?.focus({ preventScroll: true });
    }

    function answer(pick) {
        if (!run || run.wrongPick !== null || Date.now() >= run.endsAt) return;
        const q = run.deck[run.at];
        const correct = pick === q.answerIndex;
        run.answers.push({ q, correct });
        const next = () => {
            run.wrongPick = null;
            run.at += 1;
            if (run.at >= run.deck.length) { run.deck = shuffled(run.deck); run.at = 0; }
            render();
        };
        if (correct) { run.right += 1; next(); return; }
        run.wrongPick = pick;
        render();
        const mine = run;
        setTimeout(() => { if (run === mine) next(); }, WRONG_PAUSE_MS);
    }

    function introHtml() {
        const best = ctx.best();
        return `
            <h4 class="text-lg font-extrabold text-slate-950">60 seconds. How many can you get?</h4>
            <p class="mt-1 text-sm font-medium leading-relaxed text-slate-700">Quick questions to answer in your head. No pen, no calculator. A wrong answer stops you for a moment, so guessing doesn't pay.<span class="hidden md:inline"> Click, or press 1 to 4.</span></p>
            ${best ? `<p class="mt-3 text-sm font-bold text-slate-900">Your best: ${best}</p>` : ""}
            <button type="button" data-speed-start class="mt-4 ${start}">Start</button>`;
    }

    function runningHtml() {
        const q = run.deck[run.at];
        const wrong = run.wrongPick;
        return `
            <div class="mb-1 flex items-center justify-between text-sm font-extrabold text-slate-900">
                <span data-speed-clock role="timer" class="font-mono">${Math.max(0, Math.ceil((run.endsAt - Date.now()) / 1000))} s</span>
                <span>${run.right} right</span>
            </div>
            <div class="mb-4 h-2 overflow-hidden rounded bg-orange-100"><div data-speed-bar class="h-full bg-orange-600" style="width:${Math.max(0, (run.endsAt - Date.now()) / ROUND_MS * 100)}%"></div></div>
            <div class="mb-3 text-xl font-extrabold text-slate-950">${ctx.rich(q.question.replace(/^In your head: /, ""))}</div>
            <div class="grid gap-2 sm:grid-cols-2">
                ${ctx.optionTexts(q.options).map((option, i) => {
                    const tone = wrong === null ? "border-slate-300 bg-white text-slate-900 hover:border-orange-600 hover:bg-orange-50"
                        : i === q.answerIndex ? "border-emerald-500 bg-emerald-50 text-emerald-950" : i === wrong ? "border-rose-500 bg-rose-50 text-rose-950" : "border-slate-200 bg-slate-50 text-slate-600";
                    return `<button type="button" data-speed-pick="${i}" ${wrong === null ? "" : "disabled"} class="flex min-h-12 items-center gap-3 rounded-lg border px-3 py-2.5 text-left text-base font-bold ${tone}">${ctx.number(i)}<span class="min-w-0 flex-1">${ctx.inline(option)}</span>${wrong !== null && i === q.answerIndex ? " ✓" : wrong === i ? " ✗" : ""}</button>`;
                }).join("")}
            </div>`;
    }

    function resultHtml() {
        const missed = [...new Map(result.answers.filter(a => !a.correct).map(a => [a.q.key, a.q])).values()];
        return `
            <div role="status">
                <div class="text-3xl font-extrabold text-slate-950">${result.right} right</div>
                <p class="mt-1 text-sm font-bold text-slate-700">${result.answers.length - result.right} wrong. ${result.record ? "That's your new best!" : `Your best: ${ctx.best() || 0}`}</p>
            </div>
            <button type="button" data-speed-start class="mt-4 ${start}">Go again</button>
            ${missed.length ? `
                <h4 class="mt-5 text-sm font-extrabold text-slate-950">Learn these before you go again</h4>
                <ul class="mt-2 space-y-2">${missed.map(q => `
                    <li class="rounded-lg border border-slate-200 bg-white p-3 text-sm">
                        <div class="font-bold text-slate-950">${ctx.rich(q.question.replace(/^In your head: /, ""))}</div>
                        <div class="mt-1 font-bold text-emerald-800">${ctx.inline(ctx.optionTexts(q.options)[q.answerIndex])}</div>
                        <div class="mt-1 font-medium text-slate-700">${ctx.rich(q.explanation)}</div>
                    </li>`).join("")}</ul>` : ""}`;
    }

    function render() {
        if (!root?.isConnected) return;
        root.innerHTML = run ? runningHtml() : result ? resultHtml() : introHtml();
        root.querySelectorAll("[data-speed-start]").forEach(el => { el.onclick = begin; });
        root.querySelectorAll("[data-speed-pick]").forEach(el => { el.onclick = () => answer(Number(el.getAttribute("data-speed-pick"))); });
    }

    document.addEventListener("keydown", event => {
        if (!run || !root?.isConnected || event.repeat || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return;
        const pick = "1234".indexOf(event.key);
        if (pick < 0 || pick >= run.deck[run.at].options.length) return;
        event.preventDefault();
        answer(pick);
    });

    return {
        mount(element) {
            root = element;
            render();
        },
        reset() {
            stop();
            result = null;
        }
    };
}
