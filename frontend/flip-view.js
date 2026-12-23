// Flip cards on a schedule: "Knew it" sends a card further away each time,
// "Didn't know it" brings it back a few cards later. Progress is one short
// text per card, "key.box.day", kept with the student's lesson checklists.
export const STEPS = [0, 1, 3, 7, 16, 35]; // days until a card comes back, by box
const SESSION = 30;
const BACK_AFTER = 3; // a missed card returns after this many others

const DAY_MS = 86_400_000;
export const dayOf = (ms = Date.now()) => Math.floor((ms - new Date(ms).getTimezoneOffset() * 60_000) / DAY_MS);

export function readStates(list) {
    const map = new Map();
    for (const text of list || []) {
        const m = /^([0-9a-z]+)\.([0-5])\.([0-9a-z]+)$/.exec(text);
        if (m) map.set(m[1], { box: Number(m[2]), due: parseInt(m[3], 36) });
    }
    return map;
}

export const writeStates = map => [...map].map(([key, s]) => `${key}.${s.box}.${s.due.toString(36)}`);

export function nextState(state, knew, today) {
    if (!knew) return { box: 0, due: today };
    const box = Math.min(STEPS.length - 1, (state?.box || 0) + 1);
    return { box, due: today + STEPS[box] };
}

// Cards due today first (longest overdue first), then new ones.
export function pickSession(cards, stateOf, today, limit = SESSION) {
    const due = cards.filter(c => stateOf(c) && stateOf(c).due <= today).sort((a, b) => stateOf(a).due - stateOf(b).due);
    const fresh = cards.filter(c => !stateOf(c));
    return [...due, ...fresh].slice(0, limit);
}

export function summary(cards, stateOf, today) {
    const s = { due: 0, fresh: 0, later: 0, known: 0, next: null };
    for (const card of cards) {
        const state = stateOf(card);
        if (!state) s.fresh += 1;
        else if (state.due <= today) s.due += 1;
        else {
            s.later += 1;
            if (s.next === null || state.due < s.next) s.next = state.due;
        }
        if (state?.box >= 3) s.known += 1;
    }
    return s;
}

const inDays = n => (n <= 1 ? "tomorrow" : `in ${n} days`);
const typing = el => Boolean(el?.closest?.("input, textarea, select, button, a, summary, [contenteditable]"));

