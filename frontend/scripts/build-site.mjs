// Copies only the files visitors need into dist/, which is what gets published.
// Notes, tests, config files and node_modules stay out of the public site.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const PRIVATE_JS = new Set(["tailwind.config.js"]);

const files = readdirSync(root, { withFileTypes: true })
    .filter(f => f.isFile() && (/\.(?:html|css|ico|png|svg|webmanifest)$/.test(f.name) || (f.name.endsWith(".js") && !PRIVATE_JS.has(f.name))))
    .map(f => f.name)
    .filter(name => name !== "styles.input.css");

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist);
for (const name of [...files, "_redirects", "vendor"]) cpSync(join(root, name), join(dist, name), { recursive: true });

// Stop the build if a page asks for a local file that was not copied.
const missing = [];
for (const name of files.filter(f => /\.(?:html|js)$/.test(f))) {
    const text = readFileSync(join(dist, name), "utf8");
    for (const [, path] of text.matchAll(/["'`](\.\/[\w./-]+\.(?:m?js|css|html))(?:\?[^"'`]*)?["'`]/g)) {
        if (!existsSync(join(dist, path))) missing.push(`${name} -> ${path}`);
    }
}
if (missing.length) {
    console.error(`Missing from the published site:\n${missing.join("\n")}`);
    process.exit(1);
}
console.log(`Published site ready in dist/ (${files.length} files + vendor)`);
