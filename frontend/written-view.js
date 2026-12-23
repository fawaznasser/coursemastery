// The student's "Written" tab: shows a question, marks each part, and lists
// what was right, what was missing, and the mistakes found.
import { buildProfile, gradeQuestion, LANGUAGES, partLetter, partPoints, questionPoints, RUNNABLE } from "./grader.js?v=W3";
import { runPython, warmUp } from "./code-runner.js?v=W3";

export function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const STATUS = {
    full: { icon: "✓", word: "Full marks", tone: "border-emerald-300 bg-emerald-50 text-emerald-950" },
    partial: { icon: "½", word: "Partial marks", tone: "border-amber-300 bg-amber-50 text-amber-950" },
    missed: { icon: "✗", word: "Missed", tone: "border-rose-300 bg-rose-50 text-rose-950" }
};

const codeBlock = text => `<pre class="mt-1 overflow-x-auto rounded-lg bg-slate-900 p-3 font-mono text-xs leading-relaxed text-slate-100">${esc(text)}</pre>`;

function itemHtml(item, rich) {
    const s = STATUS[item.status];
    const label = item.type === "test" && item.label && /[()=[\]]/.test(item.label) ? `<code class="font-mono text-xs">${esc(item.label)}</code>` : rich.inline(item.label);
    return `
        <li class="rounded-lg border px-3 py-2 text-sm ${s.tone}">
            <div class="flex items-start gap-2">
                <span class="w-4 shrink-0 text-center font-extrabold" role="img" aria-label="${s.word}">${s.icon}</span>
                <div class="min-w-0 flex-1 font-bold">${label}</div>
                <span class="shrink-0 font-mono text-xs font-bold">${item.earned} / ${item.points}</span>
            </div>
            ${item.note ? `<div class="mt-1 pl-6 text-xs font-medium">${esc(item.note)}</div>` : ""}
            ${item.got !== undefined && item.expected !== undefined ? `
                <div class="mt-1 grid gap-1 pl-6 text-xs font-medium sm:grid-cols-2">
                    <div>Your code gave<pre class="overflow-x-auto whitespace-pre-wrap font-mono">${esc(item.got)}</pre></div>
                    <div>Expected<pre class="overflow-x-auto whitespace-pre-wrap font-mono">${esc(item.expected)}</pre></div>
                </div>` : ""}
            ${item.quote ? `<div class="mt-1 pl-6 text-xs font-medium">Found in your answer: “${esc(item.quote)}”</div>` : ""}
        </li>`;
}

// Used on the student page and in the admin "Try it" box.
export function resultHtml(part, result, rich) {
    const groups = part.kind === "code"
        ? [["Output", result.items.filter(i => i.type === "test")], ["Method", result.items.filter(i => i.type === "checkpoint")]]
        : [["Ideas your answer needs", result.items]];
    const solution = part.kind === "code"
        ? (part.solution ? codeBlock(part.solution) : "")
        : (part.modelAnswer ? `<div class="mt-1 text-sm font-medium leading-relaxed text-slate-700">${rich.block(part.modelAnswer)}</div>` : "");
    return `
        <div class="mt-3 space-y-3">
            <div class="text-sm font-extrabold text-slate-950">${result.earned} / ${result.possible} points${result.penalty ? ` <span class="font-bold text-rose-700">(${result.penalty} taken off for mistakes)</span>` : ""}</div>
            ${groups.filter(([, items]) => items.length).map(([title, items]) => `
                <div>
                    <div class="mb-1 text-xs font-extrabold text-slate-700">${title}</div>
                    <ul class="space-y-1.5">${items.map(i => itemHtml(i, rich)).join("")}</ul>
                </div>`).join("")}
            ${result.flaws.length ? `
                <div>
                    <div class="mb-1 text-xs font-extrabold text-rose-800">Mistakes to fix</div>
                    <ul class="space-y-1.5">${result.flaws.map(f => `
                        <li class="rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm font-medium text-rose-950">
                            ${rich.inline(f.message)}${f.penalty ? ` <span class="font-mono text-xs font-bold">−${f.penalty}</span>` : ""}
                            ${f.quote ? `<div class="mt-1 text-xs text-rose-800">You wrote: “${esc(f.quote)}”</div>` : ""}
                        </li>`).join("")}</ul>
                </div>` : ""}
            ${result.notes.map(n => `<div class="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700">${esc(n)}</div>`).join("")}
            ${solution ? `<details class="rounded-lg border border-cyan-200 bg-cyan-50/60 px-3 py-2"><summary class="cursor-pointer text-sm font-extrabold text-cyan-900">${part.kind === "code" ? "Show the best solution" : "Show the model answer"}</summary>${solution}</details>` : ""}
        </div>`;
}

