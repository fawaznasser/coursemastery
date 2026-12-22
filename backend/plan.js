// A course's study plan, kept with the course itself (not its chapters):
//   courses   courses worth mastering first: ["Basic Math"]
//   chapters  what a chapter relies on: { "ch-8": [{ courseId, chapterId }] }
//   mocks     chapters taken as a timed exam:
//             { "ch-17": { minutes, problems: { questionId: { points, chapters } } } }

const MAX_COURSES = 12;
const MAX_CHAPTERS = 200;
const MAX_LINKS = 12;
const MAX_PROBLEMS = 40;
const MAX_PLAN_BYTES = 100_000;

const isObject = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isId = value => typeof value === "string" && Boolean(value.trim()) && value.length <= 200;
const isIdList = (value, max) => Array.isArray(value) && value.length <= max && value.every(isId);

function validatePlan(plan) {
    if (plan === undefined) return null;
    if (!isObject(plan)) return "Invalid study plan";
    if (Buffer.byteLength(JSON.stringify(plan), "utf8") > MAX_PLAN_BYTES) return "The study plan is too long";
    if (plan.courses !== undefined && !isIdList(plan.courses, MAX_COURSES)) return `Recommended courses must be a list of course ids (max ${MAX_COURSES})`;
    for (const name of ["chapters", "mocks"]) {
        if (plan[name] === undefined) continue;
        if (!isObject(plan[name])) return `Invalid study plan ${name}`;
        const keys = Object.keys(plan[name]);
        if (keys.length > MAX_CHAPTERS || !keys.every(isId)) return `Invalid study plan ${name}`;
    }
    for (const links of Object.values(plan.chapters || {})) {
        if (!Array.isArray(links) || links.length > MAX_LINKS) return `A chapter can have at most ${MAX_LINKS} linked chapters`;
        if (!links.every(link => isObject(link) && isId(link.courseId) && isId(link.chapterId))) return "Each linked chapter needs a course id and a chapter id";
    }
    for (const mock of Object.values(plan.mocks || {})) {
        if (!isObject(mock) || !Number.isInteger(mock.minutes) || mock.minutes < 1 || mock.minutes > 600) return "Timed exam minutes must be a whole number from 1 to 600";
        if (mock.problems === undefined) continue;
        if (!isObject(mock.problems) || Object.keys(mock.problems).length > MAX_PROBLEMS) return "Invalid timed exam problems";
        for (const problem of Object.values(mock.problems)) {
            if (!isObject(problem)) return "Invalid timed exam problems";
            if (problem.points !== undefined && (typeof problem.points !== "number" || !(problem.points > 0) || problem.points > 1000)) return "Timed exam points must be above 0";
            if (problem.chapters !== undefined && !isIdList(problem.chapters, MAX_LINKS)) return "Invalid timed exam chapters";
        }
    }
    return null;
}

// undefined means "not sent": the caller keeps what is already saved.
function normalizePlan(plan) {
    if (!isObject(plan)) return undefined;
    const ids = list => [...new Set((list || []).map(id => id.trim()))];
    const chapters = {};
    for (const [chapterId, links] of Object.entries(plan.chapters || {})) {
        const seen = new Set();
        const kept = links
            .map(link => ({ courseId: link.courseId.trim(), chapterId: link.chapterId.trim() }))
            .filter(link => {
                const key = JSON.stringify(link);
                return !seen.has(key) && seen.add(key);
            });
        if (kept.length) chapters[chapterId.trim()] = kept;
    }
    const mocks = {};
    for (const [chapterId, mock] of Object.entries(plan.mocks || {})) {
        mocks[chapterId.trim()] = {
            minutes: mock.minutes,
            problems: Object.fromEntries(Object.entries(mock.problems || {}).map(([id, p]) => [id, {
                ...(p.points === undefined ? {} : { points: p.points }),
                chapters: ids(p.chapters)
            }]))
        };
    }
    return { courses: ids(plan.courses), chapters, mocks };
}

module.exports = { validatePlan, normalizePlan };
