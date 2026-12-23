// AWS SDK v3
const {
    DynamoDBClient
} = require("@aws-sdk/client-dynamodb");

const {
    DynamoDBDocumentClient,
    ScanCommand,
    PutCommand,
    GetCommand,
    DeleteCommand,
    BatchWriteCommand
} = require("@aws-sdk/lib-dynamodb");
const { randomUUID } = require("node:crypto");

const { user, admin } = require("./auth");
const { handOffIfTooLarge } = require("./largeResponse");
const stats = require("./stats");
const reports = require("./reports");
const { createUploadUrl, validateUploadRequest } = require("./media");
const { validateWrittenList, normalizeWrittenList, validateGrading, normalizeGrading } = require("./written");
const { validatePlan, normalizePlan } = require("./plan");

const ddbClient = new DynamoDBClient({});
const db = DynamoDBDocumentClient.from(ddbClient);
const TABLE = process.env.TABLE;
const FEEDBACK_TABLE = process.env.FEEDBACK_TABLE || TABLE;

function cors() {
    return {
        "Access-Control-Allow-Origin": process.env.ALLOWED_ORIGIN || "*",
        "Access-Control-Allow-Headers": "Authorization,Content-Type",
        "Access-Control-Allow-Methods": "GET,POST,PUT,DELETE,OPTIONS",
        "Vary": "Origin"
    };
}

function validateMcq(mcq) {
    if (!mcq || typeof mcq !== "object") return "Invalid MCQ";
    if (typeof mcq.question !== "string" || !mcq.question.trim()) return "MCQ question is required";
    if (!Array.isArray(mcq.options) || mcq.options.length < 2) return "MCQ needs at least 2 options";
    const badOption = mcq.options.some(o => typeof o !== "string" || !o.trim());
    if (badOption) return "MCQ options must be non-empty strings";
    if (!Number.isInteger(mcq.answerIndex)) return "MCQ answerIndex must be an integer";
    if (mcq.answerIndex < 0 || mcq.answerIndex >= mcq.options.length) return "MCQ answerIndex out of range";
    if (typeof mcq.difficulty !== "string") return "MCQ difficulty is required";
    if (mcq.explanation !== undefined && typeof mcq.explanation !== "string") return "MCQ explanation must be text";
    if (mcq.optionNotes !== undefined) {
        const notes = mcq.optionNotes;
        if (!Array.isArray(notes) || notes.length > mcq.options.length || notes.some(n => typeof n !== "string" || n.length > 600)) {
            return "MCQ optionNotes must be one short text per option";
        }
    }
    const d = mcq.difficulty.trim().toLowerCase();
    if (d !== "easy" && d !== "medium" && d !== "hard") return "MCQ difficulty must be easy, medium, or hard";
    return null;
}

// Why each wrong option is wrong, in the order of the options. Left out when
// nobody has written any.
function optionNotes(mcq) {
    const notes = Array.isArray(mcq.optionNotes) ? mcq.optionNotes.map(n => String(n ?? "").trim()) : [];
    return notes.some(Boolean) ? { optionNotes: mcq.options.map((_, i) => notes[i] || "") } : {};
}

function validateFlip(flip) {
    if (!flip || typeof flip !== "object") return "Invalid flip card";
    if (typeof flip.front !== "string" || !flip.front.trim()) return "Flip card front is required";
    if (typeof flip.back !== "string" || !flip.back.trim()) return "Flip card back is required";
    return null;
}

// Chapter lessons are Markdown with $...$ / $$...$$ LaTeX and image links.
// They share one DynamoDB item (400 KB max) with the chapter name and notes.
const MAX_LESSON_BYTES = 350_000;

function validateLesson(lesson) {
    if (lesson === undefined || lesson === null) return null;
    if (typeof lesson !== "string") return "Chapter lesson must be text";
    if (Buffer.byteLength(lesson, "utf8") > MAX_LESSON_BYTES) {
        return `Chapter lesson is too long (max ${Math.round(MAX_LESSON_BYTES / 1000)} KB). Split it or shorten it.`;
    }
    return null;
}

function normalizeLesson(lesson) {
    return typeof lesson === "string" ? lesson.replace(/\s+$/, "") : undefined;
}

function validateCourse(body) {
    if (!body || typeof body !== "object") return "Missing body";
    if (typeof body.id !== "string" || !body.id.trim()) return "Invalid id";
    if (typeof body.name !== "string" || !body.name.trim()) return "Invalid name";
    if (typeof body.description !== "string") return "Invalid description";

    const gradingError = validateGrading(body.grading);
    if (gradingError) return gradingError;
    const planError = validatePlan(body.plan);
    if (planError) return planError;

    if (!Array.isArray(body.chapters)) return "Invalid chapters";

    for (const chapter of body.chapters) {
        if (!chapter || typeof chapter !== "object") return "Invalid chapter";
        if (typeof chapter.name !== "string" || !chapter.name.trim()) return "Chapter name is required";
        if (chapter.reference !== undefined && typeof chapter.reference !== "string") return "Chapter reference must be text";
        const lessonError = validateLesson(chapter.lesson);
        if (lessonError) return lessonError;
        const writtenError = validateWrittenList(chapter.written);
        if (writtenError) return writtenError;

        if (chapter.mcqs !== undefined) {
            if (!Array.isArray(chapter.mcqs)) return "Invalid chapter MCQs";
            for (const mcq of chapter.mcqs) {
                const err = validateMcq(mcq);
                if (err) return err;
            }
        }

        if (chapter.flips !== undefined) {
            if (!Array.isArray(chapter.flips)) return "Invalid chapter flips";
            for (const flip of chapter.flips) {
                const err = validateFlip(flip);
                if (err) return err;
            }
        }
    }

    return null;
}

