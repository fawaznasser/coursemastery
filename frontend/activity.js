// Counts what the student practises for the streak and the leaderboard. Kept
// in this browser until the server has it, so nothing is lost offline. Every
// batch has an id: the server ignores one it has already counted.
const SEND_AT = 5;

// ctx: { storage, storageKey, today(), send(batch, closing) -> promise, onSaved(profile) }
export function createActivity(ctx) {
    let sending = false;

    function read() {
        try {
            const saved = JSON.parse(ctx.storage.getItem(ctx.storageKey) || "null");
            if (Array.isArray(saved?.batches)) return saved.batches;
        } catch {}
        return [];
    }
    let batches = read();
    const write = () => { try { ctx.storage.setItem(ctx.storageKey, JSON.stringify({ batches })); } catch {} };
    const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

    // One entry per question, or only a number for cards and speed rounds.
    function add(count, answers = []) {
        const day = ctx.today();
        let open = batches.find(b => !b.sealed && b.day === day && b.count + count <= 400);
        if (!open) { open = { id: newId(), day, count: 0, answers: [] }; batches.push(open); }
        open.count += count;
        open.answers.push(...answers);
        write();
        if (open.count >= SEND_AT) flush();
    }

    async function flush(closing = false) {
        if (!batches.length || (sending && !closing)) return;
        // From here on a batch must not change: it may have arrived already.
        batches.forEach(b => { b.sealed = true; });
        write();
        sending = true;
        try {
            for (const batch of batches.slice()) {
                const { sealed, ...body } = batch;
                try {
                    const saved = await ctx.send(body, closing);
                    ctx.onSaved?.(saved);
                } catch (err) {
                    // 4xx: the server will never take it. Anything else: later.
                    if (!(err?.status >= 400 && err.status < 500 && err.status !== 401 && err.status !== 429)) break;
                }
                batches = batches.filter(b => b.id !== batch.id);
                write();
            }
        } finally {
            sending = false;
        }
        if (!closing && batches.some(b => !b.sealed && b.count >= SEND_AT)) flush();
    }

    return { add, flush, waiting: () => batches.reduce((sum, b) => sum + (b.day === ctx.today() ? b.count : 0), 0) };
}