// Tab indents and Enter keeps the indentation. Escape, then Tab, leaves the box.
export function wireCodeBox(area) {
    let leaving = false;
    area.addEventListener("blur", () => { leaving = false; });
    area.addEventListener("keydown", event => {
        if (event.isComposing) return;
        const { selectionStart: from, selectionEnd: to, value } = area;
        const lineStart = value.lastIndexOf("\n", from - 1) + 1;
        const insert = (text, start = from) => {
            event.preventDefault();
            area.setRangeText(text, start, to, "end");
            area.dispatchEvent(new Event("input", { bubbles: true }));
        };
        if (event.key === "Escape") { leaving = true; return; }
        if (event.key === "Tab" && !leaving && !event.ctrlKey && !event.altKey && !event.metaKey) {
            const last = to > from && value[to - 1] === "\n" ? to - 1 : to;
            const block = value.slice(lineStart, last);
            if (event.shiftKey || block.includes("\n")) {
                event.preventDefault();
                const next = block.split("\n").map(l => (event.shiftKey ? l.replace(/^ {1,4}/, "") : l && `    ${l}`)).join("\n");
                area.setRangeText(next, lineStart, last, "select");
                if (from === to) {
                    const caret = Math.max(lineStart, from - (block.length - next.length));
                    area.setSelectionRange(caret, caret);
                }
                area.dispatchEvent(new Event("input", { bubbles: true }));
            } else insert("    ");
        } else if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
            const line = value.slice(lineStart, from);
            insert(`\n${line.match(/^[ \t]*/)[0]}${/[:{]\s*$/.test(line) ? "    " : ""}`);
        }
        if (event.key !== "Shift") leaving = false;
    });
}

export function markQuestion(question, answers, grading, onStatus) {
    return gradeQuestion(question, answers, {
        profile: buildProfile(grading),
        runCode: (part, source) => runPython(part, source, onStatus)
    });
}

