// Copies the Python runtime used to mark coding answers from node_modules to
// vendor/pyodide, so it is served from our own site (not stored in git).
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "pyodide");
const to = join(root, "vendor", "pyodide");
const files = ["pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"];

if (!existsSync(from)) {
    console.warn("pyodide is not installed: Python answers will be marked on method only. Run npm ci to fix.");
} else {
    mkdirSync(to, { recursive: true });
    for (const file of files) copyFileSync(join(from, file), join(to, file));
    console.log("Python runtime copied to vendor/pyodide");
}
