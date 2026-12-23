// "Report a problem" on a question or flip card.
const REASONS = [["wrong", "The marked answer is wrong"], ["unclear", "The question is unclear or has a typo"], ["display", "A formula, picture or code doesn't show properly"], ["other", "Something else"]];

// item: { courseId, chapterId, kind, key, question }; send(report) -> promise
export function openReport(item, { esc, send }) {
    document.querySelector("[data-report-dialog]")?.remove();
    const dialog = document.createElement("dialog");
    dialog.setAttribute("data-report-dialog", "");
    dialog.setAttribute("aria-labelledby", "reportTitle");
    dialog.className = "m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-slate-300 bg-white p-5 text-slate-900 shadow-soft backdrop:bg-slate-950/50";
    dialog.innerHTML = `
        <form>
            <h2 id="reportTitle" class="text-lg font-extrabold">What's wrong with this ${item.kind === "card" ? "card" : "question"}?</h2>
            <p class="mt-1 max-h-24 overflow-hidden text-sm font-medium text-slate-600">${esc(item.question.length > 160 ? `${item.question.slice(0, 160)}…` : item.question)}</p>
            <fieldset class="mt-3 space-y-1"><legend class="sr-only">Reason</legend>
                ${REASONS.map(([id, text]) => `<label class="flex items-center gap-2 rounded px-1 py-1.5 text-sm font-bold hover:bg-slate-50"><input type="radio" name="reason" value="${id}" required class="h-4 w-4 accent-blue-600" />${text}</label>`).join("")}
            </fieldset>
            <label class="mt-3 block text-xs font-bold text-slate-700" for="reportNote">What should it be? (optional)</label>
            <textarea id="reportNote" maxlength="600" rows="3" class="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"></textarea>
            <p data-report-status role="status" class="mt-2 text-sm font-bold"></p>
            <div class="mt-3 flex gap-2">
                <button type="submit" class="rounded-lg border border-blue-700 bg-blue-600 px-4 py-2 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-60">Send report</button>
                <button type="button" data-report-close class="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 hover:bg-slate-50">Cancel</button>
            </div>
        </form>`;
    document.body.append(dialog);
    const status = dialog.querySelector("[data-report-status]");
    const submit = dialog.querySelector("[type=submit]");
    dialog.addEventListener("close", () => dialog.remove());
    // Keys typed here must not answer the question behind.
    dialog.addEventListener("keydown", e => e.stopPropagation());
    dialog.querySelector("[data-report-close]").onclick = () => dialog.close();
    dialog.querySelector("form").onsubmit = async e => {
        e.preventDefault();
        submit.disabled = true;
        status.className = "mt-2 text-sm font-bold text-slate-700";
        status.textContent = "Sending...";
        try {
            await send({ ...item, question: item.question.slice(0, 400), reason: dialog.querySelector("[name=reason]:checked").value, note: dialog.querySelector("#reportNote").value.trim() });
            status.className = "mt-2 text-sm font-bold text-emerald-800";
            status.textContent = "Thank you. It will be checked.";
            setTimeout(() => dialog.open && dialog.close(), 1200);
        } catch (err) {
            console.error("REPORT ERROR:", err);
            submit.disabled = false;
            status.className = "mt-2 text-sm font-bold text-rose-700";
            status.textContent = err?.status === 429 ? err.message : "The report could not be sent. Try again in a moment.";
        }
    };
    dialog.showModal();
}