function validateChapter(chapter) {
    if (!chapter || typeof chapter !== "object") return "Invalid chapter";
    if (typeof chapter.name !== "string" || !chapter.name.trim()) return "Chapter name is required";
    if (chapter.reference !== undefined && typeof chapter.reference !== "string") return "Chapter reference must be text";
    const lessonError = validateLesson(chapter.lesson);
    if (lessonError) return lessonError;
    const writtenError = validateWrittenList(chapter.written);
    if (writtenError) return writtenError;

    if (chapter.mcqs !== undefined) {
        if (!Array.isArray(chapter.mcqs)) return "Invalid chapter MCQs";
        for (const mcq of chapter.mcqs) {
            const err = validateMcq(mcq);
            if (err) return err;
        }
    }

    if (chapter.flips !== undefined) {
        if (!Array.isArray(chapter.flips)) return "Invalid chapter flips";
        for (const flip of chapter.flips) {
            const err = validateFlip(flip);
            if (err) return err;
        }
    }

    return null;
}

function normalizeCourse(body) {
    const chapters = (body.chapters || []).map((ch, idx) => ({
        id: ch.id || `ch-${idx + 1}`,
        name: ch.name.trim(),
        reference: typeof ch.reference === "string" ? ch.reference.trim() : "",
        lesson: normalizeLesson(ch.lesson),
        written: normalizeWrittenList(ch.written),
        mcqs: (ch.mcqs || []).map(m => ({
            question: m.question.trim(),
            options: m.options.map(o => o.trim()),
            answerIndex: m.answerIndex,
            difficulty: String(m.difficulty || "easy").trim().toLowerCase(),
            explanation: typeof m.explanation === "string" ? m.explanation.trim() : "",
                ...optionNotes(m)
        })),
        flips: (ch.flips || []).map(f => ({
            front: f.front.trim(),
            back: f.back.trim()
        }))
    }));

    const grading = normalizeGrading(body.grading);
    const plan = normalizePlan(body.plan);
    return {
        id: body.id.trim(),
        name: body.name.trim(),
        description: body.description,
        ...(grading ? { grading } : {}),
        ...(plan ? { plan } : {}),
        chapters,
        updatedAt: new Date().toISOString()
    };
}

const SETTINGS_ID = "__site_settings__";

function defaultSettings() {
    return {
        id: SETTINGS_ID,
        type: "settings",
        ads: {
            hero: {
                enabled: true,
                eyebrow: "Admin Only Ad Placement",
                title: "Hero Banner Slot",
                description: "Use this area for featured promotions without disrupting the learning flow.",
                cta: "Campaign Preview",
                meta: "1200 x 240 recommended"
            },
            sidebar: {
                enabled: true,
                eyebrow: "Admin Only",
                title: "Sidebar Ad Slot",
                description: "Reserved for admin-managed campaigns, announcements, or partner banners.",
                cta: "Preview",
                meta: "Sponsored Placement"
            }
        },
        feedback: {
            enabled: true,
            promptAfterAnswers: 5,
            remindAfterDays: 14,
            title: "Help us improve CourseMastery",
            message: "Would you take a minute to tell us about your experience?"
        },
        updatedAt: null
    };
}

function normalizeAdBlock(block, fallback) {
    return {
        enabled: block?.enabled !== false,
        eyebrow: String(block?.eyebrow || fallback.eyebrow || "").trim(),
        title: String(block?.title || fallback.title || "").trim(),
        description: String(block?.description || fallback.description || "").trim(),
        cta: String(block?.cta || fallback.cta || "").trim(),
        meta: String(block?.meta || fallback.meta || "").trim(),
        imageUrl: typeof block?.imageUrl === "string" ? block.imageUrl.trim() : (fallback.imageUrl || "")
    };
}

function boundedInteger(value, fallback, minimum, maximum) {
    const parsed = Number(value);
    return Number.isInteger(parsed) ? Math.max(minimum, Math.min(maximum, parsed)) : fallback;
}

function normalizeFeedback(feedback, fallback = defaultSettings().feedback) {
    return {
        enabled: feedback?.enabled !== false,
        promptAfterAnswers: boundedInteger(feedback?.promptAfterAnswers, fallback.promptAfterAnswers, 1, 100),
        remindAfterDays: boundedInteger(feedback?.remindAfterDays, fallback.remindAfterDays, 1, 365),
        title: String(feedback?.title || fallback.title).trim().slice(0, 120),
        message: String(feedback?.message || fallback.message).trim().slice(0, 500)
    };
}

function validateFeedbackSubmission(body) {
    if (!body || typeof body !== "object") return "Invalid feedback";
    if (typeof body.fullName !== "string" || !body.fullName.trim()) return "Full name is required";
    if (body.fullName.trim().length > 120) return "Full name is too long";
    if (typeof body.email !== "string" || !body.email.trim()) return "Email is required";
    const email = body.email.trim();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return "Enter a valid email address";
    if (!Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5) return "Rating must be between 1 and 5 stars";
    if (body.comment !== undefined && typeof body.comment !== "string") return "Comment must be text";
    if (String(body.comment || "").trim().length > 2000) return "Comment is too long";
    return null;
}

function normalizeFeedbackSubmission(body) {
    return {
        fullName: body.fullName.trim(),
        email: body.email.trim().toLowerCase(),
        rating: body.rating,
        comment: String(body.comment || "").trim()
    };
}

