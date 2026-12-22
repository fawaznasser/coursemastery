// Admin: which courses to master first, which base chapters each chapter
// builds on, and which chapters are timed exams.
const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const field = "field rounded border border-slate-300 bg-white px-2 py-1.5 text-xs font-medium text-slate-900";

// ctx: { course, courses, save(plan) }
export function mountPlanEditor(root, ctx) {
    const { course, courses } = ctx;
    const plan = JSON.parse(JSON.stringify({ courses: [], chapters: {}, mocks: {}, ...(course.plan || {}) }));
    const others = courses.filter(c => c.id !== course.id);
    const chapters = course.chapters || [];
    let open = false;

    const courseName = id => courses.find(c => c.id === id)?.name || `${id} (missing)`;
    const chapterName = (courseId, id) => courses.find(c => c.id === courseId)?.chapters?.find(ch => String(ch.id) === id)?.name || `${id} (missing)`;
    const chip = (label, data) => `<span class="inline-flex items-center gap-1 rounded border border-sky-300 bg-white px-2 py-1 text-xs font-bold text-slate-800">${esc(label)}<button type="button" ${data} class="px-1 font-extrabold text-rose-700" aria-label="Remove ${esc(label)}">×</button></span>`;

    // Chapters that can be linked: those of the recommended courses first, then this course's own.
    const linkOptions = own => [...plan.courses.map(id => courses.find(c => c.id === id)).filter(Boolean), course].map(c => `
        <optgroup label="${esc(c.name)}">${(c.chapters || []).filter(ch => c.id !== course.id || String(ch.id) !== own).map(ch => `<option value="${esc(JSON.stringify([c.id, String(ch.id)]))}">${esc(ch.name)}</option>`).join("")}</optgroup>`).join("");

    function mockHtml(ch) {
        const mock = plan.mocks[ch.id];
        const written = Array.isArray(ch.written) ? ch.written : [];
        if (!mock || !written.length) return "";
        return `
            <div class="mt-2 space-y-2 border-l-2 border-indigo-200 pl-3">
                ${written.map((q, i) => {
                    const problem = mock.problems?.[q.id] || {};
                    return `
                    <div class="text-xs font-medium text-slate-700">
                        <div class="font-bold">Problem ${i + 1}: ${esc(String(q.prompt).slice(0, 60))}...</div>
                        <div class="mt-1 flex flex-wrap items-center gap-2">
                            <label>Points <input type="number" min="1" max="1000" value="${problem.points ?? 20}" data-points="${esc(JSON.stringify([ch.id, q.id]))}" class="${field} w-20" /></label>
                            ${(problem.chapters || []).map(id => chip(chapterName(course.id, id), `data-drop-review="${esc(JSON.stringify([ch.id, q.id, id]))}"`)).join("")}
                            <select data-add-review="${esc(JSON.stringify([ch.id, q.id]))}" class="${field}" aria-label="Chapter to review for problem ${i + 1}">
                                <option value="">Add a chapter to review</option>
                                ${chapters.filter(c => !plan.mocks[c.id]).map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}
                            </select>
                        </div>
                    </div>`;
                }).join("")}
            </div>`;
    }

    function render() {
        root.innerHTML = `
            <details ${open ? "open" : ""} class="rounded-lg border border-sky-200 bg-sky-50 p-3">
                <summary class="cursor-pointer text-sm font-extrabold text-sky-950">Study plan: what to master first, and timed exams</summary>
                <div class="mt-3">
                    <div class="text-xs font-bold text-slate-800">Recommended first</div>
                    <div class="mt-1 flex flex-wrap items-center gap-2">
                        ${plan.courses.map(id => chip(courseName(id), `data-drop-course="${esc(id)}"`)).join("")}
                        <select data-add-course class="${field}" aria-label="Add a recommended course">
                            <option value="">Add a course</option>
                            ${others.filter(c => !plan.courses.includes(c.id)).map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}
                        </select>
                    </div>
                </div>
                <div class="mt-4 text-xs font-bold text-slate-800">Chapters</div>
                <p class="text-xs font-medium text-slate-600">Link the base chapters each one builds on. Fill in minutes only to turn a chapter's written questions into a timed exam.</p>
                <div class="mt-2 space-y-2">
                    ${chapters.map(ch => `
                        <div class="rounded border border-slate-200 bg-white p-2">
                            <div class="flex flex-wrap items-center justify-between gap-2">
                                <span class="text-xs font-extrabold text-slate-900">${esc(ch.name)}</span>
                                <label class="text-xs font-medium text-slate-700">Timed exam minutes <input type="number" min="1" max="600" value="${plan.mocks[ch.id]?.minutes ?? ""}" data-minutes="${esc(ch.id)}" class="${field} w-20" /></label>
                            </div>
                            <div class="mt-2 flex flex-wrap items-center gap-2">
                                ${(plan.chapters[ch.id] || []).map((link, i) => chip(`${courseName(link.courseId)}: ${chapterName(link.courseId, link.chapterId)}`, `data-drop-link="${esc(JSON.stringify([ch.id, i]))}"`)).join("")}
                                <select data-add-link="${esc(ch.id)}" class="${field} max-w-full" aria-label="Add a base chapter for ${esc(ch.name)}"><option value="">Add a base chapter</option>${linkOptions(String(ch.id))}</select>
                            </div>
                            ${mockHtml(ch)}
                        </div>`).join("") || `<div class="text-xs font-medium text-slate-600">Add chapters to the course first.</div>`}
                </div>
                <div class="mt-3 flex flex-wrap items-center gap-3">
                    <button type="button" data-save-plan class="rounded-lg border border-sky-700 bg-sky-700 px-3 py-2 text-xs font-bold text-white hover:bg-sky-800">Save study plan</button>
                    <span data-plan-status role="status" class="text-xs font-bold text-slate-700"></span>
                </div>
            </details>`;
        const note = text => { root.querySelector("[data-plan-status]").textContent = text; };
        const changed = () => { render(); note("Not saved yet."); };
        const all = (name, wire) => root.querySelectorAll(`[data-${name}]`).forEach(el => wire(el, el.getAttribute(`data-${name}`)));
        root.querySelector("details").ontoggle = event => { open = event.target.open; };
        all("add-course", el => { el.onchange = () => { if (el.value) { plan.courses.push(el.value); changed(); } }; });
        all("drop-course", (el, id) => { el.onclick = () => { plan.courses = plan.courses.filter(c => c !== id); changed(); }; });
        all("add-link", (el, id) => { el.onchange = () => {
            const [courseId, chapterId] = JSON.parse(el.value);
            const list = (plan.chapters[id] ||= []);
            if (!list.some(l => l.courseId === courseId && l.chapterId === chapterId)) list.push({ courseId, chapterId });
            changed();
        }; });
        all("drop-link", (el, key) => { el.onclick = () => { const [id, i] = JSON.parse(key); plan.chapters[id].splice(i, 1); changed(); }; });
        all("minutes", (el, id) => { el.onchange = () => {
            const minutes = Math.round(Number(el.value));
            if (minutes >= 1) plan.mocks[id] = { problems: {}, ...plan.mocks[id], minutes: Math.min(600, minutes) }; else delete plan.mocks[id];
            changed();
        }; });
        const problem = (id, qid) => { const p = (plan.mocks[id].problems ||= {}); return (p[qid] ||= { chapters: [] }); };
        all("points", (el, key) => { el.onchange = () => { problem(...JSON.parse(key)).points = Math.min(1000, Math.max(1, Number(el.value) || 20)); changed(); }; });
        all("add-review", (el, key) => { el.onchange = () => { const p = problem(...JSON.parse(key)); if (el.value && !(p.chapters ||= []).includes(el.value)) p.chapters.push(el.value); changed(); }; });
        all("drop-review", (el, key) => { el.onclick = () => { const [id, qid, target] = JSON.parse(key); const p = problem(id, qid); p.chapters = p.chapters.filter(c => c !== target); changed(); }; });
        root.querySelector("[data-save-plan]").onclick = async event => {
            event.currentTarget.disabled = true;
            note("Saving...");
            try {
                const saved = await ctx.save(plan);
                if (!saved?.plan) throw new Error("The server does not support study plans yet");
                note("Saved.");
            } catch (err) {
                console.error("SAVE PLAN ERROR:", err);
                note("Not saved. The backend update may not be deployed yet, or your sign-in has expired.");
            }
            const save = root.querySelector("[data-save-plan]");
            if (save) save.disabled = false;
        };
    }
    render();
}
