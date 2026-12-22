// Marks written and coding answers. Runs entirely in the browser: no server
// cost, and no answer leaves the student's device to be marked.
//
// WRITTEN ANSWERS are marked by looking for key phrases, with the words in
// order. A phrase line, as typed in the admin page, can use:
//   water moves high low      these words in this order; a few other words may
//                             sit between them ("water always moves from a high...")
//   water|solvent moves       either word
//   carbon_dioxide|co2        words joined by _ must be next to each other
//   diffus*                   any word starting with diffus
//   "adsorption"              exactly this spelling (no typo forgiveness)
//   cause ... effect          any distance between the two sides
//   high & low                both sides needed, in any order
//   #12.5~0.1                 a number between 12.4 and 12.6
// Several lines mean "any one of these is enough".
//
// CODE ANSWERS are marked on output (tests) and on method (checkpoints).
// A checkpoint line can use:
//   uses while                a construct (see CONSTRUCTS)
//   uses nested loop / uses recursion
//   calls sorted              calls a function or method with that name
//   defines binary_search     defines that function or class
//   order: while mid return   these code tokens in this order
//   regex: \bmid\s*=          a regular expression on the code without comments
//   not calls sort            the opposite
//   uses while && not uses recursion    all of them

const STOPWORDS = new Set("a an the of to in on at by for from with and or is are was were be been being it its this that these those as so then than which who whom will would can could may might must shall should do does did has have had i we you they he she there their our your into onto over via also very just".split(" "));
const ARTICLES = new Set(["a", "an", "the"]);
const NEGATORS = new Set("not no never cannot cant without neither nor none dont doesnt didnt isnt arent wasnt werent wont wouldnt couldnt shouldnt hasnt havent hadnt instead unlike".split(" "));
const CLAUSE_WORDS = new Set("and but because so which while whereas since although though however therefore thus hence".split(" "));
const DEFAULT_GAP = 6;
const SENTENCE_COST = 3;

// Real terms one letter apart: never treat one as a typo of the other.
const LOOKALIKES = [
    ["absorption", "adsorption"], ["abduction", "adduction"], ["abduct", "adduct"], ["ilium", "ileum"],
    ["causal", "casual"], ["genes", "genus"], ["neuron", "neutron"], ["sample", "simple"],
    ["chromatin", "chromatid"], ["peroneal", "perineal"], ["insulin", "inulin"], ["median", "medial"],
    ["price", "prize"], ["trial", "trail"], ["complement", "compliment"], ["convex", "convey"],
    ["stable", "table"], ["bonds", "bands"], ["strain", "strait"], ["parental", "parenteral"]
];

export function stem(word) {
    let w = word.replace(/['’]s$/, "").replace(/['’]/g, "");
    if (w.length <= 3) return w;
    if (/ies$/.test(w) && w.length > 4) w = w.slice(0, -3) + "y";
    else if (/(?:s|x|z|ch|sh)es$/.test(w)) w = w.slice(0, -2);
    else if (/sis$/.test(w)) w = w.slice(0, -2);
    else if (/s$/.test(w) && !/(?:ss|us|is)$/.test(w)) w = w.slice(0, -1);
    const base = w.match(/^(.*?)(?:ing|ed|ly)$/);
    if (base && base[1].length >= 3 && /[aeiouy]/.test(base[1])) {
        w = base[1];
        if (/([^aeiouylsz])\1$/.test(w)) w = w.slice(0, -1);
    }
    if (w.length > 3 && w.endsWith("e")) w = w.slice(0, -1);
    return w;
}

