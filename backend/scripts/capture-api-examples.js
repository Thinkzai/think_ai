#!/usr/bin/env node
// J24: captures real response examples for the OpenAPI docs.
//
//   npm run docs:examples            (backend running on PORT, demo data seeded)
//
// Signs in as the demo admin, instructor and learner, calls every documented GET
// endpoint with ids taken from the database, then runs a short scripted set of
// write calls on records it creates itself (and removes again). Each 2xx JSON
// response is sanitised (emails anonymised, tokens and secrets masked, long
// lists cut to two items) and written to docs/openapi/examples.json, which the
// spec builder uses wherever an operation has no hand-written example.
require("dotenv").config({ quiet: true });
const fs = require("node:fs");
const path = require("node:path");
const prisma = require("../config/database");
const { buildSpec } = require("../docs/openapi");

const BASE = process.env.EXAMPLES_BASE_URL || `http://127.0.0.1:${process.env.PORT || 5000}`;
const PASSWORD = process.env.DEMO_PASSWORD || "Thinkz@2026";
const ACCOUNTS = {
    admin: process.env.DEMO_ADMIN_EMAIL || "admin@thinkzai.com",
    instructor: process.env.DEMO_INSTRUCTOR_EMAIL || "instructordemo@gmail.com",
    learner: process.env.DEMO_LEARNER_EMAIL || "learner@example.com",
};
const OUT = path.join(__dirname, "..", "docs", "openapi", "examples.json");
// GETs that return files, redirects or start external work.
const SKIP = [/\/pdf$/, /\/download$/, /razorpay\/done$/, /\/export$/, /openapi\.json$/, /^\/api-docs/, /\/stream/];

// ---------------------------------------------------------------- sanitising

const emailMap = new Map();
const KEEP_EMAILS = new Set(Object.values(ACCOUNTS));
function anonEmail(e) {
    const lower = e.toLowerCase();
    if (KEEP_EMAILS.has(lower) || /@example\.(com|org)$/.test(lower)) return lower;
    if (!emailMap.has(lower)) emailMap.set(lower, `user${emailMap.size + 1}@example.com`);
    return emailMap.get(lower);
}
const SECRET_KEY = /(token|secret|password|signature|apikey|api_key|authorization|key_secret|keyid|key_id|otp)$/i;
// Provider keys and ids, masked wherever they appear (Razorpay, Stripe, SendGrid, Twilio, AWS).
const PROVIDER_KEY = /\b(rzp_(test|live)_|sk_(test|live)_|pk_(test|live)_|rk_(test|live)_|whsec_|SG\.|AKIA)[\w.-]+|\bAC[0-9a-f]{32}\b/g;
function sanitise(value, key = "", depth = 0) {
    if (depth > 8) return "…";
    if (Array.isArray(value)) return value.slice(0, 2).map((v) => sanitise(v, key, depth + 1));
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitise(v, k, depth + 1)]));
    }
    if (typeof value === "string") {
        if (SECRET_KEY.test(key) && value) return `${value.slice(0, 6)}…`;
        if (/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) return "eyJhbGciOi…";
        let v = value.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, anonEmail).replace(PROVIDER_KEY, (m) => `${m.slice(0, m.indexOf("_", 4) + 1 || 3)}…`);
        if (v.length > 240) v = `${v.slice(0, 240)}…`;
        return v;
    }
    return value;
}

// ---------------------------------------------------------------- http

async function call(method, url, { token, body } = {}) {
    const res = await fetch(`${BASE}${url}`, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        redirect: "manual",
        signal: AbortSignal.timeout(15000),
    });
    const type = res.headers.get("content-type") || "";
    const json = type.includes("application/json") ? await res.json().catch(() => null) : null;
    return { status: res.status, json };
}
async function login(email) {
    const r = await call("POST", "/api/auth/login", { body: { email, password: PASSWORD } });
    if (r.json?.mfaRequired || r.json?.mfaSetupRequired) {
        throw new Error(`${email} needs two-factor sign-in (J5). Run this against a local backend started with MFA_REQUIRED_ROLES= (empty), using a demo admin without two-factor turned on.`);
    }
    if (!r.json?.token) throw new Error(`Could not sign in as ${email} (HTTP ${r.status}). Seed the demo accounts first.`);
    return r.json;
}