// ctx: { esc, rich(text), cards(), load(chapterId) -> list, save(chapterId, list),
//        onGrade(card, knew), report(card) }
// A card is { key, chapterId, chapterName, front, back }.
export function createFlipView(ctx) {
    let root = null;
    let mode = "study";
    let queue = null;
    let extra = false; // practice that doesn't move the schedule forward
    let shown = false;
    let index = 0;
    let done = { knew: 0, missed: 0 };
    const states = new Map();

    const chapterStates = id => {
        if (!states.has(id)) states.set(id, readStates(ctx.load(id)));
        return states.get(id);
    };
    const stateOf = card => chapterStates(card.chapterId).get(card.key);

    function begin(all = false) {
        const cards = ctx.cards();
        extra = all;
        queue = all ? cards.slice().sort(() => Math.random() - 0.5).slice(0, SESSION) : pickSession(cards, stateOf, dayOf());
        done = { knew: 0, missed: 0 };
        shown = false;
    }

    function grade(knew) {
        const card = queue.shift();
        const map = chapterStates(card.chapterId);
        const old = map.get(card.key);
        if (!knew || !extra) {
            map.set(card.key, nextState(old, knew, dayOf()));
            ctx.save(card.chapterId, writeStates(map));
        }
        ctx.onGrade?.(card, knew);
        if (knew) done.knew += 1;
        else {
            done.missed += 1;
            queue.splice(Math.min(BACK_AFTER, queue.length), 0, card);
        }
        shown = false;
        render(true);
    }

    const button = (attrs, label, tone) => `<button type="button" ${attrs} class="rounded-lg border px-4 py-3 text-sm font-bold ${tone}">${label}</button>`;
    const quiet = "border-violet-300 bg-white text-violet-900 hover:bg-violet-50";
    const strong = "border-violet-700 bg-violet-600 text-white hover:bg-violet-700";

    function cardHtml(card, open) {
        return `
            <div class="mb-2 text-xs font-bold text-violet-800">${ctx.esc(card.chapterName)}</div>
            <div data-flip-face tabindex="-1" class="rounded-2xl border border-violet-200 bg-white p-5 text-center shadow-sm outline-none md:p-8">
                <div class="text-xl font-extrabold text-slate-950">${ctx.rich(card.front)}</div>
                ${open ? `<div class="mt-5 border-t border-violet-200 pt-5 text-lg font-medium text-slate-800">${ctx.rich(card.back)}</div>` : ""}
            </div>`;
    }

    function studyHtml(cards) {
        const today = dayOf();
        const s = summary(cards, stateOf, today);
        const counts = `<p class="mb-3 text-sm font-bold text-slate-700">${s.due} to repeat today, ${s.fresh} new, ${s.later} coming back later</p>`;
        if (queue.length) {
            const card = queue[0];
            return `${counts}${cardHtml(card, shown)}
                <div class="mt-4 grid gap-3 ${shown ? "grid-cols-2" : ""}">
                    ${shown ? button('data-flip-grade="0"', "Didn't know it", "border-rose-300 bg-white text-rose-800 hover:bg-rose-50") + button('data-flip-grade="1"', "Knew it", "border-emerald-700 bg-emerald-600 text-white hover:bg-emerald-700")
                        : button("data-flip-show", "Show answer", strong)}
                </div>
                <p class="mt-3 text-xs font-medium text-slate-600">${shown ? "Be honest: a card you miss comes back in a moment." : "Say the answer out loud first, then check."} ${queue.length} left in this round.<span class="hidden md:inline"> Keys: Space to show, 1 didn't know it, 2 knew it.</span></p>`;
        }
        const more = s.due + s.fresh;
        return `${counts}
            <div class="rounded-2xl border border-emerald-300 bg-emerald-50 p-6">
                <h4 class="text-lg font-extrabold text-emerald-950">${done.knew + done.missed ? "Round done" : "Nothing to repeat today"}</h4>
                <p class="mt-1 text-sm font-medium text-slate-800">${done.knew ? `You knew ${done.knew}${done.missed ? ` and missed ${done.missed} along the way` : ", with no misses"}. ` : ""}${more ? `${more} more ${more === 1 ? "card is" : "cards are"} waiting.` : s.next !== null ? `The next cards come back ${inDays(s.next - today)}.` : ""}</p>
                <div class="mt-4 flex flex-wrap gap-3">
                    ${more ? button("data-flip-next-round", `Next ${Math.min(SESSION, more)}`, strong) : ""}
                    ${button("data-flip-extra", "Extra practice", quiet)}
                </div>
                <p class="mt-3 text-xs font-medium text-slate-700">Each time you know a card it waits longer: 1 day, 3 days, 1 week, 2 weeks, 5 weeks. Extra practice only counts the cards you miss.</p>
            </div>`;
    }

    function browseHtml(cards) {
        index = (index + cards.length) % cards.length;
        return `
            <p class="mb-3 text-sm font-bold text-slate-700">Card ${index + 1} of ${cards.length}</p>
            ${cardHtml(cards[index], shown)}
            <div class="mt-4 grid grid-cols-3 gap-3">
                ${button('data-flip-move="-1"', "Previous", quiet)}
                ${button("data-flip-show", shown ? "Hide" : "Show", strong)}
                ${button('data-flip-move="1"', "Next", quiet)}
            </div>`;
    }

    function render(focus = false) {
        if (!root?.isConnected) return;
        const cards = ctx.cards();
        if (!cards.length) {
            root.innerHTML = `<div class="rounded-lg border border-dashed border-violet-300 bg-white p-4 text-sm font-medium text-slate-600">There are no flip cards here yet.</div>`;
            return;
        }
        if (!queue) begin();
        root.innerHTML = `
            <div class="mb-3 flex gap-2" role="group" aria-label="How to use the cards">
                ${["study", "browse"].map(m => `<button type="button" data-flip-mode="${m}" aria-pressed="${mode === m}" class="rounded-lg border px-3 py-1.5 text-xs font-bold ${mode === m ? "border-violet-700 bg-violet-600 text-white" : quiet}">${m === "study" ? "Study" : "Browse all"}</button>`).join("")}
            </div>
            ${mode === "study" ? studyHtml(cards) : browseHtml(cards)}
            ${ctx.report && (mode === "browse" || queue.length) ? `<button type="button" data-flip-report class="mt-4 text-xs font-bold text-slate-600 underline hover:text-slate-900">Report a problem with this card</button>` : ""}`;
        const on = (name, run) => root.querySelectorAll(`[data-flip-${name}]`).forEach(el => { el.onclick = () => run(el.getAttribute(`data-flip-${name}`)); });
        on("report", () => ctx.report(mode === "browse" ? cards[index] : queue[0]));
        on("mode", m => { mode = m; shown = false; render(); });
        on("show", () => { shown = !shown; render(true); });
        on("grade", v => grade(v === "1"));
        on("move", v => { index += Number(v); shown = false; render(true); });
        on("next-round", () => { begin(); render(true); });
        on("extra", () => { begin(true); render(true); });
        if (focus) root.querySelector("[data-flip-face]")?.focus({ preventScroll: true });
    }

    document.addEventListener("keydown", event => {
        if (!root?.isConnected || event.repeat || event.ctrlKey || event.metaKey || event.altKey || typing(event.target)) return;
        const press = selector => {
            const el = root.querySelector(selector);
            if (el) { event.preventDefault(); el.click(); }
        };
        if (event.key === " ") press("[data-flip-show]");
        else if (event.key === "1") press('[data-flip-grade="0"]');
        else if (event.key === "2") press('[data-flip-grade="1"]');
        else if (event.key === "ArrowLeft") press('[data-flip-move="-1"]');
        else if (event.key === "ArrowRight") press('[data-flip-move="1"]');
    });

    return {
        mount(element) {
            root = element;
            render();
        },
        // Another chapter was chosen.
        reset() {
            queue = null;
            index = 0;
            shown = false;
        }
    };
}