// ctx: { courseId, grading, rich, questions(), best(key), onMarked(question, result) }
export function createWrittenView(ctx) {
    let root = null;
    let currentKey = null;
    let busy = false;
    const results = new Map();
    const drafts = new Map();
    const storageKey = key => `cm-written:${ctx.courseId}:${key}`;

    function answersFor(q) {
        if (!drafts.has(q.key)) {
            let saved = null;
            try { saved = JSON.parse(localStorage.getItem(storageKey(q.key)) || "null"); } catch { /* start fresh */ }
            drafts.set(q.key, q.parts.map((p, i) => (typeof saved?.[i] === "string" ? saved[i] : p.starter || "")));
        }
        return drafts.get(q.key);
    }

    function saveDraft(q) {
        try { localStorage.setItem(storageKey(q.key), JSON.stringify(answersFor(q))); } catch { /* storage full or off */ }
    }

    function plain(text) {
        const line = String(text || "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/[$*`#]/g, "").replace(/\s+/g, " ").trim();
        return line.length > 70 ? `${line.slice(0, 67)}...` : line;
    }

    function partHtml(q, part, i, result) {
        const answer = answersFor(q)[i];
        const id = `written-answer-${i}`;
        const several = q.parts.length > 1;
        const isCode = part.kind === "code";
        const language = LANGUAGES[part.language] || part.language;
        return `
            <div class="rounded-lg border border-slate-200 bg-white p-3 md:p-4">
                <div class="mb-2 flex items-start gap-2">
                    ${several ? `<span class="shrink-0 font-extrabold text-indigo-800">(${partLetter(i)})</span>` : ""}
                    <div class="min-w-0 flex-1 font-bold text-slate-900">${part.prompt ? ctx.rich.block(part.prompt) : ""}</div>
                    <span class="shrink-0 rounded bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-700">${partPoints(part)} pts</span>
                </div>
                <label for="${id}" class="mb-1 block text-xs font-bold text-slate-600">Your ${isCode ? `${esc(language)} code` : "answer"}${several ? ` for part ${partLetter(i)}` : ""}</label>
                <textarea id="${id}" data-written-answer="${i}" ${isCode ? 'spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off"' : ""} rows="${isCode ? Math.min(24, Math.max(10, answer.split("\n").length + 2)) : 5}"
                    class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 ${isCode ? "overflow-x-auto font-mono leading-relaxed" : "leading-relaxed"}">${esc(answer)}</textarea>
                ${isCode ? `<p class="mt-1 text-xs font-medium text-slate-500">${RUNNABLE.has(part.language) ? "Your code runs here in the browser." : `${esc(language)} is not run on the site: the method is marked, the output is not.`} Tab indents; press Escape then Tab to leave the box.</p>` : ""}
                ${result ? resultHtml(part, result, ctx.rich) : ""}
            </div>`;
    }

    function render() {
        if (!root?.isConnected) return;
        const list = ctx.questions();
        if (!list.length) {
            root.innerHTML = `<div class="rounded-lg border border-dashed border-indigo-300 bg-white p-4 text-sm font-medium text-slate-600">There are no written questions for this chapter yet. Choose another chapter above.</div>`;
            return;
        }
        let index = list.findIndex(q => q.key === currentKey);
        if (index < 0) index = 0;
        const q = list[index];
        currentKey = q.key;
        const marked = results.get(q.key);
        const best = ctx.best(q.key);
        const tone = !marked ? "" : marked.pct >= 80 ? "border-emerald-300 bg-emerald-50 text-emerald-950" : marked.pct >= 50 ? "border-amber-300 bg-amber-50 text-amber-950" : "border-rose-300 bg-rose-50 text-rose-950";
        root.innerHTML = `
            <div class="mb-4 flex flex-col gap-2 sm:flex-row sm:items-end">
                <div class="min-w-0 flex-1">
                    <label for="writtenPick" class="mb-1 block text-xs font-bold text-slate-600">Question ${index + 1} of ${list.length}</label>
                    <select id="writtenPick" class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100">
                        ${list.map((x, i) => {
                            const b = ctx.best(x.key);
                            return `<option value="${esc(x.key)}" ${i === index ? "selected" : ""}>${i + 1}. ${esc(plain(x.prompt || x.parts[0]?.prompt))}${b === undefined ? "" : ` (best ${b}%)`}</option>`;
                        }).join("")}
                    </select>
                </div>
                <div class="flex gap-2">
                    <button type="button" data-written-go="-1" ${index === 0 ? "disabled" : ""} class="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Previous</button>
                    <button type="button" data-written-go="1" ${index === list.length - 1 ? "disabled" : ""} class="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50">Next</button>
                </div>
            </div>
            <div class="mb-3 flex flex-wrap items-center gap-2 text-xs font-bold text-slate-600">
                <span class="rounded border border-slate-300 bg-white px-2 py-0.5">${esc(q.difficulty[0].toUpperCase() + q.difficulty.slice(1))}</span>
                <span>${esc(q.chapterName)}</span>
                <span>${questionPoints(q)} points</span>
                ${best === undefined ? "" : `<span class="text-emerald-800">Best so far: ${best}%</span>`}
            </div>
            ${q.prompt ? `<div class="mb-3 text-base font-bold leading-relaxed text-slate-950">${ctx.rich.block(q.prompt)}</div>` : ""}
            <div class="space-y-3">${q.parts.map((p, i) => partHtml(q, p, i, marked?.parts[i])).join("")}</div>
            <div class="mt-4 flex flex-wrap items-center gap-3">
                <button type="button" data-written-check class="rounded-lg border border-indigo-700 bg-indigo-600 px-4 py-2 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60" ${busy ? "disabled" : ""}>${marked ? "Mark again" : "Mark my answer"}</button>
                <button type="button" data-written-clear class="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50" ${busy ? "disabled" : ""}>Start over</button>
                ${ctx.report ? `<button type="button" data-written-report class="text-xs font-bold text-slate-600 underline hover:text-slate-900">Report a problem</button>` : ""}
                <span data-written-status role="status" class="text-sm font-semibold text-slate-700"></span>
            </div>
            ${marked ? `
                <div class="mt-3 rounded-lg border px-4 py-3 ${tone}">
                    <div class="text-lg font-extrabold">${marked.earned} / ${marked.possible} points (${marked.pct}%)</div>
                    <p class="mt-1 text-xs font-medium">Marked automatically. ${q.parts.some(p => p.kind === "text") ? "Written parts are marked by key phrases, so a right idea in unusual words can be missed: compare your answer with the model answer." : "Compare your code with the best solution."}</p>
                </div>` : ""}`;

        const statusEl = root.querySelector("[data-written-status]");
        root.querySelectorAll("[data-written-answer]").forEach(area => {
            const i = Number(area.getAttribute("data-written-answer"));
            if (q.parts[i].kind === "code") {
                wireCodeBox(area);
                if (RUNNABLE.has(q.parts[i].language)) area.addEventListener("focus", warmUp, { once: true });
            }
            area.addEventListener("input", () => {
                answersFor(q)[i] = area.value;
                saveDraft(q);
            });
        });
        const reportBtn = root.querySelector("[data-written-report]");
        if (reportBtn) reportBtn.onclick = () => ctx.report(q);
        const go = key => { currentKey = key; render(); };
        root.querySelector("#writtenPick").onchange = event => go(event.target.value);
        root.querySelectorAll("[data-written-go]").forEach(btn => {
            btn.onclick = () => go(list[index + Number(btn.getAttribute("data-written-go"))].key);
        });
        root.querySelector("[data-written-clear]").onclick = () => {
            if (busy) return;
            drafts.set(q.key, q.parts.map(p => p.starter || ""));
            results.delete(q.key);
            saveDraft(q);
            render();
        };
        root.querySelector("[data-written-check]").onclick = async event => {
            if (busy) return;
            if (answersFor(q).every((a, i) => !a.trim() || a === (q.parts[i].starter || ""))) {
                statusEl.textContent = "Write an answer first.";
                return;
            }
            busy = true;
            event.currentTarget.disabled = true;
            statusEl.textContent = "Marking...";
            try {
                const result = await markQuestion(q, answersFor(q).slice(), ctx.grading, text => {
                    const el = root?.querySelector("[data-written-status]");
                    if (el) el.textContent = text;
                });
                results.set(q.key, result);
                busy = false;
                ctx.onMarked(q, result);
                render();
            } catch (err) {
                console.error("MARKING ERROR:", err);
                busy = false;
                render();
                const el = root?.querySelector("[data-written-status]");
                if (el) el.textContent = "Your answer could not be marked. Try again.";
            }
        };
    }

    return {
        mount(element) {
            root = element;
            render();
        }
    };
}
