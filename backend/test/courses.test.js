const test = require("node:test");
const assert = require("node:assert/strict");

const { _test } = require("../courses");

function fixtureCourses(questionCount = 125) {
    return [{
        id: "biology",
        name: "Biology",
        chapters: [{
            id: "chapter-1",
            name: "Chapter 1",
            mcqs: Array.from({ length: questionCount }, (_, index) => ({
                question: `Question ${index}`,
                options: ["A", "B"],
                answerIndex: index % 2,
                difficulty: "easy",
                explanation: `Explanation ${index}`
            }))
        }]
    }];
}

test("guest sample is stable and limited to 100 questions", () => {
    const courses = fixtureCourses();
    const first = _test.getGuestQuestionSample(courses);
    const second = _test.getGuestQuestionSample(courses);

    assert.equal(first.length, 100);
    assert.deepEqual(first.map((question) => question.id), second.map((question) => question.id));
    assert.equal(new Set(first.map((question) => question.id)).size, 100);
});

test("validates MCQ explanations and answer indexes", () => {
    assert.equal(_test.validateMcq({
        question: "Question",
        options: ["A", "B"],
        answerIndex: 0,
        difficulty: "easy",
        explanation: "Because A is correct."
    }), null);

    assert.match(_test.validateMcq({
        question: "Question",
        options: ["A", "B"],
        answerIndex: 4,
        difficulty: "easy"
    }), /out of range/);
});

test("normalizes feedback prompt settings", () => {
    assert.deepEqual(_test.normalizeFeedback({
        enabled: true,
        promptAfterAnswers: 0,
        remindAfterDays: 900,
        title: "Feedback",
        message: "Tell us what you think."
    }), {
        enabled: true,
        promptAfterAnswers: 1,
        remindAfterDays: 365,
        title: "Feedback",
        message: "Tell us what you think."
    });

});

test("validates and normalizes feedback submissions", () => {
    const submission = {
        fullName: "  Jane Student  ",
        email: " Jane@Example.com ",
        rating: 5,
        comment: "  Very useful.  "
    };
    assert.equal(_test.validateFeedbackSubmission(submission), null);
    assert.deepEqual(_test.normalizeFeedbackSubmission(submission), {
        fullName: "Jane Student",
        email: "jane@example.com",
        rating: 5,
        comment: "Very useful."
    });
    assert.match(_test.validateFeedbackSubmission({ ...submission, rating: 0 }), /between 1 and 5/);
    assert.match(_test.validateFeedbackSubmission({ ...submission, email: "invalid" }), /valid email/);
});

test("buildContentIndex and hydrateCourse rebuild chapters in order", () => {
    const { buildContentIndex, hydrateCourse, summarizeCourse } = require("../courses.js")._test;
    const items = [
        { id: "c1", name: "Course 1" },
        { type: "course-content", contentType: "chapter", courseId: "c1", chapterId: "b", name: "B", order: 1 },
        { type: "course-content", contentType: "chapter", courseId: "c1", chapterId: "a", name: "A", order: 0 },
        { type: "course-content", contentType: "mcq", courseId: "c1", chapterId: "a", order: 1, question: "Q2", options: ["x", "y"], answerIndex: 0, difficulty: "easy" },
        { type: "course-content", contentType: "mcq", courseId: "c1", chapterId: "a", order: 0, question: "Q1", options: ["x", "y"], answerIndex: 1, difficulty: "hard", explanation: "E" },
        { type: "course-content", contentType: "flip", courseId: "c1", chapterId: "b", order: 0, front: "F", back: "K" },
        { type: "course-content", contentType: "mcq", courseId: "c2", chapterId: "a", order: 0, question: "Other", options: ["x", "y"], answerIndex: 0, difficulty: "easy" }
    ];
    const course = hydrateCourse(items[0], items, buildContentIndex(items));
    assert.deepEqual(course.chapters.map(c => c.id), ["a", "b"]);
    assert.deepEqual(course.chapters[0].mcqs.map(m => m.question), ["Q1", "Q2"]);
    assert.equal(course.chapters[0].mcqs[1].explanation, "");
    assert.deepEqual(course.chapters[1].flips, [{ front: "F", back: "K" }]);
    // same result without a prebuilt index
    assert.deepEqual(hydrateCourse(items[0], items), course);
    const summary = summarizeCourse(course);
    assert.deepEqual(summary.chapters, [
        { id: "a", name: "A", mcqCount: 2, flipCount: 0, writtenCount: 0, hasLesson: false },
        { id: "b", name: "B", mcqCount: 0, flipCount: 1, writtenCount: 0, hasLesson: false }
    ]);
    assert.equal(summary.summary, true);
});

