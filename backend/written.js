// Written and coding questions: each has one or more parts, and each part has
// what the browser needs to mark it (key ideas and mistakes for text; tests
// and method checks for code). Marking itself happens in frontend/grader.js.

const LANGUAGES = new Set(["python", "java", "cpp", "c", "javascript", "matlab", "sql", "pseudocode"]);
const MAX_PARTS = 12;
const MAX_ROWS = 40;
const MAX_QUESTION_BYTES = 200_000;

const isObject = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isText = value => value === undefined || value === null || typeof value === "string";
const text = value => (typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "");
// Code and expected output keep their leading spaces.
const code = value => (typeof value === "string" ? value.replace(/\r\n?/g, "\n").replace(/\s+$/, "") : "");

function validateRows(rows, name, textFields, numberFields) {
    if (rows === undefined) return null;
    if (!Array.isArray(rows)) return `Written question ${name} must be a list`;
    if (rows.length > MAX_ROWS) return `Written question has too many ${name} (max ${MAX_ROWS})`;
    for (const row of rows) {
        if (!isObject(row)) return `Written question ${name} are invalid`;
        if (textFields.some(field => !isText(row[field]))) return `Written question ${name} must contain text`;
        for (const field of numberFields) {
            const value = row[field];
            if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0)) {
                return `Written question ${name}: ${field} must be a number, 0 or more`;
            }
        }
    }
    return null;
}

function validatePart(part) {
    if (!isObject(part)) return "Invalid written question part";
    if (part.kind !== "text" && part.kind !== "code") return "Written question part must be text or code";
    if (!isText(part.prompt)) return "Written question part prompt must be text";
    if (part.kind === "text") {
        if (!isText(part.modelAnswer)) return "Written question model answer must be text";
        if (part.ordered !== undefined && typeof part.ordered !== "boolean") return "Written question ordered must be true or false";
        if (!Array.isArray(part.ideas) || !part.ideas.length) return "Written question part needs at least one key idea";
        return validateRows(part.ideas, "ideas", ["label", "accept", "partial"], ["points"])
            || validateRows(part.flaws, "mistakes", ["message", "match"], ["penalty"]);
    }
    if (!LANGUAGES.has(part.language)) return "Written question has an unknown programming language";
    if (!isText(part.starter) || !isText(part.solution)) return "Written question code must be text";
    if (!(part.tests || []).length && !(part.checkpoints || []).length) return "Coding part needs at least one test or method check";
    return validateRows(part.tests, "tests", ["name", "call", "stdin", "expected"], ["points", "maxSteps"])
        || validateRows(part.checkpoints, "method checks", ["label", "rules", "hint"], ["points"])
        || validateRows(part.flaws, "mistakes", ["message", "match"], ["penalty"]);
}

function validateWritten(question) {
    if (!isObject(question)) return "Invalid written question";
    if (typeof question.id !== "string" || !question.id.trim() || question.id.length > 80) return "Written question id is required";
    if (!isText(question.prompt)) return "Written question prompt must be text";
    if (!["easy", "medium", "hard"].includes(question.difficulty)) return "Written question difficulty must be easy, medium, or hard";
    if (!Array.isArray(question.parts) || !question.parts.length) return "Written question needs at least one part";
    if (question.parts.length > MAX_PARTS) return `Written question has too many parts (max ${MAX_PARTS})`;
    if (!text(question.prompt) && !question.parts.some(part => text(part?.prompt))) return "Written question text is required";
    for (const part of question.parts) {
        const error = validatePart(part);
        if (error) return error;
    }
    if (Buffer.byteLength(JSON.stringify(question), "utf8") > MAX_QUESTION_BYTES) return "Written question is too long";
    return null;
}

// undefined means "not sent": the caller keeps what is already saved.
function validateWrittenList(list) {
    if (list === undefined) return null;
    if (!Array.isArray(list)) return "Invalid chapter written questions";
    const ids = new Set();
    for (const question of list) {
        const error = validateWritten(question);
        if (error) return error;
        if (ids.has(question.id.trim())) return "Two written questions in the chapter have the same id";
        ids.add(question.id.trim());
    }
    return null;
}

function normalizePart(part) {
    const flaws = (part.flaws || []).map(f => ({ message: text(f.message), match: text(f.match), penalty: f.penalty ?? 0 }));
    if (part.kind === "text") {
        return {
            kind: "text",
            prompt: text(part.prompt),
            ordered: part.ordered === true,
            ideas: part.ideas.map(i => ({ label: text(i.label), points: i.points ?? 1, accept: text(i.accept), partial: text(i.partial) })),
            flaws,
            modelAnswer: text(part.modelAnswer)
        };
    }
    return {
        kind: "code",
        prompt: text(part.prompt),
        language: part.language,
        starter: code(part.starter),
        solution: code(part.solution),
        tests: (part.tests || []).map(t => ({
            name: text(t.name),
            call: code(t.call),
            stdin: code(t.stdin),
            expected: code(t.expected),
            points: t.points ?? 1,
            maxSteps: Math.round(t.maxSteps ?? 0)
        })),
        checkpoints: (part.checkpoints || []).map(c => ({ label: text(c.label), rules: text(c.rules), hint: text(c.hint), points: c.points ?? 1 })),
        flaws
    };
}

function normalizeWrittenList(list) {
    if (!Array.isArray(list)) return undefined;
    return list.map(question => ({
        id: question.id.trim(),
        prompt: text(question.prompt),
        difficulty: question.difficulty,
        parts: question.parts.map(normalizePart)
    }));
}

const MAX_GRADING_CHARS = 20_000;

function validateGrading(grading) {
    if (grading === undefined) return null;
    if (!isObject(grading) || !isText(grading.synonyms) || !isText(grading.keepApart)) return "Invalid course marking settings";
    if (text(grading.synonyms).length > MAX_GRADING_CHARS || text(grading.keepApart).length > MAX_GRADING_CHARS) return "Course marking settings are too long";
    return null;
}

function normalizeGrading(grading) {
    return isObject(grading) ? { synonyms: text(grading.synonyms), keepApart: text(grading.keepApart) } : undefined;
}

module.exports = { validateWrittenList, normalizeWrittenList, validateGrading, normalizeGrading };
