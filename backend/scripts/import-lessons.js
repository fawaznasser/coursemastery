// Copies lesson Markdown files into a course's chapters.
//
//   node scripts/import-lessons.js "<course id>" <folder>            (preview only)
//   node scripts/import-lessons.js "<course id>" <folder> --write    (save)
//
// Files are matched to chapters in order: ch01.md -> first chapter,
// ch02.md -> second chapter, and so on. Only the chapter's `lesson` field is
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
    const [courseId, folder, flag] = process.argv.slice(2);
    if (!courseId || !folder) {
        console.error('Usage: node scripts/import-lessons.js "<course id>" <folder> [--write]');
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

    const files = fs.readdirSync(folder).filter((f) => /\.md$/i.test(f)).sort();
    if (files.length > chapters.length) throw new Error(`${files.length} files but only ${chapters.length} chapters`);

    console.log(`Course: ${courseId}  (table ${table})`);
    for (let i = 0; i < files.length; i++) {
        const text = fs.readFileSync(path.join(folder, files[i]), "utf8").replace(/\r\n/g, "\n").trim();
        const bytes = Buffer.byteLength(text, "utf8");
        if (bytes > MAX_LESSON_BYTES) throw new Error(`${files[i]} is too large (${bytes} bytes)`);
        const ch = chapters[i];
        console.log(`  ${files[i]}  ->  ${ch.name}  (${bytes} bytes${ch.lesson ? ", replaces existing lesson" : ""})`);
        if (write) {
            await db.send(new UpdateCommand({
                TableName: table,
                Key: { id: ch.id },
                UpdateExpression: "SET lesson = :l",
                ExpressionAttributeValues: { ":l": text }
            }));
        }
    }
    if (!write) {
        console.log("\nPreview only. Add --write to save.");
        return;
    }
    const now = new Date().toISOString();
    // New updatedAt makes browsers drop their cached copy of this course.
    await db.send(new UpdateCommand({
        TableName: table, Key: { id: courseId },
        UpdateExpression: "SET updatedAt = :u", ExpressionAttributeValues: { ":u": now }
    }));
    // Tells running backends to reload the table.
    await db.send(new PutCommand({
        TableName: table,
        Item: { id: "__content_version__", type: "course-content", contentType: "version", courseId: "__content_version__", version: randomUUID(), updatedAt: now }
    }));
    console.log(`\nSaved ${files.length} lessons.`);
}

main().catch((err) => { console.error(err.message || err); process.exit(1); });
