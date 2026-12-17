// Copies lesson Markdown files into one or more courses' chapters.
//
//   node scripts/import-lessons.js "<course id>" <folder>                 (preview only)
//   node scripts/import-lessons.js "Stat 201,Stat 210" <folder> --write   (save)
//
// chNN.md goes to the chapter whose name starts with "Chapter NN" (mock
// quizzes are skipped). Files with no matching chapter are skipped, so one
// folder can serve several courses. Only the chapter's `lesson` field is
// changed; questions, flip cards and reference notes are left alone.
const fs = require("fs");
const path = require("path");
const { DynamoDBClient, ListTablesCommand } = require("@aws-sdk/client-dynamodb");
const { DynamoDBDocumentClient, QueryCommand, ScanCommand, UpdateCommand, PutCommand, GetCommand } = require("@aws-sdk/lib-dynamodb");
const { randomUUID } = require("node:crypto");

const MAX_LESSON_BYTES = 350_000;

function loadDotEnv(envPath) {
    if (!fs.existsSync(envPath)) return;
    for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith("#")) continue;
        const eq = t.indexOf("=");
        if (eq < 0) continue;
        const k = t.slice(0, eq).trim();
        if (k && process.env[k] === undefined) process.env[k] = t.slice(eq + 1).trim();
    }
}

async function main() {
    const [courseArg, folder, flag] = process.argv.slice(2);
    if (!courseArg || !folder) {
        console.error('Usage: node scripts/import-lessons.js "<course id>[,<course id>...]" <folder> [--write]');
        process.exit(1);
    }
    const write = flag === "--write";
    loadDotEnv(path.join(__dirname, "..", "..", ".env"));
    process.env.AWS_REGION = process.env.AWS_REGION || "eu-central-1";
    const raw = new DynamoDBClient({ region: process.env.AWS_REGION });
    const db = DynamoDBDocumentClient.from(raw);
    let table = process.env.COURSES_TABLE;
    if (!table) {
        const names = (await raw.send(new ListTablesCommand({}))).TableNames || [];
        table = names.find((n) => n.includes("CoursesTable"));
    }
    if (!table) throw new Error("Could not find the courses table");

    const files = fs.readdirSync(folder).filter((f) => /^ch\d+\.md$/i.test(f)).sort();
    const courseIds = courseArg.split(",").map((c) => c.trim()).filter(Boolean);
    const updatedCourses = [];

    for (const courseId of courseIds) {
        const course = (await db.send(new GetCommand({ TableName: table, Key: { id: courseId } }))).Item;
        if (!course) throw new Error(`No course with id "${courseId}"`);

        // Find this course's chapter items.
        const chapters = [];
        let ExclusiveStartKey;
        do {
            const page = await db.send(new ScanCommand({
                TableName: table,
                FilterExpression: "courseId = :c AND contentType = :t",
                ExpressionAttributeValues: { ":c": courseId, ":t": "chapter" },
                ExclusiveStartKey
            }));
            chapters.push(...(page.Items || []));
            ExclusiveStartKey = page.LastEvaluatedKey;
        } while (ExclusiveStartKey);
        chapters.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

        // chNN.md goes to the chapter named "Chapter NN: ...". Mock quizzes never get a lesson.
        const byNumber = new Map();
        for (const ch of chapters) {
            const m = String(ch.name || "").match(/^\s*Chapter\s+(\d+)\b/i);
            if (m && !/mock/i.test(ch.name)) byNumber.set(Number(m[1]), ch);
        }

        console.log(`\nCourse: ${courseId}  (table ${table})`);
        let saved = 0;
        for (const file of files) {
            const num = Number(file.match(/\d+/)[0]);
            const ch = byNumber.get(num);
            if (!ch) {
                console.log(`  ${file}  ->  (no matching chapter, skipped)`);
                continue;
            }
            const text = fs.readFileSync(path.join(folder, file), "utf8").replace(/\r\n/g, "\n").trim();
            const bytes = Buffer.byteLength(text, "utf8");
            if (bytes > MAX_LESSON_BYTES) throw new Error(`${file} is too large (${bytes} bytes)`);
            console.log(`  ${file}  ->  ${ch.name}  (${bytes} bytes${ch.lesson ? ", replaces existing lesson" : ""})`);
            if (write) {
                await db.send(new UpdateCommand({
                    TableName: table,
                    Key: { id: ch.id },
                    UpdateExpression: "SET lesson = :l",
                    ExpressionAttributeValues: { ":l": text }
                }));
            }
            saved++;
        }
        if (saved) updatedCourses.push([courseId, saved]);
    }
    if (!write) {
        console.log("\nPreview only. Add --write to save.");
        return;
    }
    const now = new Date().toISOString();
    // New updatedAt makes browsers drop their cached copy of each course.
    for (const [courseId] of updatedCourses) {
        await db.send(new UpdateCommand({
            TableName: table, Key: { id: courseId },
            UpdateExpression: "SET updatedAt = :u", ExpressionAttributeValues: { ":u": now }
        }));
    }
    // Tells running backends to reload the table.
    await db.send(new PutCommand({
        TableName: table,
        Item: { id: "__content_version__", type: "course-content", contentType: "version", courseId: "__content_version__", version: randomUUID(), updatedAt: now }
    }));
    console.log(`\nSaved: ${updatedCourses.map(([c, n]) => `${c} (${n} lessons)`).join(", ") || "nothing"}.`);
}

main().catch((err) => { console.error(err.message || err); process.exit(1); });