// True when a and b differ by at most one typed letter (added, missing,
// changed, or two neighbours swapped).
function oneTypo(a, b) {
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    if (a.slice(i + 1) === b.slice(i) || a.slice(i) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
}

function clean(text) {
    return String(text ?? "")
        .replace(/[−–—]/g, "-")
        .replace(/≤/g, "<=").replace(/≥/g, ">=").replace(/≠/g, "!=")
        .replace(/→/g, " ")
        .normalize("NFKC")
        .toLowerCase()
        .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .replace(/[‘’]/g, "'");
}

export function tokenize(text) {
    const src = clean(text);
    const tokens = [];
    let sentence = 0;
    let clause = 0;
    const re = /(\d{1,3}(?:,\d{3})+(?![\d,]*\d)(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(\s?%)?|([a-z]+(?:'[a-z]+)*)|(<=|>=|!=|[<>=])|(\n\s*(?:\n|[-*•]\s|\d+[.)]\s))|([.;!?:])(?=\s|$)|([,()])/g;
    let m;
    while ((m = re.exec(src))) {
        if (m[1] !== undefined) {
            const before = src[m.index - 1];
            const signed = before === "-" && (m.index < 2 || /[\s(=<>,]/.test(src[m.index - 2]));
            const value = Number(m[1].replace(/,/g, "")) * (signed ? -1 : 1);
            const start = signed ? m.index - 1 : m.index;
            tokens.push({ kind: "num", value, pct: Boolean(m[2]), w: m[1], stem: m[1], start, end: re.lastIndex, sentence, clause });
        } else if (m[3] !== undefined) {
            const w = m[3].replace(/'s$/, "").replace(/'/g, "");
            if (CLAUSE_WORDS.has(w)) clause += 1;
            if (ARTICLES.has(w)) continue;
            tokens.push({ kind: "word", w, stem: stem(w), start: m.index, end: re.lastIndex, sentence, clause });
        } else if (m[4] !== undefined) {
            tokens.push({ kind: "op", w: m[4], stem: m[4], start: m.index, end: re.lastIndex, sentence, clause });
        } else if (m[5] !== undefined || m[6] !== undefined) {
            sentence += 1;
            clause += 1;
            // A list marker such as "2) " belongs to the list, not the answer.
        } else {
            clause += 1;
        }
    }
    tokens.src = src;
    return tokens;
}

function profileGroups(text) {
    return String(text || "").split(/\n/)
        .map(line => line.split(/[=,;]/).map(w => clean(w).trim().replace(/\s+/g, "_")).filter(Boolean))
        .filter(group => group.length > 1);
}

// Per-course marking settings: words that mean the same thing, and words that
// look alike but must never be mixed up.
export function buildProfile(grading) {
    const synonyms = new Map();
    for (const group of profileGroups(grading?.synonyms)) {
        for (const word of group) synonyms.set(word, [...new Set([...(synonyms.get(word) || []), ...group])]);
    }
    const apart = new Map();
    for (const group of [...LOOKALIKES, ...profileGroups(grading?.keepApart)]) {
        const stems = group.map(stem);
        for (const s of stems) apart.set(s, new Set([...(apart.get(s) || []), ...stems]));
    }
    return { synonyms, apart };
}

const EMPTY_PROFILE = buildProfile(null);

function parseNumber(raw) {
    const m = raw.match(/^#(-?[\d,]*\.?\d+)(%?)(?:(?:~|±|\+-)(\d*\.?\d+))?$/);
    if (!m) return null;
    return { type: "num", value: Number(m[1].replace(/,/g, "")), pct: Boolean(m[2]), tol: m[3] ? Number(m[3]) : null };
}

function parseAlternative(raw, profile) {
    if (raw.startsWith("#")) {
        const num = parseNumber(raw);
        if (!num) throw new Error(`"${raw}" is not a number. Write it like #12.5 or #12.5~0.1`);
        return [[num]];
    }
    const exact = /^".*"$/.test(raw);
    const word = clean(exact ? raw.slice(1, -1) : raw);
    const variants = exact ? [word] : (profile.synonyms.get(word) || [word]);
    return variants.map(variant => {
        const units = [];
        for (const piece of variant.split("_").filter(Boolean)) {
            if (piece.endsWith("*")) {
                const prefix = piece.slice(0, -1).replace(/[^a-z0-9]/g, "");
                if (prefix.length < 2) throw new Error(`"${raw}" needs at least 2 letters before *`);
                units.push({ type: "prefix", prefix });
                continue;
            }
            for (const t of tokenize(piece)) {
                units.push(t.kind === "num"
                    ? { type: "num", value: t.value, pct: t.pct, tol: null }
                    : { type: "word", w: t.w, stem: t.stem, exact });
            }
        }
        return units;
    }).filter(units => units.length);
}

// Returns an array of sides (split on &); each side is a list of
// { alts, gap } steps.
export function parsePhrase(line, profile = EMPTY_PROFILE) {
    const sides = String(line || "").trim().split(/\s+&\s+/);
    return sides.map(side => {
        const steps = [];
        let gap = DEFAULT_GAP;
        for (const raw of side.split(/\s+/).filter(Boolean)) {
            if (raw === "..." || raw === "…") {
                gap = Infinity;
                continue;
            }
            const alts = raw.split("|").filter(Boolean).flatMap(alt => parseAlternative(alt, profile));
            if (!alts.length) continue; // "the" and punctuation carry no meaning
            steps.push({ alts, gap: steps.length ? gap : 0 });
            gap = DEFAULT_GAP;
        }
        if (!steps.length) throw new Error(`"${line}" has no words to look for`);
        return steps;
    });
}

function unitMatches(unit, token, ctx) {
    if (!token) return null;
    if (unit.type === "num") {
        if (token.kind !== "num") return null;
        const scale = v => (v.pct ? v.value / 100 : v.value);
        const same = unit.pct === token.pct
            ? [unit.value, token.value]
            : [scale(unit), scale(token)];
        const tol = unit.tol === null ? Math.max(1e-9, Math.abs(same[0]) * 1e-9)
            : unit.tol * (unit.pct !== token.pct && unit.pct ? 0.01 : 1);
        return Math.abs(same[0] - same[1]) <= tol + 1e-9 ? {} : null;
    }
    if (unit.type === "prefix") return token.w.startsWith(unit.prefix) ? {} : null;
    if (token.w === unit.w) return {};
    if (unit.exact || token.kind !== "word") return null;
    if (token.stem === unit.stem) return {};
    if (unit.w.length >= 5 && token.w.length >= 4 && token.w[0] === unit.w[0]) {
        if (ctx.profile.apart.get(unit.stem)?.has(token.stem)) return null;
        if (ctx.vocabulary.has(token.stem)) return null;
        if (oneTypo(token.w, unit.w) || (unit.stem.length >= 5 && oneTypo(token.stem, unit.stem))) {
            return { typo: [token.w, unit.w] };
        }
    }
    return null;
}

// All places where a step can sit: [{ from, to, typos }]
function stepHits(step, tokens, ctx) {
    const hits = [];
    for (let i = 0; i < tokens.length; i += 1) {
        for (const units of step.alts) {
            const typos = [];
            let ok = true;
            for (let k = 0; k < units.length; k += 1) {
                const r = unitMatches(units[k], tokens[i + k], ctx);
                if (!r) { ok = false; break; }
                if (r.typo) typos.push(r.typo);
            }
            if (ok) {
                hits.push({ from: i, to: i + units.length - 1, typos });
                break;
            }
        }
    }
    return hits;
}

function gapBetween(tokens, a, b) {
    let n = 0;
    for (let i = a + 1; i < b; i += 1) if (!STOPWORDS.has(tokens[i].w)) n += 1;
    return n + SENTENCE_COST * (tokens[b].sentence - tokens[a].sentence);
}

function isNegated(tokens, path) {
    const matched = new Set();
    for (const hit of path) for (let i = hit.from; i <= hit.to; i += 1) matched.add(i);
    const first = path[0].from;
    const last = path[path.length - 1].to;
    for (let n = Math.max(0, first - 5); n < last; n += 1) {
        const t = tokens[n];
        const rather = t.w === "rather" && tokens[n + 1]?.w === "than";
        if (matched.has(n) || !(NEGATORS.has(t.w) || rather || /^(?:is|are|do|does|did|was|were|ca|wo|could|would|should|has|have|had)nt$/.test(t.w))) continue;
        if (/^(?:only|just|merely|simply|necessarily)$/.test(tokens[n + 1]?.w || "")) continue;
        for (let i = n + 1; i <= Math.min(last, n + 5); i += 1) {
            if (matched.has(i) && tokens[i].clause === t.clause) return true;
        }
    }
    return false;
}

function matchSide(steps, tokens, ctx) {
    const hits = steps.map(step => stepHits(step, tokens, ctx));
    const missing = hits.findIndex(h => !h.length);
    if (missing >= 0) return { found: false, allWords: false };
    const patternNegated = steps.some(s => s.alts.some(u => u.some(x => NEGATORS.has(x.w))));
    let negated = null;
    let budget = 20000;
    const walk = (index, path) => {
        if (index === steps.length) {
            if (patternNegated || !isNegated(tokens, path)) return path.slice();
            negated ||= path.slice();
            return null;
        }
        const prev = path[path.length - 1];
        for (const hit of hits[index]) {
            if ((budget -= 1) < 0) return null;
            if (prev && hit.from <= prev.to) continue;
            if (prev && gapBetween(tokens, prev.to, hit.from) > steps[index].gap) {
                if (steps[index].gap !== Infinity) break;
            }
            path.push(hit);
            const done = walk(index + 1, path);
            if (done) return done;
            path.pop();
        }
        return null;
    };
    const path = walk(0, []);
    if (path) return { found: true, path };
    return { found: false, allWords: true, negated };
}

function snippet(tokens, path) {
    const from = Math.min(...path.map(h => h.from));
    const to = Math.max(...path.map(h => h.to));
    const text = (tokens.original && tokens.original.length === tokens.src.length ? tokens.original : tokens.src)
        .slice(tokens[from].start, tokens[to].end).replace(/\s+/g, " ");
    return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

function linesOf(value) {
    return (Array.isArray(value) ? value : String(value || "").split(/\n/)).map(l => String(l).trim()).filter(Boolean);
}

// Looks for any one of the phrase lines in the answer.
export function findPhrase(lines, tokens, ctx) {
    let best = { found: false };
    for (const line of linesOf(lines)) {
        let sides;
        try {
            sides = parsePhrase(line, ctx.profile);
        } catch {
            continue; // reported in the editor by checkQuestion
        }
        const results = sides.map(side => matchSide(side, tokens, ctx));
        if (results.every(r => r.found)) {
            const path = results.flatMap(r => r.path);
            return {
                found: true,
                at: Math.min(...path.map(h => h.from)),
                quote: snippet(tokens, path),
                typos: path.flatMap(h => h.typos)
            };
        }
        const negated = results.find(r => r.negated)?.negated;
        if (negated && !best.negated) best = { found: false, negated: true, quote: snippet(tokens, negated) };
        else if (!best.negated && steplessWords(sides) > 1 && results.every(r => r.found || r.allWords)) best = { found: false, scattered: true };
    }
    return best;
}

function steplessWords(sides) {
    return sides.reduce((n, side) => n + side.length, 0);
}

function vocabularyOf(part, profile) {
    const words = new Set();
    const lines = [
        ...(part.ideas || []).flatMap(i => [...linesOf(i.accept), ...linesOf(i.partial)]),
        ...(part.flaws || []).flatMap(f => linesOf(f.match))
    ];
    for (const line of lines) {
        try {
            for (const side of parsePhrase(line, profile)) {
                for (const step of side) for (const units of step.alts) for (const u of units) if (u.stem) words.add(u.stem);
            }
        } catch { /* reported by checkQuestion */ }
    }
    return words;
}

const round = n => Math.round(n * 100) / 100;
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

function finish(result) {
    const penalty = result.flaws.reduce((n, f) => n + f.penalty, 0);
    const earned = result.items.reduce((n, i) => n + i.earned, 0);
    result.possible = round(result.items.reduce((n, i) => n + i.points, 0));
    result.earned = round(Math.max(0, earned - penalty));
    result.penalty = round(penalty);
    return result;
}

export function gradeText(part, answer, profile = EMPTY_PROFILE) {
    const original = String(answer ?? "");
    const tokens = tokenize(original);
    tokens.original = original;
    const ctx = { profile, vocabulary: vocabularyOf(part, profile) };
    const result = { kind: "text", items: [], flaws: [], notes: [], blank: !tokens.length };

    const hits = (part.ideas || []).map(idea => {
        const full = findPhrase(idea.accept, tokens, ctx);
        if (full.found) return { idea, hit: full, share: 1 };
        const partial = linesOf(idea.partial).length ? findPhrase(idea.partial, tokens, ctx) : { found: false };
        if (partial.found) return { idea, hit: partial, share: 0.5 };
        return { idea, hit: full.negated || full.scattered ? full : partial.negated ? partial : full, share: 0 };
    });

    // Steps that must come in sequence: keep the longest run that is in the
    // right order; anything outside it is right but misplaced (half marks).
    const misplaced = new Set();
    if (part.ordered) {
        const found = hits.filter(h => h.share > 0);
        const best = found.map(() => ({ len: 1, prev: -1 }));
        let end = -1;
        found.forEach((h, i) => {
            for (let j = 0; j < i; j += 1) {
                if (found[j].hit.at < h.hit.at && best[j].len + 1 > best[i].len) best[i] = { len: best[j].len + 1, prev: j };
            }
            if (end < 0 || best[i].len > best[end].len) end = i;
        });
        const keep = new Set();
        for (let i = end; i >= 0; i = best[i].prev) keep.add(i);
        found.forEach((h, i) => { if (!keep.has(i)) misplaced.add(h); });
    }

    const typos = new Map();
    for (const h of hits) {
        const points = num(h.idea.points, 1);
        let share = h.share;
        let note = "";
        if (share === 0.5) note = "Partly there: this needs to be more complete or more precise.";
        if (misplaced.has(h)) {
            share *= 0.5;
            note = "Right idea, but in the wrong place in the sequence.";
        }
        if (!h.share && h.hit.negated) note = `You wrote the opposite: "${h.hit.quote}".`;
        else if (!h.share && h.hit.scattered) note = "You mention the right words, but they are not linked in the right way or order.";
        (h.hit.typos || []).forEach(([typed, meant]) => typos.set(typed, meant));
        result.items.push({
            type: "idea",
            label: h.idea.label || "Key idea",
            points,
            earned: round(points * share),
            status: share === 1 ? "full" : share > 0 ? "partial" : "missed",
            note,
            quote: h.share ? h.hit.quote : ""
        });
    }

    for (const flaw of part.flaws || []) {
        const hit = findPhrase(flaw.match, tokens, ctx);
        if (hit.found) result.flaws.push({ message: flaw.message, quote: hit.quote, penalty: Math.max(0, num(flaw.penalty)) });
    }
    if (typos.size) result.notes.push(`Spelling: ${[...typos].map(([typed, meant]) => `"${typed}" was read as "${meant}"`).join(", ")}.`);
    return finish(result);
}

// ---------------------------------------------------------------- code

export const LANGUAGES = { python: "Python", java: "Java", cpp: "C++", c: "C", javascript: "JavaScript", matlab: "MATLAB", sql: "SQL", pseudocode: "Pseudocode" };
export const RUNNABLE = new Set(["python"]);
const HASH_COMMENTS = new Set(["python", "pseudocode"]);

// Removes comments and empties strings, so "# use a while loop" earns nothing.
export function stripCode(source, language) {
    const src = String(source ?? "").replace(/\r\n?/g, "\n");
    const line = language === "matlab" ? "%" : language === "sql" ? "--" : HASH_COMMENTS.has(language) ? "#" : "//";
    let out = "";
    let i = 0;
    while (i < src.length) {
        if (src.startsWith(line, i) || (language === "pseudocode" && src.startsWith("//", i))) {
            while (i < src.length && src[i] !== "\n") i += 1;
            continue;
        }
        if (!HASH_COMMENTS.has(language) && language !== "matlab" && src.startsWith("/*", i)) {
            const end = src.indexOf("*/", i + 2);
            out += " ";
            i = end < 0 ? src.length : end + 2;
            continue;
        }
        const ch = src[i];
        const quote = ch === '"' || (ch === "'" && language !== "matlab") || (ch === "`" && language === "javascript");
        if (quote) {
            const triple = language === "python" && src.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
            let j = i + triple.length;
            while (j < src.length && !src.startsWith(triple, j)) {
                if (triple.length === 1 && src[j] === "\n" && ch !== "`") break;
                j += src[j] === "\\" ? 2 : 1;
            }
            out += '""';
            i = Math.min(src.length, src.startsWith(triple, j) ? j + triple.length : j);
            continue;
        }
        out += ch;
        i += 1;
    }
    return out;
}

function codeTokens(code) {
    return code.match(/""|[A-Za-z_]\w*|\d+(?:\.\d+)?|\*\*=?|\/\/=?|<<|>>|&&|\|\||[<>=!+\-*/%&|^]=|->|\+\+|--|[^\s\w]/g) || [];
}

const CALL_KEYWORDS = new Set("if for while switch catch return and or not in elif else except with print lambda assert yield await def function sizeof synchronized".split(" "));

// Body of each function: [{ name, body }]
function functionBodies(code, language) {
    const list = [];
    if (language === "python" || language === "pseudocode") {
        const lines = code.split("\n");
        lines.forEach((text, i) => {
            const m = text.match(/^(\s*)(?:async\s+)?(?:def|function)\s+([A-Za-z_]\w*)/i);
            if (!m) return;
            const body = [];
            for (let j = i + 1; j < lines.length; j += 1) {
                if (lines[j].trim() && lines[j].match(/^\s*/)[0].length <= m[1].length) break;
                body.push(lines[j]);
            }
            list.push({ name: m[2], body: body.join("\n") });
        });
        return list;
    }
    const re = /([A-Za-z_]\w*)\s*\([^(){};]*\)\s*(?:const\s*|throws\s+[\w.,\s]+)?\{/g;
    let m;
    while ((m = re.exec(code))) {
        if (CALL_KEYWORDS.has(m[1])) continue;
        let depth = 1;
        let j = re.lastIndex;
        while (j < code.length && depth) {
            if (code[j] === "{") depth += 1;
            else if (code[j] === "}") depth -= 1;
            j += 1;
        }
        list.push({ name: m[1], body: code.slice(re.lastIndex, j - 1) });
    }
    return list;
}

function hasNestedLoop(code, language) {
    if (language === "python" || language === "pseudocode") {
        const open = [];
        for (const text of code.split("\n")) {
            if (!text.trim()) continue;
            const indent = text.match(/^\s*/)[0].length;
            while (open.length && open[open.length - 1] >= indent) open.pop();
            if (/^\s*(?:for|while|repeat)\b/i.test(text)) {
                if (open.length) return true;
                open.push(indent);
            }
        }
        return false;
    }
    const re = /\b(?:for|while)\s*\(|\bdo\s*\{/g;
    let m;
    while ((m = re.exec(code))) {
        let j = re.lastIndex;
        if (!m[0].startsWith("do")) {
            for (let depth = 1; j < code.length && depth; j += 1) {
                if (code[j] === "(") depth += 1;
                else if (code[j] === ")") depth -= 1;
            }
            while (/\s/.test(code[j] || "")) j += 1;
            if (code[j] !== "{") {
                if (/^(?:for|while)\b/.test(code.slice(j))) return true;
                continue;
            }
            j += 1;
        }
        const start = j;
        for (let depth = 1; j < code.length && depth; j += 1) {
            if (code[j] === "{") depth += 1;
            else if (code[j] === "}") depth -= 1;
        }
        const body = code.slice(start, j).replace(/\}\s*while\s*\(/g, "} (");
        if (/\b(?:for|while)\s*\(|\bdo\s*\{/.test(body)) return true;
    }
    return false;
}

const CONSTRUCTS = {
    loop: f => f.has("for") || f.has("while"),
    "nested loop": f => f.nested,
    recursion: f => f.recursive.length > 0,
    function: f => f.defines.length > 0,
    comprehension: f => f.has("comprehension"),
    dict: f => f.has("dict"),
    set: f => f.has("set"),
    list: f => f.has("list"),
    slice: f => f.has("slice")
};

function wrapFacts(raw) {
    const kinds = new Set(raw.kinds);
    return { ...raw, has: k => kinds.has(k) };
}

// What the code contains, worked out from its text. For Python the runner
// sends a more reliable version read from the real syntax tree.
export function codeFacts(source, language) {
    const code = stripCode(source, language);
    const words = new Set(code.match(/[A-Za-z_]\w*/g) || []);
    const kinds = new Set([...words].map(w => (language === "sql" || language === "pseudocode" ? w.toLowerCase() : w)));
    const bodies = functionBodies(code, language);
    const calls = [...code.matchAll(/([A-Za-z_]\w*)\s*\(/g)].map(m => m[1]).filter(n => !CALL_KEYWORDS.has(n) || n === "print");
    const classes = [...code.matchAll(/\bclass\s+([A-Za-z_]\w*)/g)].map(m => m[1]);
    if (language === "python") {
        if (/[[({][^\n\])}]*\bfor\b[^\n]*\bin\b/.test(code)) {
            kinds.add("comprehension");
            if (!/^\s*(?:async\s+)?for\b/m.test(code)) kinds.delete("for");
        }
        if (/\{\s*\}|\{[^{}]*:[^{}]*\}|\bdict\s*\(|\bdefaultdict\b|\bCounter\b/.test(code)) kinds.add("dict"); else kinds.delete("dict");
        if (/\bset\s*\(|\{[^{}:]+\}/.test(code)) kinds.add("set"); else kinds.delete("set");
        if (/\[/.test(code)) kinds.add("list");
        if (/\[[^\]]*:[^\]]*\]/.test(code)) kinds.add("slice");
        if (kinds.has("elif")) kinds.add("if");
    } else {
        if (/\b(?:Hash|Tree|Linked\w*)?Map\b|\b(?:unordered_)?map\b/.test(code)) kinds.add("dict");
        if (/\b(?:Hash|Tree|Linked\w*)?Set\b|\b(?:unordered_)?set\b/.test(code)) kinds.add("set");
    }
    return wrapFacts({
        kinds: [...kinds],
        calls,
        defines: [...bodies.map(b => b.name), ...classes],
        recursive: bodies.filter(b => new RegExp(`(?:^|[^\\w.]|\\b(?:self|this)\\s*\\.\\s*)${b.name}\\s*\\(`).test(b.body)).map(b => b.name),
        nested: hasNestedLoop(code, language)
    });
}

function parseRule(text) {
    let raw = text.trim();
    let negate = false;
    while (/^not\s+/i.test(raw)) {
        negate = !negate;
        raw = raw.replace(/^not\s+/i, "");
    }
    let m;
    if ((m = raw.match(/^uses\s+(?:a\s+|an\s+)?(.+)$/i))) {
        let what = m[1].trim();
        const key = what.toLowerCase().replace(/^list comprehension$/, "comprehension").replace(/^(?:dictionary|hash ?map|map)$/, "dict").replace(/^nested loops$/, "nested loop").replace(/^loops$/, "loop").replace(/^(for|while) loop$/, "$1");
        if (CONSTRUCTS[key]) return { negate, type: "construct", what: key };
        what = key === "for" || key === "while" ? key : what;
        if (/\s/.test(what)) throw new Error(`"uses ${what}" is not something the checker knows`);
        return { negate, type: "token", what };
    }
    if ((m = raw.match(/^calls\s+([A-Za-z_]\w*)(?:\(\))?$/i))) return { negate, type: "calls", what: m[1] };
    if ((m = raw.match(/^defines\s+([A-Za-z_]\w*)(?:\(\))?$/i))) return { negate, type: "defines", what: m[1] };
    if ((m = raw.match(/^order:\s*(.+)$/i))) {
        return { negate, type: "order", steps: m[1].split(/\s+/).map(step => (step === "||" || step === "|" ? [step] : step.split("|")).filter(Boolean).map(codeTokens)) };
    }
    if ((m = raw.match(/^regex:\s*(.+)$/i))) {
        try {
            return { negate, type: "regex", re: new RegExp(m[1], "m") };
        } catch {
            throw new Error(`"${m[1]}" is not a valid regular expression`);
        }
    }
    throw new Error(`"${text}" is not a checkpoint. Start it with uses, calls, defines, order: or regex:`);
}

export function parseRuleLine(line) {
    return String(line).split(/\s+&&\s+/).map(parseRule);
}

function ruleHolds(rule, facts, code, tokens) {
    let ok = false;
    if (rule.type === "construct") ok = Boolean(CONSTRUCTS[rule.what](facts));
    else if (rule.type === "token") ok = /^\w+$/.test(rule.what) ? facts.has(rule.what) : tokens.includes(rule.what);
    else if (rule.type === "calls") ok = facts.calls.includes(rule.what);
    else if (rule.type === "defines") ok = facts.defines.includes(rule.what);
    else if (rule.type === "regex") ok = rule.re.test(code);
    else if (rule.type === "order") {
        let at = 0;
        ok = rule.steps.every(alts => {
            for (let i = at; i < tokens.length; i += 1) {
                const alt = alts.find(seq => seq.every((t, k) => tokens[i + k] === t));
                if (alt) { at = i + alt.length; return true; }
            }
            return false;
        });
    }
    return rule.negate ? !ok : ok;
}

// Any line that holds is enough. Also says whether it held only because
// something is absent (which an empty program satisfies too).
function linesHold(lines, facts, code, tokens) {
    let onlyAbsence = false;
    for (const line of linesOf(lines)) {
        let rules;
        try {
            rules = parseRuleLine(line);
        } catch {
            continue;
        }
        if (rules.every(r => ruleHolds(r, facts, code, tokens))) {
            if (rules.some(r => !r.negate)) return { ok: true, onlyAbsence: false };
            onlyAbsence = true;
        }
    }
    return { ok: onlyAbsence, onlyAbsence };
}

const sameCode = (a, b, language) => stripCode(a, language).replace(/\s+/g, "") === stripCode(b, language).replace(/\s+/g, "");

// `run` is what the code runner returned ({ facts, syntaxError, tests }), or
// null when the code could not be run.
export function gradeCode(part, source, run = null) {
    const language = part.language || "python";
    const code = stripCode(source, language);
    const blank = !code.trim() || Boolean(part.starter?.trim() && sameCode(source, part.starter, language));
    const result = { kind: "code", items: [], flaws: [], notes: [], blank };
    const facts = run?.facts ? wrapFacts(run.facts) : codeFacts(source, language);
    const tokens = codeTokens(code);
    const tests = part.tests || [];
    let progress = false;

    tests.forEach((test, i) => {
        const points = num(test.points, 1);
        const outcome = run?.tests?.[i];
        const item = { type: "test", label: test.name || (test.call ? test.call : `Test ${i + 1}`), points, earned: 0, status: "missed", note: "" };
        if (!RUNNABLE.has(language) || (!run && !blank)) {
            return; // not run: left out of the total
        } else if (blank) { /* nothing to run */ } else if (run.syntaxError) {
            item.note = "The code did not run.";
        } else if (outcome) {
            const share = outcome.status === "pass" ? 1 : outcome.status === "format" ? 0.5 : 0;
            item.earned = round(points * share);
            item.status = share === 1 ? "full" : share ? "partial" : "missed";
            item.note = outcome.message || "";
            item.got = outcome.got;
            item.expected = outcome.status === "pass" ? undefined : test.expected;
            if (share) progress = true;
        }
        result.items.push(item);
    });
    if (!run && tests.length && !blank) {
        result.notes.push(RUNNABLE.has(language)
            ? "The code could not be run here, so only the method was marked. Reload the page to try again."
            : `${LANGUAGES[language] || "This language"} is not run on the site, so only the method was marked. Check the output yourself: ${tests.slice(0, 3).map(t => `${t.call || `input ${JSON.stringify(t.stdin || "")}`} should give ${t.expected}`).join("; ")}.`);
    }

    const checks = (part.checkpoints || []).map(cp => ({ cp, held: blank ? { ok: false } : linesHold(cp.rules, facts, code, tokens) }));
    if (checks.some(c => c.held.ok && !c.held.onlyAbsence)) progress = true;
    for (const { cp, held } of checks) {
        const ok = held.ok && (progress || !held.onlyAbsence);
        const points = num(cp.points, 1);
        result.items.push({ type: "checkpoint", label: cp.label || "Checkpoint", points, earned: ok ? points : 0, status: ok ? "full" : "missed", note: ok ? "" : (cp.hint || "") });
    }

    if (!blank) {
        if (run?.syntaxError) result.flaws.push({ message: `Syntax error${run.syntaxError.line ? ` on line ${run.syntaxError.line}` : ""}: ${run.syntaxError.message}`, penalty: 0 });
        for (const flaw of part.flaws || []) {
            if (linesHold(flaw.match, facts, code, tokens).ok) result.flaws.push({ message: flaw.message, penalty: Math.max(0, num(flaw.penalty)) });
        }
        result.flaws.push(...automaticFlaws(part, facts, run, result));
    }
    return finish(result);
}

function automaticFlaws(part, facts, run, result) {
    const flaws = [];
    const add = message => flaws.push({ message, penalty: 0 });
    const language = part.language || "python";
    const wanted = codeFacts(part.solution || "", language).defines
        .filter(name => (part.tests || []).some(t => new RegExp(`(?:^|[^\\w.])${name}\\s*\\(`).test(t.call || "")));
    for (const name of wanted) {
        if (facts.defines.includes(name)) continue;
        const close = facts.defines.find(d => d.toLowerCase().replace(/_/g, "") === name.toLowerCase().replace(/_/g, ""));
        add(close ? `The question asks for "${name}", but your code calls it "${close}".` : `Your code never defines "${name}", which the question asks for.`);
    }
    if (!run || run.syntaxError) return flaws;
    const outcomes = run.tests || [];
    if (outcomes.some(o => o.printed)) add("The function prints its answer instead of returning it. Use return so other code can use the result.");
    if (outcomes.some(o => o.status === "timeout")) add("The code never finished on at least one test. Look for a loop or recursion whose stopping condition is never reached.");
    else if (outcomes.some(o => o.status === "steps")) add("The answer takes far more steps than it should on a large input. A more efficient method is expected.");
    for (const u of facts.unusedParams || []) {
        if (wanted.includes(u.name)) add(`"${u.name}" never uses its parameter${u.params.length > 1 ? "s" : ""} ${u.params.join(", ")}, so it cannot work for every input.`);
    }
    if ((part.tests || []).some(t => !t.call && String(t.stdin || "").trim()) && !facts.calls.includes("input") && !facts.has("stdin") && !facts.kinds.includes("sys")) {
        add("The program never reads its input.");
    }
    const tests = result.items.filter(i => i.type === "test");
    const missedMethod = result.items.filter(i => i.type === "checkpoint" && i.status === "missed");
    if (tests.length && tests.every(i => i.status === "full") && missedMethod.length) {
        add("The output is right, but the method is not the one the question asks for (see the method checks).");
    }
    return flaws;
}

// ---------------------------------------------------------------- questions

export function partPoints(part) {
    const list = part.kind === "code"
        ? [...(RUNNABLE.has(part.language || "python") ? part.tests || [] : []), ...(part.checkpoints || [])]
        : (part.ideas || []);
    return round(list.reduce((n, x) => n + num(x.points, 1), 0));
}

export function questionPoints(question) {
    return round((question.parts || []).reduce((n, p) => n + partPoints(p), 0));
}

// answers: one string per part. runCode(part, source) returns the runner's
// result, or null when the code cannot be run.
export async function gradeQuestion(question, answers, { profile = EMPTY_PROFILE, runCode = null } = {}) {
    const parts = [];
    for (const [i, part] of (question.parts || []).entries()) {
        const answer = String(answers[i] ?? "");
        if (part.kind !== "code") {
            parts.push(gradeText(part, answer, profile));
            continue;
        }
        let run = null;
        const attempted = stripCode(answer, part.language).trim() && !(part.starter?.trim() && sameCode(answer, part.starter, part.language));
        if (attempted && runCode && RUNNABLE.has(part.language || "python")) {
            try {
                run = await runCode(part, answer);
            } catch (err) {
                console.error("CODE RUN ERROR:", err);
            }
        }
        parts.push(gradeCode(part, answer, run));
    }
    const earned = round(parts.reduce((n, p) => n + p.earned, 0));
    const possible = round(parts.reduce((n, p) => n + p.possible, 0));
    return { parts, earned, possible, pct: possible ? Math.round((earned / possible) * 100) : 0 };
}

// Problems in a question that would stop it from being marked properly.
export function checkQuestion(question, profile = EMPTY_PROFILE) {
    const problems = [];
    if (!String(question.prompt || "").trim() && !(question.parts || []).some(p => String(p.prompt || "").trim())) problems.push("Write the question.");
    if (!(question.parts || []).length) problems.push("Add at least one part.");
    (question.parts || []).forEach((part, i) => {
        const where = question.parts.length > 1 ? `Part ${partLetter(i)}: ` : "";
        const tryLines = (lines, parse, what) => {
            const list = linesOf(lines);
            if (!list.length) problems.push(`${where}${what} has nothing to look for.`);
            for (const line of list) {
                try { parse(line); } catch (err) { problems.push(`${where}${what}: ${err.message}.`); }
            }
        };
        if (partPoints(part) <= 0) problems.push(`${where}${part.kind === "code" ? "add at least one test or method check" : "add at least one key idea"} worth points.`);
        if (part.kind === "code") {
            (part.checkpoints || []).forEach(c => tryLines(c.rules, parseRuleLine, `Method check "${c.label || "?"}"`));
            (part.flaws || []).forEach(f => tryLines(f.match, parseRuleLine, `Mistake "${f.message || "?"}"`));
            (part.tests || []).forEach((t, k) => {
                if (!String(t.expected ?? "").trim()) problems.push(`${where}test ${k + 1} needs an expected result.`);
            });
            if (!RUNNABLE.has(part.language || "python") && !(part.checkpoints || []).length) {
                problems.push(`${where}${LANGUAGES[part.language] || "This language"} is not run on the site, so add method checks.`);
            }
            if (!String(part.solution || "").trim()) problems.push(`${where}add the best solution.`);
        } else {
            const phrase = line => parsePhrase(line, profile);
            (part.ideas || []).forEach(idea => {
                tryLines(idea.accept, phrase, `Idea "${idea.label || "?"}"`);
                if (linesOf(idea.partial).length) tryLines(idea.partial, phrase, `Idea "${idea.label || "?"}" (half marks)`);
            });
            (part.flaws || []).forEach(f => tryLines(f.match, phrase, `Mistake "${f.message || "?"}"`));
            if (!String(part.modelAnswer || "").trim()) problems.push(`${where}add a model answer.`);
        }
    });
    return problems;
}

export function partLetter(index) {
    return String.fromCharCode(97 + (index % 26));
}
