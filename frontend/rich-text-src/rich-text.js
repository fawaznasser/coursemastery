// Turns lesson, question and explanation text into safe HTML:
//   - Markdown (headings, lists, tables, bold, code, links)
//   - LaTeX math: $inline$, $$display$$, \(inline\), \[display\]  (KaTeX)
//   - Images and GIFs: ![description](https://...)
//   - Videos with sound (.mp4 / .webm): same syntax, shown as a player
// Everything passes through DOMPurify, so pasted HTML can't run scripts.
// Built into ../vendor/rich-text.js by `npm run build:rich` (esbuild).
import { marked } from "marked";
import DOMPurify from "dompurify";
import katex from "katex";

marked.setOptions({ gfm: true, breaks: true });
// "- [ ] item" checklists: a placeholder the lesson page turns into a real,
// saveable checkbox (form inputs are not allowed through the sanitizer).
marked.use({
    renderer: {
        checkbox({ checked }) {
            return `<span class="task-box" data-task="${checked ? 1 : 0}"></span>`;
        },
        // ![description](https://.../clip.mp4) shows a video player with sound.
        image({ href, title, text }) {
            if (/^https:\/\/[^\s"'<>]+\.(mp4|webm)(\?[^\s"'<>]*)?$/i.test(href || "")) {
                const label = String(text || "Video").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
                return `<video class="rich-video" controls preload="metadata" playsinline src="${href}" aria-label="${label}"></video>`;
            }
            return false;
        }
    }
});

const MATH_PATTERNS = [
    { re: /\$\$([\s\S]+?)\$\$/g, display: true },
    { re: /\\\[([\s\S]+?)\\\]/g, display: true },
    { re: /\\\(([\s\S]+?)\\\)/g, display: false },
    // $...$ only when it looks like math, so prices such as "$50 or $100" stay text:
    // no space just inside the dollars, and the closing $ is not followed by a digit.
    { re: /(^|[^\\$\w])\$(?=\S)((?:\\\$|[^$\n])+?)(?<=\S)\$(?!\d)/g, display: false, keepPrefix: true }
];

function renderMath(tex, display) {
    try {
        return katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: "ignore", output: "htmlAndMathml" });
    } catch {
        return `<code>${tex.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c])}</code>`;
    }
}

function protectMath(text) {
    const pieces = [];
    let out = String(text ?? "");
    for (const { re, display, keepPrefix } of MATH_PATTERNS) {
        out = out.replace(re, (...m) => {
            const prefix = keepPrefix ? m[1] : "";
            const tex = keepPrefix ? m[2] : m[1];
            pieces.push(renderMath(tex.trim(), display));
            return `${prefix}@@MATH${pieces.length - 1}@@`;
        });
    }
    // Escaped dollars (\$) become plain dollar signs.
    out = out.replace(/\\\$/g, "$");
    return { out, pieces };
}

function restoreMath(html, pieces) {
    return html.replace(/@@MATH(\d+)@@/g, (_, i) => pieces[Number(i)] ?? "");
}

DOMPurify.addHook("afterSanitizeAttributes", node => {
    if (node.tagName === "IMG") {
        node.setAttribute("loading", "lazy");
        node.setAttribute("decoding", "async");
        if (!node.getAttribute("alt")) node.setAttribute("alt", "");
    }
    if (node.tagName === "A") {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
    }
});

const PURIFY_OPTIONS = {
    USE_PROFILES: { html: true, svg: true, mathMl: true },
    ADD_TAGS: ["video"],
    FORBID_ATTR: ["autoplay"],
    ADD_ATTR: ["target", "loading", "decoding", "controls", "preload", "playsinline"],
    FORBID_TAGS: ["style", "iframe", "form", "input", "button"]
};

export function renderRich(text, { inline = false } = {}) {
    const { out, pieces } = protectMath(text);
    const html = inline ? marked.parseInline(out) : marked.parse(out);
    return DOMPurify.sanitize(restoreMath(html, pieces), PURIFY_OPTIONS);
}

// True when text uses Markdown/LaTeX/images, so plain text can keep its
// existing, faster rendering.
export function hasRichSyntax(text) {
    return /[$*_`#|!\[\]\\]|^\s*[-+] |^\s*\d+\. /m.test(String(text ?? ""));
}
