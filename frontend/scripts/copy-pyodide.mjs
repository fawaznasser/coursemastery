// Copies the Python runtime used to mark coding answers from node_modules to
// vendor/pyodide, so it is served from our own site (not stored in git).
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "pyodide");
// Browsers keep these files for a year, so the folder name carries the version.
// When updating pyodide, change the folder name and file sizes in
// code-runner.js and code-runner-worker.js too (checked below).
const runner = readFileSync(join(root, "code-runner.js"), "utf8");
const files = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"];

if (!existsSync(from)) {
    console.warn("pyodide is not installed: Python answers will be marked on method only. Run npm ci to fix.");
} else {
    const { version } = JSON.parse(readFileSync(join(from, "package.json"), "utf8"));
    const folder = `vendor/pyodide-${version}`;
    const worker = readFileSync(join(root, "code-runner-worker.js"), "utf8");
    const stale = files.filter(file => !runner.includes(`"${file}": ${statSync(join(from, file)).size}`));
    if (!runner.includes(`./${folder}/`) || !worker.includes(`./${folder}/`) || stale.length) {
        console.error(`code-runner.js and code-runner-worker.js do not match pyodide ${version} (${stale.join(", ") || "folder name"})`);
        process.exit(1);
    }
    const to = join(root, folder);
    rmSync(join(root, "vendor", "pyodide"), { recursive: true, force: true });
    mkdirSync(to, { recursive: true });
    for (const file of files) copyFileSync(join(from, file), join(to, file));
    console.log("Python runtime copied to " + folder);
}
