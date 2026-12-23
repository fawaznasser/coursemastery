const {
    DynamoDBClient
} = require("@aws-sdk/client-dynamodb");

const {
    DynamoDBDocumentClient,
    GetCommand,
    PutCommand
} = require("@aws-sdk/lib-dynamodb");

const { user, admin } = require("./auth");
const student = require("./student");

const ddbClient = new DynamoDBClient({});
const db = DynamoDBDocumentClient.from(ddbClient);
const TABLE = process.env.TABLE;

function cors() {
    return {
        "Access-Control-Allow-Origin": process.env.ALLOWED_ORIGIN || "*",
        "Access-Control-Allow-Headers": "Authorization,Content-Type",
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Vary": "Origin"
    };
}

// Checklist items a student marked as known, per lesson chapter.
const MAX_LESSON_CHECKS = 500;
const MAX_LESSON_CHAPTERS = 200;
// Questions a student got wrong and has not yet answered correctly, per chapter.
const MAX_MISTAKES_PER_CHAPTER = 400;
const MAX_MISTAKE_CHAPTERS = 80;
// Best mark per written question, keyed "chapterId:questionId".
const MAX_WRITTEN_SCORES = 2000;
// The last answers in each chapter as a string of 1 (right) and 0 (wrong),
// newest last. Used to judge which base chapters need polishing.
const RECENT_ANSWERS = 30;
const MAX_RECENT_CHAPTERS = 300;

function validateProgress(body) {
    const hasProgress = body.completed !== undefined || body.progressPct !== undefined;
    const hasActiveChapter = body.activeChapterId !== undefined;
    const hasLessonChecks = body.lessonChecks !== undefined;
    const hasMistakes = body.mistakes !== undefined;
    const hasWrittenScore = body.writtenScore !== undefined;
    const hasAnswer = body.answer !== undefined;

    if (!hasProgress && !hasActiveChapter && !hasLessonChecks && !hasMistakes && !hasWrittenScore && !hasAnswer) return "No progress update provided";
    if (hasAnswer) {
        const a = body.answer;
        if (!a || typeof a !== "object" || typeof a.correct !== "boolean") return "Invalid answer";
        if (typeof a.chapterId !== "string" || !a.chapterId.trim() || a.chapterId.length > 200) return "Invalid answer chapterId";
    }
    if (hasWrittenScore) {
        const w = body.writtenScore;
        if (!w || typeof w !== "object") return "Invalid writtenScore";
        if (typeof w.key !== "string" || !w.key.trim() || w.key.length > 300) return "Invalid writtenScore key";
        if (!Number.isInteger(w.pct) || w.pct < 0 || w.pct > 100) return "writtenScore pct must be 0-100";
    }
    if (hasMistakes) {
        const m = body.mistakes;
        if (!m || typeof m !== "object") return "Invalid mistakes";
        if (typeof m.chapterId !== "string" || !m.chapterId.trim() || m.chapterId.length > 200) return "Invalid mistakes chapterId";
        if (!Array.isArray(m.keys) || m.keys.length > MAX_MISTAKES_PER_CHAPTER
            || m.keys.some((k) => typeof k !== "string" || !k || k.length > 32)) {
            return "Invalid mistakes list";
        }
    }
    if (hasLessonChecks) {
        const checks = body.lessonChecks;
        if (!checks || typeof checks !== "object") return "Invalid lessonChecks";
        if (typeof checks.chapterId !== "string" || !checks.chapterId.trim() || checks.chapterId.length > 200) {
            return "Invalid lessonChecks chapterId";
        }
        if (!Array.isArray(checks.known) || checks.known.length > MAX_LESSON_CHECKS
            || checks.known.some((k) => typeof k !== "string" || !k || k.length > 32)) {
            return "Invalid lessonChecks known list";
        }
    }
    if (hasProgress) {
        if (typeof body.completed !== "boolean") return "Invalid completed";
        if (typeof body.progressPct !== "number") return "Invalid progressPct";
        if (body.progressPct < 0 || body.progressPct > 100) return "progressPct must be 0-100";
    }
    if (body.chapterId !== undefined && body.chapterId !== null && typeof body.chapterId !== "string") {
        return "Invalid chapterId";
    }
    if (body.activeChapterId !== undefined && body.activeChapterId !== null && typeof body.activeChapterId !== "string") {
        return "Invalid activeChapterId";
    }
    if (body.understandingPct !== undefined) {
        if (typeof body.understandingPct !== "number" || body.understandingPct < 0 || body.understandingPct > 100) {
            return "understandingPct must be 0-100";
        }
    }
    for (const field of ["answeredCount", "totalQuestions"]) {
        if (body[field] !== undefined && (!Number.isInteger(body[field]) || body[field] < 0)) {
            return `${field} must be a non-negative integer`;
        }
    }
    return null;
}

function progressDetails(body, updatedAt) {
    const details = {
        completed: body.completed,
        progressPct: body.progressPct,
        updatedAt
    };
    if (body.understandingPct !== undefined) details.understandingPct = body.understandingPct;
    if (body.answeredCount !== undefined) details.answeredCount = body.answeredCount;
    if (body.totalQuestions !== undefined) details.totalQuestions = body.totalQuestions;
    return details;
}