// ---------------------------------------------------------------- ids from the database

async function context(learnerId) {
    const first = (model, args = {}) => prisma[model].findFirst({ orderBy: { id: "asc" }, ...args }).catch(() => null);
    const lesson = await first("lesson", { include: { module: true } });
    const enrollment =
        (lesson && (await first("enrollment", { where: { studentEmail: ACCOUNTS.learner, batch: { courseId: lesson.module.courseId } } }))) ||
        (await first("enrollment", { where: { studentEmail: ACCOUNTS.learner } })) ||
        (await first("enrollment"));
    const assessment = await first("assessment");
    const question = assessment && (await first("question", { where: { assessmentId: assessment.id } }));
    const coding = await first("question", { where: { questionType: "CODING" } }).catch(() => null);
    const testCase = await first("codingTestCase");
    const submission = await first("assessmentSubmission");
    const certificate = await first("certificate");
    const session = await first("liveSession");
    const room = await first("breakoutRoom");
    const thread = await first("forumDiscussion");
    const comment = await first("forumComment");
    const notification = await first("userNotification", { where: { userId: learnerId } });
    const payment = await first("payment");
    const batch = await first("batch");
    return {
        courseId: lesson?.module.courseId ?? 1,
        moduleId: lesson?.moduleId ?? 1,
        lessonId: lesson?.id ?? 1,
        enrollmentId: enrollment?.id ?? 1,
        assessmentId: assessment?.id ?? 1,
        questionId: (coding || question)?.id ?? 1,
        testCaseId: testCase?.id ?? 1,
        submissionId: submission?.id ?? 1,
        certificateNo: certificate?.certificateNo ?? "CERT-1",
        sessionId: session?.id ?? 1,
        roomId: room?.id ?? 1,
        threadId: thread?.id ?? 1,
        commentId: comment?.id ?? 1,
        notificationId: notification?.id ?? 1,
        paymentId: payment?.id ?? 1,
        batchId: batch?.id ?? 1,
        userId: learnerId,
    };
}

/** Fills {params} using the segment before each parameter to pick the right id. */
function fill(template, ctx) {
    return template.replace(/\{(\w+)\}/g, (_, name, offset) => {
        if (name !== "id") return encodeURIComponent(ctx[name] ?? (name === "role" ? "Instructor" : name === "permission" ? "courses.create" : 1));
        const before = template.slice(0, offset).split("/").filter(Boolean).pop();
        const byResource = {
            courses: ctx.courseId, modules: ctx.moduleId, lessons: ctx.lessonId, enrollments: ctx.enrollmentId,
            users: ctx.userId, assessments: ctx.assessmentId, batches: ctx.batchId, sessions: ctx.sessionId,
            threads: ctx.threadId, discussions: ctx.threadId, comments: ctx.commentId, notifications: ctx.notificationId,
            payments: ctx.paymentId, submissions: ctx.submissionId, questions: ctx.questionId, certificates: ctx.certificateNo,
        };
        return encodeURIComponent(byResource[before] ?? 1);
    });
}

// ---------------------------------------------------------------- run