function normalizeSettings(body) {
    const defaults = defaultSettings();
    return {
        id: SETTINGS_ID,
        type: "settings",
        ads: {
            hero: normalizeAdBlock(body?.ads?.hero, defaults.ads.hero),
            sidebar: normalizeAdBlock(body?.ads?.sidebar, defaults.ads.sidebar)
        },
        feedback: normalizeFeedback(body?.feedback, defaults.feedback),
        updatedAt: new Date().toISOString()
    };
}

function normalizeChapter(chapter, fallbackId) {
    return {
        id: String(chapter.id || fallbackId || "").trim() || `ch-${Date.now()}`,
        name: String(chapter.name || "").trim(),
        reference: typeof chapter.reference === "string" ? chapter.reference.trim() : "",
        lesson: normalizeLesson(chapter.lesson),
        written: normalizeWrittenList(chapter.written),
        mcqs: Array.isArray(chapter.mcqs)
            ? chapter.mcqs.map(m => ({
                question: m.question.trim(),
                options: m.options.map(o => o.trim()),
                answerIndex: m.answerIndex,
                difficulty: String(m.difficulty || "easy").trim().toLowerCase(),
                explanation: typeof m.explanation === "string" ? m.explanation.trim() : "",
                ...optionNotes(m)
            }))
            : [],
        flips: Array.isArray(chapter.flips)
            ? chapter.flips.map(f => ({
                front: f.front.trim(),
                back: f.back.trim()
            }))
            : []
    };
}

async function getCourseById(courseId) {
    const result = await db.send(new GetCommand({
        TableName: TABLE,
        Key: { id: courseId }
    }));
    return result.Item || null;
}

function courseContentId(courseId, kind, childId) {
    return `__course_content__#${encodeURIComponent(courseId)}#${kind}#${encodeURIComponent(String(childId))}`;
}

function courseMetadata(course) {
    const { chapters, ...metadata } = course;
    return { ...metadata, type: "course" };
}

function isLegacyCourse(course) {
    return Array.isArray(course.chapters);
}

// Reads the whole table using several parallel scan segments, which is much
// faster than one sequential scan for a table with tens of thousands of items.
const SCAN_SEGMENTS = Math.max(1, Number(process.env.SCAN_SEGMENTS || 8));

async function scanSegment(segment, totalSegments) {
    const items = [];
    let lastEvaluatedKey;
    do {
        const result = await db.send(new ScanCommand({
            TableName: TABLE,
            ExclusiveStartKey: lastEvaluatedKey,
            ...(totalSegments > 1 ? { Segment: segment, TotalSegments: totalSegments } : {})
        }));
        items.push(...(result.Items || []));
        lastEvaluatedKey = result.LastEvaluatedKey;
    } while (lastEvaluatedKey);
    return items;
}

async function getAllItems() {
    const segments = await Promise.all(
        Array.from({ length: SCAN_SEGMENTS }, (_, segment) => scanSegment(segment, SCAN_SEGMENTS))
    );
    return segments.flat();
}

async function getFeedbackItems() {
    const items = [];
    let lastEvaluatedKey;
    do {
        const result = await db.send(new ScanCommand({
            TableName: FEEDBACK_TABLE,
            ExclusiveStartKey: lastEvaluatedKey
        }));
        items.push(...(result.Items || []));
        lastEvaluatedKey = result.LastEvaluatedKey;
    } while (lastEvaluatedKey);
    return items;
}

function contentItemsForCourse(items, courseId) {
    return items.filter(item => item?.type === "course-content" && item.courseId === courseId);
}

const CONTENT_BUCKETS = { mcq: "mcqs", flip: "flips", written: "written" };

// Groups every content item by course and chapter in one pass, so building
// courses costs O(items) instead of O(courses x items x chapters).
function buildContentIndex(items) {
    const byCourse = new Map();
    for (const item of items) {
        if (item?.type !== "course-content") continue;
        let entry = byCourse.get(item.courseId);
        if (!entry) {
            entry = { chapters: [], mcqs: new Map(), flips: new Map(), written: new Map() };
            byCourse.set(item.courseId, entry);
        }
        if (item.contentType === "chapter") {
            entry.chapters.push(item);
        } else if (CONTENT_BUCKETS[item.contentType]) {
            const bucket = entry[CONTENT_BUCKETS[item.contentType]];
            if (!bucket.has(item.chapterId)) bucket.set(item.chapterId, []);
            bucket.get(item.chapterId).push(item);
        }
    }
    return byCourse;
}

function hydrateCourse(course, items, index) {
    const entry = (index || buildContentIndex(items)).get(course.id);
    if (!entry || !entry.chapters.length) {
        return { ...course, chapters: Array.isArray(course.chapters) ? course.chapters : [] };
    }
    const byOrder = (a, b) => a.order - b.order;
    const chapters = entry.chapters
        .slice()
        .sort(byOrder)
        .map(chapter => ({
            id: chapter.chapterId,
            name: chapter.name,
            reference: chapter.reference,
            lesson: typeof chapter.lesson === "string" ? chapter.lesson : "",
            mcqs: (entry.mcqs.get(chapter.chapterId) || [])
                .slice()
                .sort(byOrder)
                .map(({ question, options, answerIndex, difficulty, explanation, optionNotes: notes }) => ({
                    question,
                    options,
                    answerIndex,
                    difficulty,
                    explanation: typeof explanation === "string" ? explanation : "",
                    ...optionNotes({ options, optionNotes: notes })
                })),
            flips: (entry.flips.get(chapter.chapterId) || [])
                .slice()
                .sort(byOrder)
                .map(({ front, back }) => ({ front, back })),
            written: (entry.written.get(chapter.chapterId) || [])
                .slice()
                .sort(byOrder)
                .map(({ questionId, prompt, difficulty, parts }) => ({ id: questionId, prompt, difficulty, parts }))
        }));
    return { ...course, chapters };
}