exports.handler = async (event) => {
    try {
        if (event.httpMethod === "OPTIONS") {
            return { statusCode: 200, headers: cors(), body: "" };
        }

        const u = user(event);
        const courseId = event.pathParameters?.courseId;

        if (!courseId) {
            return {
                statusCode: 400,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify({ message: "Missing courseId" })
            };
        }

        // Ids like "__me__" hold the student's own page, not a course.
        if (courseId.startsWith("__")) {
            let isAdmin = true;
            try { admin(u); } catch { isAdmin = false; }
            const result = await student.handle({
                db, table: TABLE, sub: u.sub, isAdmin, id: courseId, method: event.httpMethod,
                query: event.queryStringParameters,
                body: event.httpMethod === "POST" ? (JSON.parse(event.body || "{}") || {}) : null
            });
            return {
                statusCode: result ? 200 : 404,
                headers: { ...cors(), "Content-Type": "application/json", "Cache-Control": "no-store" },
                body: JSON.stringify(result || { message: "Not found" })
            };
        }

        if (event.httpMethod === "GET") {
            const r = await db.send(new GetCommand({
                TableName: TABLE,
                Key: { userId: u.sub, courseId }
            }));

            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify(r.Item || {})
            };
        }

        const body = JSON.parse(event.body || "{}");
        const error = validateProgress(body);
        if (error) {
            return {
                statusCode: 400,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify({ message: error })
            };
        }

        const currentResult = await db.send(new GetCommand({
            TableName: TABLE,
            Key: { userId: u.sub, courseId }
        }));
        const updatedAt = new Date().toISOString();
        const progress = {
            ...(currentResult.Item || {}),
            userId: u.sub,
            courseId,
            updatedAt
        };

        if (body.activeChapterId !== undefined) {
            progress.activeChapterId = body.activeChapterId && body.activeChapterId.trim()
                ? body.activeChapterId.trim()
                : null;
        }

        if (body.completed !== undefined) {
            const details = progressDetails(body, updatedAt);
            const chapterId = typeof body.chapterId === "string" ? body.chapterId.trim() : "";
            if (chapterId) {
                progress.chapterProgress = {
                    ...(progress.chapterProgress || {}),
                    [chapterId]: details
                };
            } else {
                Object.assign(progress, details);
            }
        }

        if (body.lessonChecks !== undefined) {
            const chapterId = body.lessonChecks.chapterId.trim();
            const next = { ...(progress.lessonChecks || {}), [chapterId]: [...new Set(body.lessonChecks.known)] };
            if (Object.keys(next).length > MAX_LESSON_CHAPTERS) {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Too many lesson checklists" })
                };
            }
            progress.lessonChecks = next;
        }

        if (body.mistakes !== undefined) {
            const chapterId = body.mistakes.chapterId.trim();
            const next = { ...(progress.mistakes || {}) };
            const keys = [...new Set(body.mistakes.keys)];
            if (keys.length) next[chapterId] = keys; else delete next[chapterId];
            if (Object.keys(next).length > MAX_MISTAKE_CHAPTERS) {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Too many chapters with mistakes" })
                };
            }
            progress.mistakes = next;
        }

        if (body.answer !== undefined) {
            const chapterId = body.answer.chapterId.trim();
            const saved = progress.recentAnswers || {};
            // Never refuse the save over this: a very long list just stops growing.
            if (saved[chapterId] !== undefined || Object.keys(saved).length < MAX_RECENT_CHAPTERS) {
                const line = `${saved[chapterId] || ""}${body.answer.correct ? "1" : "0"}`.slice(-RECENT_ANSWERS);
                progress.recentAnswers = { ...saved, [chapterId]: line };
            }
        }

        if (body.writtenScore !== undefined) {
            const key = body.writtenScore.key.trim();
            const saved = progress.writtenScores || {};
            if (saved[key] === undefined && Object.keys(saved).length >= MAX_WRITTEN_SCORES) {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Too many written question scores" })
                };
            }
            progress.writtenScores = { ...saved, [key]: Math.max(saved[key] || 0, body.writtenScore.pct) };
        }

        await db.send(new PutCommand({ TableName: TABLE, Item: progress }));

        return {
            statusCode: 200,
            headers: { ...cors(), "Content-Type": "application/json" },
            body: JSON.stringify(progress)
        };
    } catch (err) {
        const known = { Unauthorized: 401, Forbidden: 403 }[err];
        const statusCode = known || (err instanceof student.BadRequest ? 400 : 500);
        const message = known ? err : statusCode === 400 ? err.message : "Internal server error";
        if (statusCode === 500) console.error("PROGRESS ERROR:", err);

        return {
            statusCode,
            headers: { ...cors(), "Content-Type": "application/json" },
            body: JSON.stringify({ message })
        };
    }
};

exports._test = { validateProgress, progressDetails };
