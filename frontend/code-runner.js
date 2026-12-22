// Starts the Python worker when it is first needed and runs tests on it one
// at a time, restarting it if the code never finishes.
const START_LIMIT_MS = 90_000;
const TEST_LIMIT_MS = 6_000;
const MAX_TIMEOUTS = 2;


// Python itself: about 5 MB to download, once. It is fetched here first, so
// that slow connections see progress, a dropped download only repeats the file
// it was on, and nothing gives up while data is still arriving. The files are
// kept in the browser, and code-runner-worker.js reads them from there.
export const PYTHON_DIR = "./vendor/pyodide-314.0.8/";
const PYTHON_FILES = { "pyodide.mjs": 17758, "pyodide.asm.mjs": 1250259, "pyodide-lock.json": 119077, "python_stdlib.zip": 2545550, "pyodide.asm.wasm": 9597892 };
const PYTHON_BYTES = Object.values(PYTHON_FILES).reduce((a, b) => a + b, 0);
const STORE = "python-314.0.8";
const STALL_LIMIT_MS = 45_000;
const FILE_TRIES = 5;

let download = null;
let downloadStatus = "";
const listeners = new Set();

// Null when the browser does not allow storage (some private windows); the
// ordinary browser cache is used then.
async function openStore() {
    try {
        for (const name of await caches.keys()) {
            if (name.startsWith("python-") && name !== STORE) await caches.delete(name);
        }
        return await caches.open(STORE);
    } catch {
        return null;
    }
}

async function fetchFile(name, store, onBytes) {
    const url = new URL(PYTHON_DIR + name, import.meta.url).href;
    if (await store?.match(url)) return;
    const abort = new AbortController();
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => abort.abort(), STALL_LIMIT_MS); };
    alive();
    try {
        const res = await fetch(url, { signal: abort.signal });
        if (!res.ok) throw new Error(`${name}: ${res.status}`);
        const reader = res.body.getReader();
        const chunks = [];
        for (let bytes = 0; ;) {
            const { done, value } = await reader.read();
            if (done) break;
            alive();
            chunks.push(value);
            bytes += value.length;
            onBytes(bytes);
        }
        try {
            await store?.put(url, new Response(new Blob(chunks), { headers: { "Content-Type": res.headers.get("Content-Type") || "application/octet-stream" } }));
        } catch { /* storage full: the browser cache still has it */ }
    } finally {
        clearTimeout(timer);
    }
}

function downloadPython() {
    download ||= (async () => {
        const store = await openStore();
        let finished = 0;
        for (const [name, size] of Object.entries(PYTHON_FILES)) {
            for (let attempt = 1; ; attempt += 1) {
                try {
                    await fetchFile(name, store, bytes => {
                        downloadStatus = `Getting Python ready (first time only)... ${Math.min(99, Math.floor((finished + bytes) / PYTHON_BYTES * 100))}%`;
                        listeners.forEach(tell => tell(downloadStatus));
                    });
                    break;
                } catch (err) {
                    if (attempt >= FILE_TRIES) throw err;
                    await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
                }
            }
            finished += size;
        }
    })();
    download.catch(() => { download = null; });
    return download;
}

let current = null;

function start() {
    const worker = new Worker(new URL("./code-runner-worker.js?v=W3", import.meta.url), { type: "module" });
    const waiting = new Map();
    let nextId = 1;
    const box = { worker };
    box.ready = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("The Python runner took too long to start")), START_LIMIT_MS);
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

async function ready(onStatus = () => {}) {
    if (!current) {
        if (downloadStatus) onStatus(downloadStatus);
        listeners.add(onStatus);
        try { await downloadPython(); } finally { listeners.delete(onStatus); }
        onStatus("Starting Python...");
    }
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

// Runs code once and returns { out, value, error }, without marking it.
export function tryPython(source, { call = "", stdin = "" }, onStatus = () => {}) {
    const job = queue.then(async () => {
        const box = await ready(onStatus);
        const checked = await box.ask({ type: "check", code: source });
        if (checked?.syntaxError) return { out: "", error: `Syntax error${checked.syntaxError.line ? ` on line ${checked.syntaxError.line}` : ""}: ${checked.syntaxError.message}` };
        const reply = checked && await box.ask({ type: "test", code: source, test: { probe: true, call, stdin } });
        if (!reply) { stop(); return { out: "", error: "Stopped: the code was still running after 6 seconds." }; }
        return { out: reply.out || "", value: reply.value, error: reply.error || (reply.status === "ran" ? "" : reply.message) };
    });
    queue = job.catch(() => {});
    return job;
}

async function run(part, source, onStatus) {
    let box = await ready(onStatus);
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
