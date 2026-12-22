// Starts the Python worker when it is first needed and runs tests on it one
// at a time, restarting it if the code never finishes.
const LOAD_LIMIT_MS = 90_000;
const TEST_LIMIT_MS = 6_000;
const MAX_TIMEOUTS = 2;

let current = null;

function start() {
    const worker = new Worker(new URL("./code-runner-worker.js?v=W1", import.meta.url), { type: "module" });
    const waiting = new Map();
    let nextId = 1;
    const box = { worker };
    box.ready = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("The Python runner took too long to load")), LOAD_LIMIT_MS);
        worker.onmessage = ({ data }) => {
            if (data.type === "ready") { clearTimeout(timer); resolve(); }
            else if (data.type === "failed") { clearTimeout(timer); reject(new Error(data.message)); }
            else { waiting.get(data.id)?.(data.value); waiting.delete(data.id); }
        };
        worker.onerror = event => { clearTimeout(timer); reject(new Error(event.message || "The Python runner could not start")); };
    });
    box.ready.catch(() => { if (current === box) stop(); });
    // Resolves to null when the time limit passes.
    box.ask = message => new Promise(resolve => {
        const id = nextId++;
        const timer = setTimeout(() => { waiting.delete(id); resolve(null); }, TEST_LIMIT_MS);
        waiting.set(id, value => { clearTimeout(timer); resolve(value); });
        worker.postMessage({ ...message, id });
    });
    return box;
}

function stop() {
    current?.worker.terminate();
    current = null;
}

async function ready() {
    current ||= start();
    const box = current;
    await box.ready;
    return box;
}

// Loads Python ahead of time (it is about 5 MB the first time).
export function warmUp() {
    ready().catch(() => {});
}

let queue = Promise.resolve();

export function runPython(part, source, onStatus = () => {}) {
    const job = queue.then(() => run(part, source, onStatus));
    queue = job.catch(() => {});
    return job;
}

async function run(part, source, onStatus) {
    onStatus("Starting Python...");
    let box = await ready();
    const checked = await box.ask({ type: "check", code: source });
    if (!checked) { stop(); throw new Error("The code could not be read in time"); }
    const result = { facts: checked.facts || null, syntaxError: checked.syntaxError || null, tests: [] };
    if (result.syntaxError) return result;
    let timeouts = 0;
    for (const [i, test] of (part.tests || []).entries()) {
        if (timeouts >= MAX_TIMEOUTS) {
            result.tests.push({ status: "error", message: "Not run, because earlier tests never finished." });
            continue;
        }
        onStatus(`Running test ${i + 1} of ${part.tests.length}...`);
        const outcome = await box.ask({ type: "test", code: source, test });
        if (outcome) { result.tests.push(outcome); continue; }
        timeouts += 1;
        result.tests.push({ status: "timeout", message: "Stopped: the code was still running after 6 seconds." });
        stop();
        if (timeouts < MAX_TIMEOUTS && i < part.tests.length - 1) box = await ready();
    }
    return result;
}
