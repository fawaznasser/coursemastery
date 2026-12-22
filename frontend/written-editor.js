// Admin editor for one written/coding question. The page gives it a question
// (or null for a new one) and gets back clean questions to save.
import { buildProfile, checkQuestion, LANGUAGES, partLetter, questionPoints, RUNNABLE } from "./grader.js?v=W1";
import { esc, markQuestion, resultHtml, wireCodeBox } from "./written-view.js?v=W1";

const newIdea = () => ({ label: "", points: 1, accept: "", partial: "" });
const newFlaw = () => ({ message: "", match: "", penalty: 0 });
const newTest = () => ({ name: "", call: "", stdin: "", expected: "", points: 1, maxSteps: 0 });
const newCheckpoint = () => ({ label: "", rules: "", hint: "", points: 1 });
const newPart = kind => (kind === "code"
    ? { kind, prompt: "", language: "python", starter: "", solution: "", tests: [newTest()], checkpoints: [newCheckpoint()], flaws: [] }
    : { kind, prompt: "", ordered: false, ideas: [newIdea()], flaws: [], modelAnswer: "" });
const MAKERS = { ideas: newIdea, flaws: newFlaw, tests: newTest, checkpoints: newCheckpoint };

const str = v => (Array.isArray(v) ? v.join("\n") : v === undefined || v === null ? "" : String(v));
const number = (v, fallback) => (v === "" || v === null || v === undefined || !Number.isFinite(Number(v)) ? fallback : Math.max(0, Number(v)));

// Fills in anything missing, so pasted JSON can leave out empty fields.
export function completeQuestion(raw) {
    const rows = (list, make) => (Array.isArray(list) ? list : []).map(row => {
        const base = make();
        for (const key of Object.keys(base)) {
            base[key] = typeof base[key] === "number" ? number(row?.[key], base[key]) : str(row?.[key]);
        }
        return base;
    });
    return {
        id: str(raw?.id).trim() || crypto.randomUUID(),
        prompt: str(raw?.prompt),
        difficulty: ["easy", "medium", "hard"].includes(raw?.difficulty) ? raw.difficulty : "medium",
        parts: (Array.isArray(raw?.parts) && raw.parts.length ? raw.parts : [newPart("text")]).map(p => {
            const flaws = rows(p?.flaws, newFlaw);
            if (p?.kind === "code") {
                return {
                    kind: "code", prompt: str(p.prompt), language: LANGUAGES[p.language] ? p.language : "python",
                    starter: str(p.starter), solution: str(p.solution),
                    tests: rows(p.tests, newTest), checkpoints: rows(p.checkpoints, newCheckpoint), flaws
                };
            }
            return { kind: "text", prompt: str(p?.prompt), ordered: p?.ordered === true, ideas: rows(p?.ideas, newIdea), flaws, modelAnswer: str(p?.modelAnswer) };
        })
    };
}

const INPUT = "field w-full rounded border border-slate-200 px-2 py-1.5 text-xs text-slate-900";
const LABEL = "mb-1 block text-xs font-bold text-slate-700";
const SMALL_BTN = "rounded border border-slate-300 bg-white px-2 py-1 text-xs font-bold text-slate-700 hover:bg-slate-50";
const REMOVE_BTN = "rounded border border-rose-300 bg-white px-2 py-1 text-xs font-bold text-rose-700 hover:bg-rose-50";

const PHRASE_HELP = `
    <p>One phrase per line. Any one line is enough. The words must appear in this order, with a few other words allowed between them. Word endings and small typos are forgiven, and "does not ..." is not counted as "does ...".</p>
    <table class="mt-2 w-full"><tbody>
        ${[
            ["water moves low high", "these words, in this order"],
            ["water|solvent moves|flows", "either word"],
            ["carbon_dioxide|co2", "words joined by _ must be side by side"],
            ["diffus*", "any word starting with diffus"],
            ["low ... high", "any distance apart"],
            ["supply & demand", "both, in any order"],
            ["\"adsorption\"", "this exact spelling"],
            ["#12.5~0.1", "a number, give or take 0.1"]
        ].map(([a, b]) => `<tr><td class="py-0.5 pr-3 font-mono">${esc(a)}</td><td>${b}</td></tr>`).join("")}
    </tbody></table>`;