// Course list without questions: chapter names plus question and card counts.
function summarizeCourse(course) {
    const chapters = (course.chapters || []).map(ch => ({
        id: ch.id,
        name: ch.name,
        mcqCount: Array.isArray(ch.mcqs) ? ch.mcqs.length : 0,
        flipCount: Array.isArray(ch.flips) ? ch.flips.length : 0,
        writtenCount: Array.isArray(ch.written) ? ch.written.length : 0,
        hasLesson: typeof ch.lesson === "string" && ch.lesson.trim().length > 0
    }));
    return { ...course, chapters, summary: true };
}

// Warm-Lambda cache of the whole table. Every successful write bumps a small
// version item; reads compare against it (one cheap GetItem) so a cache in any
// Lambda instance is never served stale after an edit.
const CONTENT_VERSION_ID = "__content_version__";
const UNVERSIONED_CACHE_MS = 15000;
let tableCache = null;

async function getContentVersion() {
    const result = await db.send(new GetCommand({
        TableName: TABLE,
        Key: { id: CONTENT_VERSION_ID },
        ConsistentRead: true
    }));
    return result.Item?.version || null;
}

async function bumpContentVersion() {
    tableCache = null;
    await db.send(new PutCommand({
        TableName: TABLE,
        // Stored as "course-content" (with no real course) so older code that
        // lists every non-content item as a course never shows it.
        Item: {
            id: CONTENT_VERSION_ID,
            type: "course-content",
            contentType: "version",
            courseId: CONTENT_VERSION_ID,
            version: randomUUID(),
            updatedAt: new Date().toISOString()
        }
    }));
}

async function getCachedTable() {
    let version = await getContentVersion();
    if (!version) {
        // First run: create the version marker so the cache can be reused
        // until the next edit instead of expiring every few seconds.
        await bumpContentVersion();
        version = await getContentVersion();
    }
    const now = Date.now();
    if (tableCache) {
        const fresh = version
            ? tableCache.version === version
            : now - tableCache.loadedAt < UNVERSIONED_CACHE_MS;
        if (fresh) return tableCache;
    }
    const items = await getAllItems();
    tableCache = { items, index: buildContentIndex(items), version, loadedAt: now, courses: null };
    return tableCache;
}

async function cachedItemsAndIndex() {
    const cache = await getCachedTable();
    return [cache.items, cache.index];
}

function wantsSummary(event) {
    const fromParams = event.queryStringParameters?.summary;
    if (fromParams !== undefined && fromParams !== null) return fromParams !== "0" && fromParams !== "false";
    const query = String(event.path || "").split("?")[1] || "";
    return new URLSearchParams(query).has("summary");
}

// API Gateway can hand over path parameters still URL-encoded ("Stat%20230"),
// which made PUT/DELETE on course ids with spaces miss the real course.
function pathCourseId(event) {
    const raw = event.pathParameters?.id || event.pathParameters?.courseId;
    if (typeof raw !== "string") return raw;
    try {
        return decodeURIComponent(raw);
    } catch {
        return raw;
    }
}

function isCourseItem(item) {
    return item?.id !== SETTINGS_ID
        && item?.id !== CONTENT_VERSION_ID
        && item?.type !== "course-content"
        && item?.type !== "feedback";
}

function chapterItems(courseId, chapter, chapterOrder) {
    const items = [{
        id: courseContentId(courseId, "chapter", chapter.id),
        type: "course-content",
        contentType: "chapter",
        courseId,
        chapterId: chapter.id,
        name: chapter.name,
        reference: chapter.reference,
        lesson: typeof chapter.lesson === "string" ? chapter.lesson : "",
        order: chapterOrder
    }];
    chapter.mcqs.forEach((mcq, order) => items.push({
        id: courseContentId(courseId, `mcq-${chapter.id}`, order),
        type: "course-content",
        contentType: "mcq",
        courseId,
        chapterId: chapter.id,
        order,
        ...mcq
    }));
    chapter.flips.forEach((flip, order) => items.push({
        id: courseContentId(courseId, `flip-${chapter.id}`, order),
        type: "course-content",
        contentType: "flip",
        courseId,
        chapterId: chapter.id,
        order,
        ...flip
    }));
    // The question's own id is stored as questionId: `id` is the table key.
    (chapter.written || []).forEach(({ id: questionId, ...question }, order) => items.push({
        ...question,
        id: courseContentId(courseId, `written-${chapter.id}`, order),
        type: "course-content",
        contentType: "written",
        courseId,
        chapterId: chapter.id,
        order,
        questionId
    }));
    return items;
}

const BATCH_WRITE_SIZE = 25;
const BATCH_WRITE_MAX_RETRIES = 6;

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function batchWrite(requests) {
    for (let offset = 0; offset < requests.length; offset += BATCH_WRITE_SIZE) {
        let pending = requests.slice(offset, offset + BATCH_WRITE_SIZE);

        for (let attempt = 0; pending.length && attempt <= BATCH_WRITE_MAX_RETRIES; attempt += 1) {
            const result = await db.send(new BatchWriteCommand({
                RequestItems: { [TABLE]: pending }
            }));
            pending = result.UnprocessedItems?.[TABLE] || [];

            if (pending.length && attempt < BATCH_WRITE_MAX_RETRIES) {
                await delay(Math.min(1000, 100 * (2 ** attempt)));
            }
        }

        if (pending.length) {
            throw new Error(`DynamoDB left ${pending.length} batch write item(s) unprocessed`);
        }
    }
}

