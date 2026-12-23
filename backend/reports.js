// "Report a problem" on a question or card. One report per student and
// question, kept in the feedback table so the admin page can list and clear
// them the way it does feedback.
const { createHash } = require("node:crypto");
const { PutCommand, UpdateCommand } = require("@aws-sdk/lib-dynamodb");
const { dayKey, hashUser } = require("./stats");

const KINDS = new Set(["mcq", "written", "card"]);
const REASONS = new Set(["wrong", "unclear", "display", "other"]);
const MAX_PER_DAY = 25;

function validateReport(body) {
    const text = (value, max) => typeof value === "string" && value.trim() && value.length <= max;
    if (!text(body.courseId, 200)) return "Invalid courseId";
    if (!text(body.chapterId, 200)) return "Invalid chapterId";
    if (!text(body.key, 300)) return "Invalid question key";
    if (!KINDS.has(body.kind)) return "Invalid report kind";
    if (!REASONS.has(body.reason)) return "Choose what is wrong";
    if (!text(body.question, 400)) return "Invalid question text";
    if (body.note !== undefined && (typeof body.note !== "string" || body.note.length > 600)) return "Keep the note under 600 characters";
    return null;
}

// False when this student has sent too many today.
async function saveReport(db, table, sub, body, now = new Date()) {
    const student = hashUser(sub);
    const day = dayKey(now);
    try {
        await db.send(new UpdateCommand({
            TableName: table,
            Key: { id: `__reportcount__#${day}#${student}` },
            UpdateExpression: "SET #type = :t ADD #n :one",
            ConditionExpression: "attribute_not_exists(#n) OR #n < :max",
            ExpressionAttributeNames: { "#type": "type", "#n": "n" },
            ExpressionAttributeValues: { ":t": "report-count", ":one": 1, ":max": MAX_PER_DAY }
        }));
    } catch (err) {
        if (err?.name === "ConditionalCheckFailedException") return false;
        throw err;
    }
    const courseId = body.courseId.trim();
    const chapterId = body.chapterId.trim();
    const group = createHash("sha256").update(JSON.stringify([courseId, chapterId, body.kind, body.key])).digest("hex").slice(0, 20);
    await db.send(new PutCommand({
        TableName: table,
        Item: {
            id: `__feedback__#report-${group}-${student}`,
            type: "report",
            group, courseId, chapterId,
            key: body.key,
            kind: body.kind,
            reason: body.reason,
            question: body.question.trim(),
            note: (body.note || "").trim(),
            submittedAt: now.toISOString()
        }
    }));
    return true;
}

module.exports = { validateReport, saveReport, MAX_PER_DAY };