const RULE_HELP = `
    <p>One rule per line. Any one line is enough; join rules with && when all are needed. Comments and text in quotes are ignored.</p>
    <table class="mt-2 w-full"><tbody>
        ${[
            ["uses while", "also: for, loop, nested loop, recursion, if, dict, set, comprehension, class, try, slice"],
            ["calls sorted", "calls that function or method"],
            ["defines binary_search", "defines that function or class"],
            ["order: while mid return", "these pieces of code, in this order"],
            ["regex: //\\s*2", "a regular expression"],
            ["not calls sort", "the opposite of any rule"],
            ["uses while && not calls index", "all of them"]
        ].map(([a, b]) => `<tr><td class="py-0.5 pr-3 font-mono">${esc(a)}</td><td>${esc(b)}</td></tr>`).join("")}
    </tbody></table>`;

const help = (title, body) => `<details class="rounded border border-indigo-200 bg-white p-2 text-xs font-medium text-slate-700"><summary class="cursor-pointer font-bold text-indigo-900">${title}</summary><div class="mt-2 overflow-x-auto">${body}</div></details>`;

// question: null for a new one. grading() and rich() give the current course settings and text renderer.
export function createWrittenEditor({ question, grading, rich, onSave, onCancel }) {
    const element = document.createElement("div");
    element.className = "mb-2 rounded-lg border border-indigo-200 bg-indigo-50/70 p-3";
    const isNew = !question;
    let draft = completeQuestion(question || {});
    let trial = [];
    let trialResult = null;
    let problems = [];
    let warnings = [];
    let busy = false;

    const at = path => path.split(".").reduce((o, k) => o?.[k], draft);
    const setAt = (path, value) => {
        const keys = path.split(".");
        const last = keys.pop();
        keys.reduce((o, k) => o[k], draft)[last] = value;
    };

    let ids = 0;
    function box(path, label, { rows = 0, mono = false, code = false, placeholder = "", type = "text", step = "" } = {}) {
        const id = `we-${draft.id}-${ids += 1}`;
        const value = at(path);
        const attrs = `id="${id}" data-path="${path}" placeholder="${esc(placeholder)}"`;
        return `<div class="min-w-0">
            <label for="${id}" class="${LABEL}">${label}</label>
            ${rows
                ? `<textarea ${attrs} rows="${rows}" ${code ? 'data-code spellcheck="false" wrap="off"' : ""} class="${INPUT} ${mono || code ? "font-mono" : ""}">${esc(value)}</textarea>`
                : `<input ${attrs} type="${type}" ${type === "number" ? `min="0" step="${step || "any"}"` : ""} value="${esc(value)}" class="${INPUT} ${mono ? "font-mono" : ""}" />`}
        </div>`;
    }

    const removeRow = (path, name) => `<button type="button" data-remove="${path}" class="${REMOVE_BTN}">Remove ${name}</button>`;
    const addRow = (path, name) => `<button type="button" data-add="${path}" class="${SMALL_BTN}">Add ${name}</button>`;
    const card = inner => `<div class="space-y-2 rounded border border-slate-200 bg-white p-2">${inner}</div>`;
    const heading = (text, hint) => `<div><div class="text-xs font-extrabold text-indigo-950">${text}</div>${hint ? `<p class="text-xs font-medium text-slate-600">${hint}</p>` : ""}</div>`;

    function flawsHtml(part, p) {
        const isCode = part.kind === "code";
        return `
            ${heading("Common mistakes", "Listed for the student when found. Points off can stay 0.")}
            ${part.flaws.map((_, i) => card(`
                <div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_6rem]">
                    ${box(`${p}.flaws.${i}.message`, "What to tell the student", { placeholder: isCode ? "This checks every element, so it is not a binary search." : "It is water that moves in osmosis, not the solute." })}
                    ${box(`${p}.flaws.${i}.penalty`, "Points off", { type: "number" })}
                </div>
                ${box(`${p}.flaws.${i}.match`, isCode ? "Rules that show the mistake" : "Phrases that show the mistake", { rows: 2, mono: true })}
                ${removeRow(`${p}.flaws.${i}`, "mistake")}`)).join("")}
            ${addRow(`${p}.flaws`, "mistake")}`;
    }

    function textPartHtml(part, p) {
        return `
            ${heading("Key ideas", "What a full answer must say. Each idea is marked on its own, so partial answers earn partial marks.")}
            ${part.ideas.map((_, i) => card(`
                <div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_6rem]">
                    ${box(`${p}.ideas.${i}.label`, "Idea (shown to the student after marking)", { placeholder: "Water moves toward the side with more solute" })}
                    ${box(`${p}.ideas.${i}.points`, "Points", { type: "number" })}
                </div>
                <div class="grid gap-2 sm:grid-cols-2">
                    ${box(`${p}.ideas.${i}.accept`, "Phrases for full marks", { rows: 3, mono: true, placeholder: "water moves low high solute" })}
                    ${box(`${p}.ideas.${i}.partial`, "Phrases for half marks (optional)", { rows: 3, mono: true })}
                </div>
                ${part.ideas.length > 1 ? removeRow(`${p}.ideas.${i}`, "idea") : ""}`)).join("")}
            <div class="flex flex-wrap items-center gap-3">
                ${addRow(`${p}.ideas`, "idea")}
                <label class="flex items-center gap-2 text-xs font-bold text-slate-700"><input type="checkbox" data-path="${p}.ordered" class="h-4 w-4" ${part.ordered ? "checked" : ""} /> The ideas are steps and must come in this order</label>
            </div>
            ${help("How to write phrases", PHRASE_HELP)}
            ${flawsHtml(part, p)}
            ${box(`${p}.modelAnswer`, "Model answer (Markdown and $LaTeX$ allowed)", { rows: 4 })}`;
    }

    function codePartHtml(part, p) {
        const runs = RUNNABLE.has(part.language);
        return `
            <div class="sm:w-56">
                <label class="${LABEL}" for="we-lang-${p}">Language</label>
                <select id="we-lang-${p}" data-path="${p}.language" data-rerender class="${INPUT}">
                    ${Object.entries(LANGUAGES).map(([k, v]) => `<option value="${k}" ${part.language === k ? "selected" : ""}>${v}</option>`).join("")}
                </select>
            </div>
            <div class="grid gap-2 lg:grid-cols-2">
                ${box(`${p}.starter`, "Starting code given to the student (optional)", { rows: 8, code: true })}
                ${box(`${p}.solution`, "Best solution (shown after marking)", { rows: 8, code: true })}
            </div>
            ${heading("Output tests", runs ? "Fill in a function call and its result, or leave the call empty and give typed input and printed output." : `${LANGUAGES[part.language]} is not run on the site, so these are not marked. Use method checks.`)}
            ${part.tests.map((_, i) => card(`
                <div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_6rem_9rem]">
                    ${box(`${p}.tests.${i}.name`, "Name (optional)", { placeholder: "Empty list" })}
                    ${box(`${p}.tests.${i}.points`, "Points", { type: "number" })}
                    ${box(`${p}.tests.${i}.maxSteps`, "Step limit (0 = none)", { type: "number", step: "1" })}
                </div>
                <div class="grid gap-2 sm:grid-cols-3">
                    ${box(`${p}.tests.${i}.call`, "Function call", { rows: 2, code: true, placeholder: "binary_search([1, 3, 5], 3)" })}
                    ${box(`${p}.tests.${i}.stdin`, "Typed input (if no call)", { rows: 2, code: true })}
                    ${box(`${p}.tests.${i}.expected`, "Expected result", { rows: 2, code: true, placeholder: "1" })}
                </div>
                ${removeRow(`${p}.tests.${i}`, "test")}`)).join("")}
            ${addRow(`${p}.tests`, "test")}
            ${heading("Method checks", "How the problem must be solved. A right output with the wrong method loses these points.")}
            ${part.checkpoints.map((_, i) => card(`
                <div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_6rem]">
                    ${box(`${p}.checkpoints.${i}.label`, "Checkpoint (shown to the student after marking)", { placeholder: "Cuts the search range in half each time" })}
                    ${box(`${p}.checkpoints.${i}.points`, "Points", { type: "number" })}
                </div>
                <div class="grid gap-2 sm:grid-cols-2">
                    ${box(`${p}.checkpoints.${i}.rules`, "Rules", { rows: 2, mono: true, placeholder: "uses while && regex: //\\s*2" })}
                    ${box(`${p}.checkpoints.${i}.hint`, "Advice if missed (optional)", { rows: 2 })}
                </div>
                ${removeRow(`${p}.checkpoints.${i}`, "check")}`)).join("")}
            ${addRow(`${p}.checkpoints`, "check")}
            ${help("How to write rules", RULE_HELP)}
            ${flawsHtml(part, p)}`;
    }

    function render() {
        ids = 0;
        const richText = rich();
        element.innerHTML = `
            <div class="space-y-3">
                <div class="text-sm font-extrabold text-indigo-950">${isNew ? "New written question" : "Edit written question"} <span data-total class="font-bold text-indigo-800">(${questionPoints(draft)} points)</span></div>
                ${box("prompt", "Question (Markdown, $LaTeX$ and images allowed)", { rows: 3 })}
                <div class="sm:w-40">
                    <label class="${LABEL}" for="we-difficulty">Difficulty</label>
                    <select id="we-difficulty" data-path="difficulty" class="${INPUT}">${["easy", "medium", "hard"].map(d => `<option value="${d}" ${draft.difficulty === d ? "selected" : ""}>${d[0].toUpperCase()}${d.slice(1)}</option>`).join("")}</select>
                </div>
                ${draft.parts.map((part, i) => `
                    <fieldset class="space-y-2 rounded-lg border border-indigo-300 bg-indigo-50 p-3">
                        <legend class="px-1 text-xs font-extrabold text-indigo-950">Part ${partLetter(i)}: ${part.kind === "code" ? "code" : "written answer"}</legend>
                        ${box(`parts.${i}.prompt`, draft.parts.length > 1 ? "What this part asks" : "What this part asks (optional with one part)", { rows: 2 })}
                        ${part.kind === "code" ? codePartHtml(part, `parts.${i}`) : textPartHtml(part, `parts.${i}`)}
                        ${draft.parts.length > 1 ? removeRow(`parts.${i}`, `part ${partLetter(i)}`) : ""}
                    </fieldset>`).join("")}
                <div class="flex flex-wrap gap-2">
                    <button type="button" data-add-part="text" class="${SMALL_BTN}">Add written part</button>
                    <button type="button" data-add-part="code" class="${SMALL_BTN}">Add code part</button>
                </div>
                <details class="rounded-lg border border-slate-300 bg-white p-3" data-try ${trialResult || trial.length ? "open" : ""}>
                    <summary class="cursor-pointer text-xs font-extrabold text-slate-900">Try it as a student</summary>
                    <div class="mt-2 space-y-3">
                        ${draft.parts.map((part, i) => `
                            <div>
                                <label class="${LABEL}" for="we-try-${i}">Answer for part ${partLetter(i)}</label>
                                <textarea id="we-try-${i}" data-trial="${i}" rows="5" ${part.kind === "code" ? 'data-code spellcheck="false" wrap="off"' : ""} class="${INPUT} ${part.kind === "code" ? "font-mono" : ""}">${esc(trial[i] ?? "")}</textarea>
                                ${trialResult?.parts[i] ? resultHtml(part, trialResult.parts[i], richText) : ""}
                            </div>`).join("")}
                        <div class="flex flex-wrap items-center gap-2">
                            <button type="button" data-mark class="rounded border border-indigo-700 bg-indigo-600 px-2 py-1 text-xs font-bold text-white hover:bg-indigo-700">Mark this answer</button>
                            <button type="button" data-fill class="${SMALL_BTN}">Fill in the model answers</button>
                        </div>
                    </div>
                </details>
                <details class="rounded-lg border border-slate-300 bg-white p-3">
                    <summary class="cursor-pointer text-xs font-extrabold text-slate-900">Copy or paste as JSON</summary>
                    <div class="mt-2 space-y-2">
                        <label class="${LABEL}" for="we-json">One question, or a list of questions to add them all at once</label>
                        <textarea id="we-json" rows="6" spellcheck="false" class="${INPUT} font-mono"></textarea>
                        <div class="flex flex-wrap gap-2">
                            <button type="button" data-json-out class="${SMALL_BTN}">Show this question</button>
                            <button type="button" data-json-in class="${SMALL_BTN}">Use the pasted JSON</button>
                        </div>
                    </div>
                </details>
                <div role="alert">
                    ${problems.length ? `<ul class="list-disc space-y-1 rounded border border-rose-300 bg-rose-50 p-3 pl-7 text-xs font-bold text-rose-900">${problems.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
                    ${warnings.length ? `<ul class="list-disc space-y-1 rounded border border-amber-300 bg-amber-50 p-3 pl-7 text-xs font-bold text-amber-950">${warnings.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
                </div>
                <div class="flex flex-wrap items-center gap-2">
                    <button type="button" data-save class="rounded border border-indigo-700 bg-indigo-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-indigo-700 disabled:opacity-60">${warnings.length ? "Save anyway" : isNew ? "Save question" : "Update question"}</button>
                    <button type="button" data-cancel class="${SMALL_BTN}">Cancel</button>
                    <span data-editor-status role="status" class="text-xs font-bold text-slate-700"></span>
                </div>
            </div>`;
        wire();
    }

    const say = text => {
        const el = element.querySelector("[data-editor-status]");
        if (el) el.textContent = text;
    };

    // Marks the model answers with the question's own key: anything short of
    // full marks means the key would be unfair to a perfect student.
    async function checkKey(q) {
        const answers = q.parts.map(p => (p.kind === "code" ? p.solution : p.modelAnswer));
        const result = await markQuestion(q, answers, grading(), say);
        return result.parts.flatMap((part, i) => {
            const where = q.parts.length > 1 ? `Part ${partLetter(i)}: ` : "";
            const name = q.parts[i].kind === "code" ? "the best solution" : "the model answer";
            return [
                ...part.items.filter(x => x.status !== "full").map(x => `${where}${name} does not earn full marks for "${x.label}".${x.note ? ` ${x.note}` : ""}`),
                ...part.flaws.map(f => `${where}${name} is flagged with the mistake "${f.message}".`)
            ];
        });
    }

    async function save(list) {
        if (busy) return;
        const profile = buildProfile(grading());
        problems = list.flatMap((q, i) => checkQuestion(q, profile).map(x => (list.length > 1 ? `Question ${i + 1}: ${x}` : x)));
        if (problems.length) { warnings = []; render(); return; }
        busy = true;
        element.querySelector("[data-save]").disabled = true;
        try {
            if (!warnings.length) {
                say("Checking the answer key...");
                const found = [];
                for (const [i, q] of list.entries()) found.push(...(await checkKey(q)).map(x => (list.length > 1 ? `Question ${i + 1}: ${x}` : x)));
                if (found.length) {
                    warnings = found;
                    pendingList = list;
                    render();
                    return;
                }
            }
            say("Saving...");
            await onSave(list);
        } catch (err) {
            console.error("WRITTEN QUESTION SAVE ERROR:", err);
            problems = [`Not saved: ${String(err?.message || err)}`];
            render();
        } finally {
            busy = false;
            const button = element.querySelector("[data-save]");
            if (button) button.disabled = false;
        }
    }
    let pendingList = null;

    const edited = () => {
        const total = element.querySelector("[data-total]");
        if (total) total.textContent = `(${questionPoints(draft)} points)`;
        if (warnings.length) {
            warnings = [];
            pendingList = null;
            element.querySelector("[role=alert]").innerHTML = "";
            element.querySelector("[data-save]").textContent = isNew ? "Save question" : "Update question";
        }
    };

    function wire() {
        element.querySelectorAll("[data-code]").forEach(wireCodeBox);
        element.querySelectorAll("[data-path]").forEach(el => {
            const path = el.getAttribute("data-path");
            const update = () => {
                setAt(path, el.type === "checkbox" ? el.checked : el.type === "number" ? number(el.value, 0) : el.value);
                edited();
                if (el.hasAttribute("data-rerender")) render();
            };
            el.addEventListener(el.type === "checkbox" || el.tagName === "SELECT" ? "change" : "input", update);
        });
        element.querySelectorAll("[data-trial]").forEach(el => {
            el.addEventListener("input", () => { trial[Number(el.getAttribute("data-trial"))] = el.value; });
        });
        element.querySelectorAll("[data-add]").forEach(btn => {
            btn.onclick = () => {
                const path = btn.getAttribute("data-add");
                at(path).push(MAKERS[path.split(".").pop()]());
                edited();
                render();
            };
        });
        element.querySelectorAll("[data-remove]").forEach(btn => {
            btn.onclick = () => {
                const keys = btn.getAttribute("data-remove").split(".");
                const index = Number(keys.pop());
                at(keys.join(".")).splice(index, 1);
                if (keys.length === 1) { trial.splice(index, 1); trialResult = null; }
                edited();
                render();
            };
        });
        element.querySelectorAll("[data-add-part]").forEach(btn => {
            btn.onclick = () => {
                draft.parts.push(newPart(btn.getAttribute("data-add-part")));
                trialResult = null;
                edited();
                render();
            };
        });
        element.querySelector("[data-fill]").onclick = () => {
            trial = draft.parts.map(p => (p.kind === "code" ? p.solution : p.modelAnswer));
            trialResult = null;
            render();
        };
        element.querySelector("[data-mark]").onclick = async () => {
            if (busy) return;
            busy = true;
            try {
                say("Marking...");
                trialResult = await markQuestion(draft, draft.parts.map((_, i) => trial[i] || ""), grading(), say);
            } catch (err) {
                console.error("TRY IT ERROR:", err);
            } finally {
                busy = false;
                if (!trial.length) trial = draft.parts.map(() => "");
                render();
            }
        };
        const json = element.querySelector("#we-json");
        element.querySelector("[data-json-out]").onclick = () => { json.value = JSON.stringify(draft, null, 2); };
        element.querySelector("[data-json-in]").onclick = () => {
            let raw;
            try {
                raw = JSON.parse(json.value);
            } catch (err) {
                say(`That is not valid JSON: ${err.message}`);
                return;
            }
            warnings = [];
            if (Array.isArray(raw)) {
                if (raw.length) save(raw.map(completeQuestion));
                else say("The list is empty.");
                return;
            }
            draft = { ...completeQuestion(raw), id: draft.id };
            problems = [];
            trialResult = null;
            render();
        };
        element.querySelector("[data-save]").onclick = () => save(pendingList || [draft]);
        element.querySelector("[data-cancel]").onclick = onCancel;
    }

    // The editor sits inside the course form: Enter must not save the course.
    element.addEventListener("keydown", event => {
        if (event.key === "Enter" && event.target.tagName === "INPUT") event.preventDefault();
    });
    render();
    return element;
}