async function replaceCourseContent(courseId, chapters) {
    const existing = contentItemsForCourse((await getCachedTable()).items, courseId);
    const nextItems = chapters.flatMap((chapter, order) => chapterItems(courseId, chapter, order));

    // Put replacement content first so a failed save does not leave the
    // course empty after deleting its previous content.
    await batchWrite(nextItems.map(item => ({ PutRequest: { Item: item } })));

    const nextIds = new Set(nextItems.map(item => item.id));
    const staleItems = existing
        .filter(item => !nextIds.has(item.id))
        .map(item => ({ DeleteRequest: { Key: { id: item.id } } }));
    await batchWrite(staleItems);
}

async function replaceChapterContent(courseId, chapter, chapterOrder) {
    const existing = contentItemsForCourse((await getCachedTable()).items, courseId)
        .filter(item => item.chapterId === chapter.id);
    const nextItems = chapterItems(courseId, chapter, chapterOrder);

    // Put replacement content first so a failed save preserves the old
    // chapter instead of deleting it and then timing out during the writes.
    await batchWrite(nextItems.map(item => ({ PutRequest: { Item: item } })));

    const nextIds = new Set(nextItems.map(item => item.id));
    const staleItems = existing
        .filter(item => !nextIds.has(item.id))
        .map(item => ({ DeleteRequest: { Key: { id: item.id } } }));
    await batchWrite(staleItems);
}

async function getHydratedCourses() {
    const cache = await getCachedTable();
    if (!cache.courses) {
        cache.courses = cache.items
            .filter(isCourseItem)
            .map(course => hydrateCourse(course, cache.items, cache.index));
    }
    return cache.courses;
}

const GUEST_QUESTION_LIMIT = 100;
const GUEST_CACHE_SECONDS = Math.max(60, Number(process.env.GUEST_CACHE_SECONDS || 300));
let guestQuestionCache = null;