async function main() {
    const sessions = {};
    for (const [role, email] of Object.entries(ACCOUNTS)) sessions[role] = await login(email);
    const tokens = Object.fromEntries(Object.entries(sessions).map(([r, s]) => [r, s.token]));
    const ctx = await context(sessions.learner.user.id);
    // Forum thread ids come from the forum API itself (it hides deleted/hidden rows).
    const threads = await call("GET", "/api/v1/forum/threads?limit=1", { token: tokens.learner }).catch(() => null);
    if (threads?.json?.data?.[0]?.id) ctx.threadId = threads.json.data[0].id;
    const spec = buildSpec();
    const examples = {};
    const record = (method, template, r) => {
        if (r.status >= 200 && r.status < 300 && r.json) examples[`${method} ${template}`] = [r.status, sanitise(r.json)];
    };

    // 1. every documented GET
    let tried = 0;
    for (const [template, item] of Object.entries(spec.paths)) {
        if (!item.get || SKIP.some((re) => re.test(template))) continue;
        const required = (item.get.parameters || []).filter((prm) => prm.in === "query" && prm.required);
        const query = required
            .map((prm) => {
                const v = prm.example ?? prm.schema?.example ?? prm.schema?.default ?? prm.schema?.enum?.[0] ?? (prm.name === "q" ? "demo" : "1");
                return `${encodeURIComponent(prm.name)}=${encodeURIComponent(v)}`;
            })
            .join("&");
        const url = fill(template, ctx) + (query ? `?${query}` : "");
        tried++;
        for (const role of ["admin", "instructor", "learner"]) {
            const r = await call("GET", url, { token: tokens[role] }).catch(() => ({ status: 0 }));
            if (r.status >= 200 && r.status < 300) {
                record("GET", template, r);
                break;
            }
            if (r.status !== 401 && r.status !== 403) break;
        }
    }

    // 2. scripted writes on records created here (cleaned up below)
    const stamp = Date.now();
    const startedAt = new Date(stamp - 1000);
    const W = (method, template, url, role, body) =>
        call(method, url, { token: tokens[role], body }).then((r) => (record(method, template, r), r));
    const created = { users: [], threads: [], sessions: [], courses: [] };
    try {
        // auth
        await W("POST", "/api/auth/refresh-token", "/api/auth/refresh-token", null, { refreshToken: sessions.learner.refreshToken }).then((r) => {
            if (r.json?.token) tokens.learner = r.json.token;
        });
        await W("POST", "/api/auth/forgot-password", "/api/auth/forgot-password", null, { email: `nobody-${stamp}@example.com` });

        // users (J17)
        const u = await W("POST", "/api/v1/users", "/api/v1/users", "admin", { name: "Docs Example", email: `docs-${stamp}@example.com`, role: "Learner", sendInvite: false });
        const uid = u.json?.data?.id;
        if (uid) {
            created.users.push(uid);
            await W("PATCH", "/api/v1/users/{id}", `/api/v1/users/${uid}`, "admin", { name: "Docs Example Renamed" });
            await W("PATCH", "/api/v1/users/{id}/role", `/api/v1/users/${uid}/role`, "admin", { role: "TA" });
            await W("PATCH", "/api/v1/users/{id}/status", `/api/v1/users/${uid}/status`, "admin", { status: "inactive" });
        }
        await W("POST", "/api/v1/users/import", "/api/v1/users/import", "admin", { csv: `name,email,role\nDry Run,dry-${stamp}@example.com,Learner`, dryRun: true });

        // forum (J14)
        const t = await W("POST", "/api/v1/forum/threads", "/api/v1/forum/threads", "learner", { title: `How do I reset a module's progress? ${stamp}`, body: "I want to redo the first module from the start. Is there a reset option?", tags: ["progress"] });
        const tid = t.json?.data?.id;
        if (tid) {
            created.threads.push(tid);
            await W("POST", "/api/v1/forum/threads/{id}/replies", `/api/v1/forum/threads/${tid}/replies`, "instructor", { body: "Open the module and use Reset progress at the top of the lesson list." });
            await W("GET", "/api/v1/forum/threads/{id}", `/api/v1/forum/threads/${tid}`, "learner");
            await W("GET", "/api/v1/forum/threads/{id}/replies", `/api/v1/forum/threads/${tid}/replies`, "learner");
            await W("PATCH", "/api/v1/forum/threads/{id}", `/api/v1/forum/threads/${tid}`, "learner", { title: `How do I reset a module's progress? (edited) ${stamp}` });
            await W("PATCH", "/api/v1/forum/threads/{id}/solved", `/api/v1/forum/threads/${tid}/solved`, "learner", { solved: true });
            await W("GET", "/api/v1/forum/threads", "/api/v1/forum/threads?limit=2", "learner");
            await W("GET", "/api/v1/forum/search", `/api/v1/forum/search?q=${encodeURIComponent("reset")}`, "learner");
            await W("GET", "/api/v1/notifications", "/api/v1/notifications?limit=2", "learner"); // the reply notified the author
            await W("POST", "/api/v1/forum/bookmarks", "/api/v1/forum/bookmarks", "learner", { threadId: tid });
            await W("GET", "/api/v1/forum/bookmarks", "/api/v1/forum/bookmarks", "learner");
            await W("DELETE", "/api/v1/forum/bookmarks/{threadId}", `/api/v1/forum/bookmarks/${tid}`, "learner");
            await W("POST", "/api/v1/forum/flags", "/api/v1/forum/flags", "instructor", { type: "thread", id: tid, reason: "Example report" });
            await W("GET", "/api/v1/forum/flags", "/api/v1/forum/flags", "admin");
            await W("PATCH", "/api/v1/forum/posts/{id}/action", `/api/v1/forum/posts/${tid}/action`, "admin", { type: "thread", action: "resolve" });
            await W("DELETE", "/api/v1/forum/threads/{id}", `/api/v1/forum/threads/${tid}`, "admin");
        }

        // notifications (J13)
        const newest = await call("GET", "/api/v1/notifications?limit=1", { token: tokens.learner });
        const nid = newest.json?.data?.[0]?.id || ctx.notificationId;
        if (nid) await W("PATCH", "/api/v1/notifications/{id}/read", `/api/v1/notifications/${nid}/read`, "learner");
        await W("PATCH", "/api/v1/notifications/read-all", "/api/v1/notifications/read-all", "learner");

        // sessions (J8)
        const s = await W("POST", "/api/v1/sessions", "/api/v1/sessions", "instructor", { title: `Docs example session ${stamp}`, scheduledAt: new Date(Date.now() + 3600000).toISOString(), durationMinutes: 45 });
        const sid = s.json?.data?.id;
        if (sid) {
            created.sessions.push(sid);
            await W("PATCH", "/api/v1/sessions/{id}/start", `/api/v1/sessions/${sid}/start`, "instructor");
            await W("POST", "/api/v1/sessions/{id}/join-token", `/api/v1/sessions/${sid}/join-token`, "learner");
            await W("POST", "/api/v1/sessions/{id}/attendance", `/api/v1/sessions/${sid}/attendance`, "learner");
            await W("PATCH", "/api/v1/sessions/{id}/end", `/api/v1/sessions/${sid}/end`, "instructor");
        }

        // courses, modules, lessons (J9) -> enrollments (J10) -> questions (J11), on a throwaway course
        const c = await W("POST", "/api/courses", "/api/courses", "admin", { title: `Docs example course ${stamp}`, description: "Throwaway course used to capture API examples.", category: "Docs", price: 0, duration: "1 Hour", status: "INACTIVE" });
        const cid = c.json?.data?.id ?? c.json?.id;
        if (cid) {
            created.courses.push(cid);
            const m = await W("POST", "/api/courses/{id}/modules", `/api/courses/${cid}/modules`, "admin", { title: "Getting started", description: "Set up your tools." });
            const mid = m.json?.data?.id;
            if (mid) {
                await W("PUT", "/api/courses/{id}/modules/{moduleId}", `/api/courses/${cid}/modules/${mid}`, "admin", { title: "Getting started (updated)" });
                const l = await W("POST", "/api/courses/{id}/modules/{moduleId}/lessons", `/api/courses/${cid}/modules/${mid}/lessons`, "admin", { title: "Welcome", content: "<p>Welcome to the course.</p>", durationSeconds: 300 });
                const lid = l.json?.data?.id;
                if (lid) await W("PUT", "/api/courses/{id}/modules/{moduleId}/lessons/{lessonId}", `/api/courses/${cid}/modules/${mid}/lessons/${lid}`, "admin", { title: "Welcome and setup" });
                await W("POST", "/api/courses/{id}/publish", `/api/courses/${cid}/publish`, "admin");

                const batch = await prisma.batch.create({ data: { name: "Docs batch", courseId: cid, instructorName: "Docs", capacity: 5, startDate: new Date(), endDate: new Date(Date.now() + 30 * 86400000), status: "ACTIVE" } });
                const e = await W("POST", "/api/enrollments", "/api/enrollments", "admin", { studentName: "Docs Learner", studentEmail: `docs-learner-${stamp}@example.com`, batchId: batch.id });
                const eid = e.json?.data?.id;
                if (eid) {
                    await W("PATCH", "/api/enrollments/{id}/status", `/api/enrollments/${eid}/status`, "admin", { status: "SUSPENDED" });
                    await W("DELETE", "/api/enrollments/{id}", `/api/enrollments/${eid}`, "admin");
                }

                const assessment = await prisma.assessment.create({ data: { title: "Docs quiz", totalMarks: 10, moduleId: mid } });
                const q = await W("POST", "/api/assessments/{id}/questions", `/api/assessments/${assessment.id}/questions`, "admin", { questionType: "MCQ", questionText: "Which keyword creates a subclass in Java?", marks: 2, options: [{ optionText: "extends", isCorrect: true }, { optionText: "implements", isCorrect: false }] });
                const qid = q.json?.data?.id;
                if (qid) {
                    await W("PATCH", "/api/assessments/{id}/questions/{questionId}", `/api/assessments/${assessment.id}/questions/${qid}`, "admin", { marks: 3 });
                    await W("DELETE", "/api/assessments/{id}/questions/{questionId}", `/api/assessments/${assessment.id}/questions/${qid}`, "admin");
                }
                await prisma.assessment.delete({ where: { id: assessment.id } }).catch(() => {});

                await W("PATCH", "/api/courses/{id}/unpublish", `/api/courses/${cid}/unpublish`, "admin");
                if (lid) await W("DELETE", "/api/courses/{id}/modules/{moduleId}/lessons/{lessonId}", `/api/courses/${cid}/modules/${mid}/lessons/${lid}`, "admin");
                await W("DELETE", "/api/courses/{id}/modules/{moduleId}", `/api/courses/${cid}/modules/${mid}`, "admin");
            }
        }

        // auth: logout last (revokes the learner token)
        await W("POST", "/api/auth/logout", "/api/auth/logout", "learner", { refreshToken: sessions.learner.refreshToken });
    } finally {
        // clean up what was created (the forum API only soft-deletes, so remove the row too;
        // its replies, votes, bookmarks, tags and reports cascade)
        for (const id of created.threads) await prisma.forumDiscussion.delete({ where: { id } }).catch(() => {});
        for (const id of created.courses) {
            const modules = await prisma.module.findMany({ where: { courseId: id }, select: { id: true } }).catch(() => []);
            const moduleIds = modules.map((m) => m.id);
            await prisma.assessment.deleteMany({ where: { moduleId: { in: moduleIds } } }).catch(() => {});
            await prisma.enrollment.deleteMany({ where: { batch: { courseId: id } } }).catch(() => {});
            await prisma.batch.deleteMany({ where: { courseId: id } }).catch(() => {});
            await prisma.course.delete({ where: { id } }).catch(() => {});
        }
        // notifications the run caused (reply to the learner's thread, user invites)
        await prisma.userNotification
            .deleteMany({ where: { createdAt: { gte: startedAt }, userId: { in: [sessions.learner.user.id, sessions.instructor.user.id, sessions.admin.user.id, ...created.users] } } })
            .catch(() => {});
        for (const id of created.sessions) {
            await prisma.liveAttendee.deleteMany({ where: { sessionId: id } }).catch(() => {});
            await prisma.liveSession.delete({ where: { id } }).catch(() => {});
        }
        for (const id of created.users) {
            await prisma.adminAuditLog.deleteMany({ where: { targetUserId: id } }).catch(() => {});
            await prisma.revokedAccessToken.deleteMany({ where: { jti: `user-cutoff:${id}` } }).catch(() => {});
            await prisma.authToken.deleteMany({ where: { userId: id } }).catch(() => {});
            await prisma.user.delete({ where: { id } }).catch(() => {});
        }
    }

    const sorted = Object.fromEntries(Object.entries(examples).sort(([a], [b]) => a.split(" ")[1].localeCompare(b.split(" ")[1]) || a.localeCompare(b)));
    fs.writeFileSync(OUT, `${JSON.stringify(sorted, null, 2)}\n`);
    console.log(`GET endpoints tried: ${tried}; examples captured: ${Object.keys(sorted).length} -> ${path.relative(process.cwd(), OUT)}`);
}

main()
    .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
    })
    .finally(() => prisma.$disconnect());