test("lessons validate, normalize and stay out of summaries", () => {
    const { validateLesson, normalizeChapter, summarizeCourse, validateChapter } = require("../courses.js")._test;
    assert.equal(validateLesson(undefined), null);
    assert.equal(validateLesson("# Title\n$x^2$"), null);
    assert.match(validateLesson(5), /must be text/);
    assert.match(validateLesson("x".repeat(360_000)), /too long/);
    assert.match(validateChapter({ name: "A", lesson: 3 }), /must be text/);
    assert.equal(normalizeChapter({ id: "a", name: "A" }).lesson, undefined);
    assert.equal(normalizeChapter({ id: "a", name: "A", lesson: "Hi  \n\n" }).lesson, "Hi");
    const summary = summarizeCourse({ id: "c", chapters: [{ id: "a", name: "A", lesson: "Long text", mcqs: [], flips: [] }, { id: "b", name: "B", lesson: "", mcqs: [], flips: [] }] });
    assert.equal(summary.chapters[0].lesson, undefined);
    assert.equal(summary.chapters[0].hasLesson, true);
    assert.equal(summary.chapters[1].hasLesson, false);
});

test("upload requests are limited to small image types and get presigned URLs", async () => {
    const { validateUploadRequest, createUploadUrl } = require("../media.js");
    assert.equal(validateUploadRequest({ contentType: "image/gif", size: 1000 }), null);
    assert.match(validateUploadRequest({ contentType: "image/svg+xml", size: 1000 }), /Only PNG/);
    assert.match(validateUploadRequest({ contentType: "image/png", size: 99 * 1024 * 1024 }), /or smaller/);
    assert.equal(validateUploadRequest({ contentType: "video/mp4", size: 60 * 1024 * 1024 }), null);
    assert.match(validateUploadRequest({ contentType: "video/webm", size: 150 * 1024 * 1024 }), /Videos must be/);
    assert.match(validateUploadRequest({ contentType: "video/quicktime", size: 1000 }), /MP4 and WebM/);
    const out = await createUploadUrl({ contentType: "image/gif", size: 1000 }, {
        bucket: "b", region: "eu-central-1", credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" }
    });
    assert.match(out.url, /^https:\/\/b\.s3\.eu-central-1\.amazonaws\.com\/media\/\d{4}-\d{2}\/[0-9a-f-]+\.gif$/);
    assert.ok(out.uploadUrl.startsWith(out.url + "?"));
    assert.match(out.uploadUrl, /X-Amz-Signature=/);
    assert.match(out.uploadUrl, /X-Amz-SignedHeaders=content-type%3Bhost|X-Amz-SignedHeaders=content-type;host/);
});

test("upload URL signature uses S3's UNSIGNED-PAYLOAD rule", async () => {
    // Expected value computed independently from the AWS SigV4 query-auth spec.
    const crypto = require("node:crypto");
    const { createUploadUrl } = require("../media.js");
    const out = await createUploadUrl({ contentType: "image/gif", size: 1000 }, {
        bucket: "bkt", region: "eu-central-1",
        credentials: { accessKeyId: "AKID", secretAccessKey: "SECRET" },
        signingDate: new Date("2026-12-17T00:00:00Z")
    });
    const url = new URL(out.uploadUrl);
    assert.equal(url.searchParams.get("X-Amz-Content-Sha256"), null);
    const q = [...url.searchParams.entries()].filter(([k]) => k !== "X-Amz-Signature")
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
    const canonical = ["PUT", url.pathname, q,
        `content-type:image/gif\nhost:${url.host}\n`, "content-type;host", "UNSIGNED-PAYLOAD"].join("\n");
    const sts = ["AWS4-HMAC-SHA256", "20261217T000000Z", "20261217/eu-central-1/s3/aws4_request",
        crypto.createHash("sha256").update(canonical).digest("hex")].join("\n");
    const h = (k, m) => crypto.createHmac("sha256", k).update(m).digest();
    const key = h(h(h(h("AWS4SECRET", "20261217"), "eu-central-1"), "s3"), "aws4_request");
    assert.equal(url.searchParams.get("X-Amz-Signature"), crypto.createHmac("sha256", key).update(sts).digest("hex"));
});

test("progress accepts lesson checklist updates on their own", () => {
    const { validateProgress } = require("../progress.js")._test;
    assert.equal(validateProgress({ lessonChecks: { chapterId: "c1", known: ["abc", "def"] } }), null);
    assert.match(validateProgress({ lessonChecks: { chapterId: "", known: [] } }), /chapterId/);
    assert.match(validateProgress({ lessonChecks: { chapterId: "c1", known: [5] } }), /known/);
    assert.match(validateProgress({}), /No progress update/);
});