function stableHash(value) {
    let hash = 2166136261;
    for (const char of String(value)) {
        hash ^= char.charCodeAt(0);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}

function getGuestQuestionSample(courses, limit = GUEST_QUESTION_LIMIT) {
    const questions = [];

    for (const course of courses) {
        for (const chapter of course.chapters || []) {
            (chapter.mcqs || []).forEach((mcq, questionIndex) => {
                questions.push({
                    id: `${course.id}:${chapter.id}:${questionIndex}`,
                    courseId: course.id,
                    courseName: course.name,
                    chapterId: chapter.id,
                    chapterName: chapter.name,
                    question: mcq.question,
                    options: [...mcq.options],
                    answerIndex: mcq.answerIndex,
                    difficulty: mcq.difficulty,
                    explanation: mcq.explanation || "",
                    ...optionNotes(mcq)
                });
            });
        }
    }

    questions.sort((left, right) => {
        const hashDifference = stableHash(left.id) - stableHash(right.id);
        return hashDifference || left.id.localeCompare(right.id);
    });

    return questions.slice(0, limit);
}

async function getCachedGuestPayload() {
    const now = Date.now();
    if (guestQuestionCache && guestQuestionCache.expiresAt > now) {
        return guestQuestionCache.payload;
    }

    const questions = getGuestQuestionSample(await getHydratedCourses());
    const storedSettings = await getCourseById(SETTINGS_ID);
    const payload = {
        questions,
        count: questions.length,
        limit: GUEST_QUESTION_LIMIT,
        feedback: normalizeFeedback(storedSettings?.feedback)
    };
    guestQuestionCache = {
        payload,
        expiresAt: now + (GUEST_CACHE_SECONDS * 1000)
    };
    return payload;
}

function getPathname(eventPath = "") {
    return String(eventPath).split("?")[0];
}

function payloadTooLargeResponse(event, err) {
    const pathname = getPathname(event.path);
    const chapterMatch = pathname.match(/\/courses\/([^/]+)\/chapters(?:\/([^/]+))?$/);

    if (pathname === "/settings") {
        return {
            message: "Settings could not be saved because the DynamoDB item is larger than 400 KB.",
            details: "The configured image or ad content is too large. Use a smaller image or store the image at a URL instead of embedding it.",
            code: "SETTINGS_ITEM_TOO_LARGE",
            operation: `${event.httpMethod} ${pathname}`
        };
    }

    if (chapterMatch) {
        const courseId = decodeURIComponent(chapterMatch[1]);
        const chapterId = chapterMatch[2] ? decodeURIComponent(chapterMatch[2]) : null;
        return {
            message: `Chapter${chapterId ? ` "${chapterId}"` : ""} in course "${courseId}" could not be saved because one content item is larger than DynamoDB's 400 KB limit.`,
            details: "MCQs and flip cards are stored separately. Shorten the oversized question, option, answer, reference, or flip-card text.",
            code: "CHAPTER_CONTENT_ITEM_TOO_LARGE",
            operation: `${event.httpMethod} ${pathname}`
        };
    }

    return {
        message: "Course data could not be saved because a DynamoDB item is larger than 400 KB.",
        details: "Course metadata, chapters, MCQs, and flip cards are stored separately. Check for an unusually large course field or individual content item.",
        code: "COURSE_ITEM_TOO_LARGE",
        operation: `${event.httpMethod} ${pathname}`,
        cause: err?.name || "ValidationException"
    };
}

const CONTENT_WRITE_METHODS = new Set(["POST", "PUT", "DELETE"]);

exports.handler = async (event) => {
    const response = await handleRequest(event);
    const pathname = getPathname(event.path);
    const isContentWrite = CONTENT_WRITE_METHODS.has(event.httpMethod)
        && !pathname.startsWith("/feedback")
        && pathname !== "/uploads"
        && pathname !== "/activity"
        && response?.statusCode >= 200 && response?.statusCode < 300;
    if (isContentWrite) {
        try {
            await bumpContentVersion();
        } catch (err) {
            console.error("CONTENT VERSION BUMP ERROR:", err);
        }
    }
    return response;
};

async function handleRequest(event) {
    try {
        if (event.httpMethod === "OPTIONS") {
            return { statusCode: 200, headers: cors(), body: "" };
        }

        const pathname = getPathname(event.path);

        if (event.httpMethod === "GET" && pathname === "/guest/questions") {
            const payload = await getCachedGuestPayload();
            try {
                await stats.recordGuestLoad(db, FEEDBACK_TABLE);
            } catch (err) {
                console.error("GUEST STATS ERROR:", err);
            }
            return {
                statusCode: 200,
                headers: {
                    ...cors(),
                    "Cache-Control": `public, max-age=${GUEST_CACHE_SECONDS}, s-maxage=${GUEST_CACHE_SECONDS}`,
                    "Content-Type": "application/json"
                },
                body: JSON.stringify(payload)
            };
        }

        if (event.httpMethod === "POST" && pathname === "/feedback") {
            if (String(event.body || "").length > 10_000) {
                return {
                    statusCode: 413,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Feedback submission is too large" })
                };
            }

            let body;
            try {
                body = JSON.parse(event.body || "{}");
            } catch {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Feedback must be valid JSON" })
                };
            }

            const validationError = validateFeedbackSubmission(body);
            if (validationError) {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: validationError })
                };
            }

            const submittedAt = new Date().toISOString();
            const feedback = {
                id: `__feedback__#${Date.now()}#${randomUUID()}`,
                type: "feedback",
                ...normalizeFeedbackSubmission(body),
                submittedAt
            };
            await db.send(new PutCommand({ TableName: FEEDBACK_TABLE, Item: feedback }));

            return {
                statusCode: 201,
                headers: { ...cors(), "Content-Type": "application/json", "Cache-Control": "no-store" },
                body: JSON.stringify({ id: feedback.id, submittedAt })
            };
        }

        const u = user(event);

        if (event.httpMethod === "POST" && pathname === "/activity") {
            let body;
            try {
                body = JSON.parse(event.body || "{}");
            } catch {
                body = null;
            }
            const activityError = body?.event === "report" ? reports.validateReport(body) : stats.validateActivity(body);
            if (activityError) {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: activityError })
                };
            }
            if (body.event === "report") {
                const chapter = await getCourseById(courseContentId(body.courseId.trim(), "chapter", body.chapterId.trim()));
                const saved = chapter && await reports.saveReport(db, FEEDBACK_TABLE, u.sub, body);
                return {
                    statusCode: !chapter ? 404 : saved ? 200 : 429,
                    headers: { ...cors(), "Content-Type": "application/json", "Cache-Control": "no-store" },
                    body: JSON.stringify(saved ? { ok: true } : { message: chapter ? "That's a lot of reports for one day. Thank you! Please send the rest tomorrow." : "Course or chapter not found" })
                };
            }
            // Only count courses and chapters that exist, so nobody can fill the
            // stats with made-up names.
            if (body.event !== "visit") {
                const courseId = body.courseId.trim();
                const known = body.event === "chapter"
                    ? await getCourseById(courseContentId(courseId, "chapter", body.chapterId.trim()))
                    : await getCourseById(courseId);
                if (!known || (body.event !== "chapter" && !isCourseItem(known))) {
                    return {
                        statusCode: 404,
                        headers: { ...cors(), "Content-Type": "application/json" },
                        body: JSON.stringify({ message: "Course or chapter not found" })
                    };
                }
            }
            try {
                await stats.recordActivity(db, FEEDBACK_TABLE, u.sub, body);
            } catch (err) {
                console.error("ACTIVITY STATS ERROR:", err);
            }
            return { statusCode: 204, headers: { ...cors(), "Cache-Control": "no-store" }, body: "" };
        }

        if (event.httpMethod === "GET" && pathname === "/stats") {
            admin(u);
            const requested = Number(event.queryStringParameters?.days || 30);
            const days = Math.max(7, Math.min(stats.MAX_DAYS, Number.isFinite(requested) ? Math.round(requested) : 30));
            const items = await stats.loadStatItems(db, FEEDBACK_TABLE, days);
            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json", "Cache-Control": "no-store" },
                body: JSON.stringify(stats.summarizeStats(items, days))
            };
        }

        const settingsMatch = pathname === "/settings";
        const feedbackMatch = pathname === "/feedback";
        const feedbackItemMatch = pathname.match(/^\/feedback\/([^/]+)$/);
        const chapterCollectionMatch = pathname.match(/\/courses\/([^/]+)\/chapters$/);
        const chapterItemMatch = pathname.match(/\/courses\/([^/]+)\/chapters\/([^/]+)$/);

        if (event.httpMethod === "GET" && settingsMatch) {
            const settings = await getCourseById(SETTINGS_ID);
            const responseSettings = settings
                ? { ...settings, feedback: normalizeFeedback(settings.feedback) }
                : defaultSettings();
            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify(responseSettings)
            };
        }

        if (event.httpMethod === "GET" && feedbackMatch) {
            admin(u);
            const wanted = event.queryStringParameters?.type === "report" ? "report" : "feedback";
            const feedback = (await getFeedbackItems())
                .filter(item => item?.type === wanted)
                .sort((left, right) => String(right.submittedAt).localeCompare(String(left.submittedAt)))
                .slice(0, 500);
            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json", "Cache-Control": "no-store" },
                body: JSON.stringify(feedback)
            };
        }

        if (event.httpMethod === "DELETE" && feedbackItemMatch) {
            admin(u);
            const feedbackId = decodeURIComponent(event.pathParameters?.id || feedbackItemMatch[1]);
            if (!feedbackId.startsWith("__feedback__#")) {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Invalid feedback id" })
                };
            }

            const existing = await db.send(new GetCommand({
                TableName: FEEDBACK_TABLE,
                Key: { id: feedbackId }
            }));
            if (!["feedback", "report"].includes(existing.Item?.type)) {
                return {
                    statusCode: 404,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Feedback not found" })
                };
            }

            await db.send(new DeleteCommand({
                TableName: FEEDBACK_TABLE,
                Key: { id: feedbackId }
            }));
            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json", "Cache-Control": "no-store" },
                body: JSON.stringify({ ok: true, id: feedbackId })
            };
        }

        if (event.httpMethod === "GET" && !chapterCollectionMatch && !chapterItemMatch) {
            const courses = await getHydratedCourses();
            const items = wantsSummary(event) ? courses.map(summarizeCourse) : courses;
            const coursesBody = JSON.stringify(items);
            const handoff = await handOffIfTooLarge(event, coursesBody, cors());
            if (handoff) return handoff;

            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: coursesBody
            };
        }

        if (event.httpMethod === "GET" && chapterCollectionMatch) {
            const courseId = decodeURIComponent(chapterCollectionMatch[1]);
            const course = await getCourseById(courseId);
            if (!course) {
                return {
                    statusCode: 404,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Course not found" })
                };
            }
            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify(hydrateCourse(course, ...(await cachedItemsAndIndex())).chapters)
            };
        }

        if (event.httpMethod === "GET" && chapterItemMatch) {
            const courseId = decodeURIComponent(chapterItemMatch[1]);
            const chapterId = decodeURIComponent(chapterItemMatch[2]);
            const course = await getCourseById(courseId);
            if (!course) {
                return {
                    statusCode: 404,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Course not found" })
                };
            }
            const chapter = hydrateCourse(course, ...(await cachedItemsAndIndex())).chapters.find(ch => String(ch.id) === chapterId);
            if (!chapter) {
                return {
                    statusCode: 404,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Chapter not found" })
                };
            }
            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify(chapter)
            };
        }

        admin(u);
        guestQuestionCache = null;

        if (event.httpMethod === "POST" && pathname === "/uploads") {
            const uploadRequest = JSON.parse(event.body || "{}");
            const uploadError = validateUploadRequest(uploadRequest);
            if (uploadError) {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: uploadError })
                };
            }
            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json", "Cache-Control": "no-store" },
                body: JSON.stringify(await createUploadUrl(uploadRequest))
            };
        }

        if (event.httpMethod === "PUT" && settingsMatch) {
            const body = JSON.parse(event.body || "{}");
            const settings = normalizeSettings(body);
            await db.send(new PutCommand({ TableName: TABLE, Item: settings }));
            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify(settings)
            };
        }

        if (event.httpMethod === "POST" && chapterCollectionMatch) {
            const courseId = decodeURIComponent(chapterCollectionMatch[1]);
            const body = JSON.parse(event.body || "{}");
            const error = validateChapter(body);
            if (error) {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: error })
                };
            }

            const course = await getCourseById(courseId);
            if (!course) {
                return {
                    statusCode: 404,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Course not found" })
                };
            }

            const chapters = hydrateCourse(course, ...(await cachedItemsAndIndex())).chapters;
            const chapter = normalizeChapter(body);
            chapter.written ||= [];
            if (chapters.some(ch => String(ch.id) === chapter.id)) {
                return {
                    statusCode: 409,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Chapter id already exists" })
                };
            }
            chapters.push(chapter);

            if (isLegacyCourse(course)) {
                await replaceCourseContent(courseId, chapters);
            } else {
                await replaceChapterContent(courseId, chapter, chapters.length - 1);
            }
            await db.send(new PutCommand({ TableName: TABLE, Item: courseMetadata({ ...course, updatedAt: new Date().toISOString() }) }));

            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify(chapter)
            };
        }

        if (event.httpMethod === "PUT" && chapterItemMatch) {
            const courseId = decodeURIComponent(chapterItemMatch[1]);
            const chapterId = decodeURIComponent(chapterItemMatch[2]);
            const body = JSON.parse(event.body || "{}");
            body.id = chapterId;
            const error = validateChapter(body);
            if (error) {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: error })
                };
            }

            const course = await getCourseById(courseId);
            if (!course) {
                return {
                    statusCode: 404,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Course not found" })
                };
            }

            const chapters = hydrateCourse(course, ...(await cachedItemsAndIndex())).chapters;
            const idx = chapters.findIndex(ch => String(ch.id) === chapterId);
            if (idx < 0) {
                return {
                    statusCode: 404,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Chapter not found" })
                };
            }

            const chapter = normalizeChapter(body, chapterId);
            // Older admin pages don't send the lesson; keep the saved one.
            if (chapter.lesson === undefined) chapter.lesson = chapters[idx].lesson || "";
            if (chapter.written === undefined) chapter.written = chapters[idx].written || [];
            chapters[idx] = chapter;
            if (isLegacyCourse(course)) {
                await replaceCourseContent(courseId, chapters);
            } else {
                await replaceChapterContent(courseId, chapter, idx);
            }
            await db.send(new PutCommand({ TableName: TABLE, Item: courseMetadata({ ...course, updatedAt: new Date().toISOString() }) }));

            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify(chapter)
            };
        }

        if (event.httpMethod === "DELETE" && chapterItemMatch) {
            const courseId = decodeURIComponent(chapterItemMatch[1]);
            const chapterId = decodeURIComponent(chapterItemMatch[2]);
            const course = await getCourseById(courseId);
            if (!course) {
                return {
                    statusCode: 404,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Course not found" })
                };
            }

            const chapters = hydrateCourse(course, ...(await cachedItemsAndIndex())).chapters;
            const nextChapters = chapters.filter(ch => String(ch.id) !== chapterId);
            if (nextChapters.length === chapters.length) {
                return {
                    statusCode: 404,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Chapter not found" })
                };
            }

            if (isLegacyCourse(course)) {
                await replaceCourseContent(courseId, nextChapters);
            } else {
                const existing = contentItemsForCourse((await getCachedTable()).items, courseId)
                    .filter(item => item.chapterId === chapterId);
                await batchWrite(existing.map(item => ({ DeleteRequest: { Key: { id: item.id } } })));
            }
            await db.send(new PutCommand({ TableName: TABLE, Item: courseMetadata({ ...course, updatedAt: new Date().toISOString() }) }));

            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify({ ok: true, id: chapterId })
            };
        }

        if (event.httpMethod === "DELETE") {
            const courseId = pathCourseId(event);
            if (!courseId || !String(courseId).trim()) {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Course id is required" })
                };
            }

            const normalizedCourseId = String(courseId).trim();
            const content = contentItemsForCourse((await getCachedTable()).items, normalizedCourseId);
            await batchWrite([
                { DeleteRequest: { Key: { id: normalizedCourseId } } },
                ...content.map(item => ({ DeleteRequest: { Key: { id: item.id } } }))
            ]);

            return {
                statusCode: 200,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify({ ok: true, id: String(courseId).trim() })
            };
        }

        const body = JSON.parse(event.body || "{}");
        if (event.httpMethod === "PUT") {
            const courseId = pathCourseId(event);
            if (!courseId || !String(courseId).trim()) {
                return {
                    statusCode: 400,
                    headers: { ...cors(), "Content-Type": "application/json" },
                    body: JSON.stringify({ message: "Course id is required" })
                };
            }
            body.id = String(courseId).trim();
        }
        // Only the study plan: the chapters and questions are left alone.
        if (event.httpMethod === "PUT" && body.planOnly === true) {
            const reply = (statusCode, value) => ({
                statusCode,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify(value)
            });
            const planError = body.plan === undefined ? "Missing study plan" : validatePlan(body.plan);
            if (planError) return reply(400, { message: planError });
            const saved = await getCourseById(body.id);
            if (!saved || saved.type === "settings" || saved.type === "course-content") return reply(404, { message: "Course not found" });
            // Spread, not courseMetadata: a course still stored whole keeps its chapters.
            const updated = { ...saved, plan: normalizePlan(body.plan), updatedAt: new Date().toISOString() };
            await db.send(new PutCommand({ TableName: TABLE, Item: updated }));
            return reply(200, { id: updated.id, plan: updated.plan, updatedAt: updated.updatedAt });
        }

        const error = validateCourse(body);
        if (error) {
            return {
                statusCode: 400,
                headers: { ...cors(), "Content-Type": "application/json" },
                body: JSON.stringify({ message: error })
            };
        }

        const course = normalizeCourse(body);
        // Anything an older admin page or script didn't send is kept as saved.
        if (course.grading === undefined || course.plan === undefined || course.chapters.some(ch => ch.lesson === undefined || ch.written === undefined)) {
            const existingCourse = await getCourseById(course.id);
            const existingChapters = existingCourse
                ? hydrateCourse(existingCourse, ...(await cachedItemsAndIndex())).chapters
                : [];
            const savedById = new Map(existingChapters.map(ch => [String(ch.id), ch]));
            for (const chapter of course.chapters) {
                const saved = savedById.get(String(chapter.id));
                if (chapter.lesson === undefined) chapter.lesson = saved?.lesson || "";
                if (chapter.written === undefined) chapter.written = saved?.written || [];
            }
            if (course.grading === undefined && existingCourse?.grading) course.grading = existingCourse.grading;
            if (course.plan === undefined && existingCourse?.plan) course.plan = existingCourse.plan;
        }
        await replaceCourseContent(course.id, course.chapters);
        await db.send(new PutCommand({ TableName: TABLE, Item: courseMetadata(course) }));

        return {
            statusCode: 200,
            headers: { ...cors(), "Content-Type": "application/json" },
            body: JSON.stringify(course)
        };
    } catch (err) {
        const isForbidden = err === "Forbidden";
        const isUnauthorized = err === "Unauthorized";
        const isValidation = err?.name === "ValidationException" || String(err?.message || "").includes("Item size");
        if (!isForbidden && !isUnauthorized) console.error("COURSES ERROR:", err);
        const statusCode = isForbidden ? 403 : isUnauthorized ? 401 : isValidation ? 400 : 500;
        const response = isForbidden
            ? { message: "Forbidden" }
            : isUnauthorized
                ? { message: "Unauthorized" }
                : isValidation
                    ? payloadTooLargeResponse(event, err)
                    : { message: "Internal server error" };

        return {
            statusCode,
            headers: { ...cors(), "Content-Type": "application/json" },
            body: JSON.stringify(response)
        };
    }
}

exports._test = {
    pathCourseId,
    getGuestQuestionSample,
    normalizeFeedback,
    normalizeFeedbackSubmission,
    stableHash,
    validateFeedbackSubmission,
    validateCourse,
    validateChapter,
    validateMcq,
    validateLesson,
    normalizeChapter,
    normalizeCourse,
    chapterItems,
    buildContentIndex,
    hydrateCourse,
    summarizeCourse
};
