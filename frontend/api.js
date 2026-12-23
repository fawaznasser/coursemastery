const hostname = window.location.hostname;
const isLocalHost =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "0.0.0.0" ||
    hostname === "::1" ||
    hostname.endsWith(".local") ||
    /^10\./.test(hostname) ||
    /^192\.168\./.test(hostname) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(hostname);

const API_BASE = isLocalHost
    ? `${window.location.protocol}//${hostname}:3001`
    : "https://b3v2z6iqdf.execute-api.eu-central-1.amazonaws.com/Prod";


async function request(path, method = "GET", body) {
    const token = localStorage.getItem("idToken");
    if (!token) throw "Not authenticated";

    const res = await fetch(API_BASE + path, {
        method,
        headers: {
            "Authorization": `Bearer ${token}`,
            "Content-Type": "application/json"
        },
        body: body ? JSON.stringify(body) : undefined
    });

    if (!res.ok) throw await res.text();
    return res.json();
}

async function publicRequest(path, method = "GET", body) {
    const res = await fetch(API_BASE + path, {
        method,
        headers: body ? { "Content-Type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined
    });
    if (!res.ok) throw await res.text();
    return res.json();
}

// Uploads an image or GIF straight to S3 using a short-lived link from the
// API, and returns the file's public URL for use in Markdown: ![](url).
async function uploadMedia(file) {
    const target = await request("/uploads", "POST", { contentType: file.type, size: file.size });
    const res = await fetch(target.uploadUrl, {
        method: "PUT",
        headers: { "Content-Type": target.contentType },
        body: file
    });
    if (!res.ok) throw new Error(`Upload failed (${res.status})`);
    return target.url;
}

// Usage stats ping. Fire-and-forget: never throws and never blocks studying.
// keepalive lets it finish even while the page is closing.
function logActivity(activity) {
    const token = localStorage.getItem("idToken");
    if (!token) return;
    try {
        fetch(API_BASE + "/activity", {
            method: "POST",
            keepalive: true,
            headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
            body: JSON.stringify(activity)
        }).catch(() => {});
    } catch {
        // ignore
    }
}

// Like request, but the error carries the HTTP status and the server's message.
async function call(path, method = "GET", body, keepalive = false) {
    const token = localStorage.getItem("idToken");
    const res = await fetch(API_BASE + path, {
        method,
        keepalive,
        headers: { "Authorization": `Bearer ${token}`, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined
    });
    const answer = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(answer?.message || `HTTP ${res.status}`), { status: res.status });
    return answer;
}

export const API = {
    // The student's own page: study days, plans and this week's leaderboard.
    getMe: (day) => call(`/progress/__me__?day=${encodeURIComponent(day)}`),
    saveMe: (change, keepalive) => call("/progress/__me__", "POST", change, keepalive),
    getBoard: (day) => call(`/progress/__board__?day=${encodeURIComponent(day)}`),
    saveBoard: (change) => call("/progress/__board__", "POST", change),
    sendReport: (report) => call("/activity", "POST", { ...report, event: "report" }),
    getReports: () => call("/feedback?type=report"),
    uploadMedia,
    logActivity,
    getStats: (days = 30) => request(`/stats?days=${encodeURIComponent(days)}`),
    getGuestQuestions: () => publicRequest("/guest/questions"),
    submitFeedback: (feedback) => publicRequest("/feedback", "POST", feedback),
    getFeedback: () => request("/feedback"),
    deleteFeedback: (id) => request(`/feedback/${encodeURIComponent(id)}`, "DELETE"),
    getCourses: () => request("/courses"),
    // Course list without questions (names, chapter names, counts). Older
    // backends ignore ?summary and return full courses, which still works.
    getCourseSummaries: () => request("/courses?summary=1"),
    getSettings: () => request("/settings"),
    saveSettings: (settings) => request("/settings", "PUT", settings),
    saveCourse: (c) => request("/courses", "POST", c),
    updateCourse: (id, c) => request(`/courses/${encodeURIComponent(id)}`, "PUT", c),
    savePlan: (id, plan) => request(`/courses/${encodeURIComponent(id)}`, "PUT", { planOnly: true, plan }),
    deleteCourse: (id) => request(`/courses/${encodeURIComponent(id)}`, "DELETE"),
    getCourseChapters: (courseId) => request(`/courses/${encodeURIComponent(courseId)}/chapters`),
    addCourseChapter: (courseId, chapter) => request(`/courses/${encodeURIComponent(courseId)}/chapters`, "POST", chapter),
    updateCourseChapter: (courseId, chapterId, chapter) => request(`/courses/${encodeURIComponent(courseId)}/chapters/${encodeURIComponent(chapterId)}`, "PUT", chapter),
    deleteCourseChapter: (courseId, chapterId) => request(`/courses/${encodeURIComponent(courseId)}/chapters/${encodeURIComponent(chapterId)}`, "DELETE"),
    getProgress: (id) => request(`/progress/${id}`),
    saveProgress: (id, d) => request(`/progress/${id}`, "POST", d)
};