test("course ids in the path are decoded", () => {
    const { pathCourseId } = require("../courses.js")._test;
    assert.equal(pathCourseId({ pathParameters: { id: "Stat%20230" } }), "Stat 230");
    assert.equal(pathCourseId({ pathParameters: { id: "Stat 230" } }), "Stat 230");
    assert.equal(pathCourseId({ pathParameters: { id: "100%" } }), "100%");
});

test("usage stats: validation, recording and summary", async () => {
    const stats = require("../stats.js");
    assert.equal(stats.validateActivity({ event: "visit" }), null);
    assert.equal(stats.validateActivity({ event: "chapter", courseId: "Stat 230", chapterId: "c1" }), null);
    assert.match(stats.validateActivity({ event: "answers", courseId: "Stat 230", count: 0 }), /count/);
    assert.match(stats.validateActivity({ event: "hack" }), /Unknown/);
    assert.notEqual(stats.hashUser("abc"), "abc");

    // Tiny fake DynamoDB that understands the update expressions used.
    const items = new Map();
    const db = { async send(cmd) {
        const i = cmd.input;
        if (cmd.constructor.name === "UpdateCommand") {
            const it = items.get(i.Key.id) || { id: i.Key.id };
            const names = i.ExpressionAttributeNames || {}, vals = i.ExpressionAttributeValues;
            const [setPart, addPart] = i.UpdateExpression.replace(/^SET /, "").split(" ADD ");
            for (const a of setPart.split(", ")) { const [k, v] = a.split(" = "); it[names[k] || k] = vals[v]; }
            for (const a of (addPart || "").split(", ").filter(Boolean)) {
                const [k, v] = a.split(" "); const key = names[k] || k; const val = vals[v];
                if (val instanceof Set) it[key] = new Set([...(it[key] || []), ...val]); else it[key] = (it[key] || 0) + val;
            }
            items.set(i.Key.id, it); return {};
        }
        return { Items: [...items.values()] };
    } };
    const now = new Date("2026-12-17T10:00:00Z");
    await stats.recordActivity(db, "t", "userA", { event: "visit" }, now);
    await stats.recordActivity(db, "t", "userA", { event: "course", courseId: "Stat 230" }, now);
    await stats.recordActivity(db, "t", "userB", { event: "chapter", courseId: "Stat 230", chapterId: "c1" }, now);
    await stats.recordActivity(db, "t", "userB", { event: "answers", courseId: "Stat 230", count: 7 }, now);
    await stats.recordGuestLoad(db, "t", now);
    const s = stats.summarizeStats([...items.values()], 30, "2026-12-17");
    assert.equal(s.students.today, 2);
    assert.equal(s.daily.at(-1).visits, 1);
    assert.equal(s.daily.at(-1).guestLoads, 1);
    assert.equal(s.daily.at(-1).answers, 7);
    assert.deepEqual(s.courses[0], { courseId: "Stat 230", students7: 2, students: 2, opens: 1, answers: 7, chapters: [{ chapterId: "c1", opens: 1 }] });
    assert.ok(!JSON.stringify(s).includes(stats.hashUser("userA")));
});

test("progress accepts mistake lists", () => {
    const { validateProgress } = require("../progress.js")._test;
    assert.equal(validateProgress({ mistakes: { chapterId: "c1", keys: ["a1", "b2"] } }), null);
    assert.equal(validateProgress({ mistakes: { chapterId: "c1", keys: [] } }), null);
    assert.match(validateProgress({ mistakes: { chapterId: "c1", keys: new Array(401).fill("x") } }), /mistakes list/);
});

test("notes on wrong options are optional, checked and lined up with the options", () => {
    const mcq = { question: "Q", options: ["a", "b", "c"], answerIndex: 0, difficulty: "easy" };
    const { validateMcq, normalizeChapter } = require("../courses")._test;
    assert.equal(validateMcq({ ...mcq, optionNotes: ["", "You added.", ""] }), null);
    assert.match(validateMcq({ ...mcq, optionNotes: ["", "", "", "x"] }), /optionNotes/);
    assert.match(validateMcq({ ...mcq, optionNotes: [1] }), /optionNotes/);
    const [first, second] = normalizeChapter({ id: "c", name: "C", mcqs: [{ ...mcq, optionNotes: ["", " You added. "] }, { ...mcq, optionNotes: ["", ""] }] }).mcqs;
    assert.deepEqual(first.optionNotes, ["", "You added.", ""]);
    assert.equal("optionNotes" in second, false);
});
