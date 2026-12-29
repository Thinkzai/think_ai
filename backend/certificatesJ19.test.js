// J19: certificate APIs - generate, get, list, share, download, verify.
// Database, S3 and the email queue are stubbed in memory.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const fs = require("node:fs");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET ||= "j19-certificate-test-secret-with-enough-length";
process.env.TOKEN_REVOCATION_SYNC = "off";
process.env.CERTIFICATE_BUCKET = "thinkz-certificates-test";
process.env.PUBLIC_API_URL = "https://api.thinkz.test";
delete process.env.CERTIFICATE_STORAGE;

const prisma = require("./config/database");
const revocation = require("./services/accessTokenRevocation");
const queue = require("./services/notificationQueueService");
const progressRepository = require("./repositories/lessonProgressRepository");
const assessmentService = require("./services/assessmentService");
const attendanceService = require("./services/attendanceService");

// ---------------- in-memory data ----------------
const db = {
    users: [
        { id: 1, email: "admin@example.com", role: "Admin", status: "ACTIVE", name: "Admin" },
        { id: 2, email: "learner@example.com", role: "Learner", status: "ACTIVE", name: "Asha Rao" },
        { id: 3, email: "other@example.com", role: "Learner", status: "ACTIVE", name: "Other Learner" },
        { id: 4, email: "instructor@example.com", role: "Instructor", status: "ACTIVE", name: "Priya Nair" },
        { id: 5, email: "ta@example.com", role: "TA", status: "ACTIVE", name: "Teaching Assistant" },
    ],
    enrollments: [],
    certificates: [],
    progress: {},
    assessments: {},
    emails: [],
    s3: new Map(),
};
const course = { id: 9, title: "React Fundamentals", instructorName: "Priya Nair" };
function addEnrollment(id, email, name, { courseAccess = true, completion = 100, passed = true } = {}) {
    db.enrollments.push({ id, studentEmail: email, studentName: name, courseAccess, batch: { id: 1, name: "Batch A", courseId: 9, course } });
    db.progress[id] = { totalLessons: 10, completedLessons: completion / 10, completionPercentage: completion };
    db.assessments[id] = passed
        ? { allPassed: true, totalAssessments: 2, passedAssessments: 2, failedAssessments: 0 }
        : { allPassed: false, totalAssessments: 2, passedAssessments: 1, failedAssessments: 1 };
}
function reset() {
    db.enrollments = [];
    db.certificates = [];
    db.emails = [];
    db.s3.clear();
    addEnrollment(10, "learner@example.com", "Asha Rao");
    addEnrollment(11, "other@example.com", "Other Learner");
    addEnrollment(12, "learner@example.com", "Asha Rao", { completion: 60 });
    addEnrollment(13, "learner@example.com", "Asha Rao", { courseAccess: false });
    addEnrollment(14, "LEARNER@Example.com", "Asha Rao", { passed: false });
}

const saved = {};
function stub(target, name, fn, label) {
    saved[label] = [target, name, target[name]];
    target[name] = fn;
}
const enrollmentOf = (id) => db.enrollments.find((e) => e.id === id);
const withEnrollment = (c, include) => (c && include?.enrollment ? { ...c, enrollment: enrollmentOf(c.enrollmentId) } : c && { ...c });
function findCert(where) {
    return db.certificates.find((c) =>
        (where.id !== undefined && c.id === where.id) ||
        (where.certificateNo !== undefined && c.certificateNo === where.certificateNo) ||
        (where.enrollmentId !== undefined && c.enrollmentId === where.enrollmentId) ||
        (where.shareToken !== undefined && c.shareToken === where.shareToken)) || null;
}

stub(prisma.user, "findUnique", async ({ where }) => db.users.find((u) => u.id === where.id) || null, "user.findUnique");
stub(prisma.enrollment, "findUnique", async ({ where }) => enrollmentOf(where.id) || null, "enrollment.findUnique");
stub(prisma.certificate, "findUnique", async ({ where, include }) => withEnrollment(findCert(where), include), "certificate.findUnique");
stub(prisma.certificate, "findMany", async ({ where, include }) => {
    const email = where.enrollment.studentEmail.equals.toLowerCase();
    return db.certificates
        .filter((c) => enrollmentOf(c.enrollmentId)?.studentEmail.toLowerCase() === email)
        .sort((a, b) => b.id - a.id)
        .map((c) => withEnrollment(c, include));
}, "certificate.findMany");
stub(prisma.certificate, "create", async ({ data }) => {
    if (findCert({ enrollmentId: data.enrollmentId })) throw Object.assign(new Error("unique"), { code: "P2002" });
    const row = { id: db.certificates.length + 1, issuedAt: new Date(), createdAt: new Date(), pdfUrl: null, shareToken: null, sharedAt: null, shareExpiresAt: null, shareViews: 0, ...data };
    db.certificates.push(row);
    return { ...row };
}, "certificate.create");
stub(prisma.certificate, "update", async ({ where, data, include }) => {
    const row = findCert(where);
    for (const [k, v] of Object.entries(data)) row[k] = v && typeof v === "object" && "increment" in v ? row[k] + v.increment : v;
    return withEnrollment(row, include);
}, "certificate.update");
stub(progressRepository, "getProgressSummary", async (id) => db.progress[id], "progress");
stub(assessmentService, "getEnrollmentAssessmentStatus", async (id) => db.assessments[id], "assessments");
// J18: no live classes in these courses, so the attendance rule does not apply.
stub(attendanceService, "certificateRequirement", async () => ({ applicable: false, percentage: null, required: 75, requirementMet: true }), "attendance");
stub(queue, "enqueue", (job) => { db.emails.push(job); return job; }, "enqueue");

// Fake S3: stores objects in memory.
const storage = require("./services/certificateStorage");
storage._setS3ClientForTests({
    async send(command) {
        const { Bucket, Key, Body } = command.input;
        if (command.constructor.name === "PutObjectCommand") {
            db.s3.set(`${Bucket}/${Key}`, { body: Buffer.from(Body), input: command.input });
            return {};
        }
        const object = db.s3.get(`${Bucket}/${Key}`);
        if (!object) throw Object.assign(new Error("missing"), { name: "NoSuchKey" });
        return { Body: { transformToByteArray: async () => new Uint8Array(object.body) } };
    },
});

const { getTokenSecret } = require("./config/authConfig");
const links = require("./services/certificateLinks");
const { certificateEmail } = require("./services/notificationService");

test.after(() => {
    for (const [target, name, fn] of Object.values(saved)) target[name] = fn;
    storage._setS3ClientForTests(null);
    revocation._reset();
});

// ---------------- HTTP ----------------
let base;
let server;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/certificates", require("./routes/certificateRoutes"));
    app.use((err, req, res, _next) => res.status(err.status || 500).json({ success: false, code: err.code || "INTERNAL_ERROR", message: err.message }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

const tokenFor = (id) => {
    const u = db.users.find((x) => x.id === id);
    return jwt.sign({ id: u.id, email: u.email, role: u.role, iatMs: Date.now() }, getTokenSecret(), { expiresIn: "1h", jwtid: `t-${id}-${Math.random()}` });
};
const ADMIN = 1, LEARNER = 2, OTHER = 3, INSTRUCTOR = 4, TA = 5;

async function call(method, url, { body, as, raw } = {}) {
    const res = await fetch(url.startsWith("http") ? url : `${base}${url}`, {
        method,
        headers: { "Content-Type": "application/json", ...(as ? { Authorization: `Bearer ${tokenFor(as)}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (raw) return { status: res.status, type: res.headers.get("content-type"), bytes: Buffer.from(await res.arrayBuffer()) };
    return { status: res.status, body: await res.json() };
}
/** downloadUrl / shareUrl point at PUBLIC_API_URL; send them to the test server instead. */
const local = (url) => url.replace("https://api.thinkz.test", base);

async function issue(enrollmentId = 10, as = LEARNER) {
    return call("POST", "/api/certificates/generate", { body: { enrollmentId }, as });
}

// ---------------- tests ----------------

test("TC-J19-01: a learner generates their certificate; PDF goes to S3 and the email has a download link", async () => {
    reset();
    const res = await issue();
    assert.equal(res.status, 201);
    assert.equal(res.body.created, true);
    const cert = res.body.data;
    assert.match(cert.certificateNo, /^CERT-\d{4}-[0-9A-F]{10}$/);
    assert.equal(cert.status, "ISSUED");
    assert.equal(cert.studentName, "Asha Rao");
    assert.equal(cert.courseName, "React Fundamentals");
    assert.equal(cert.pdfUrl, undefined, "the storage location is never returned");
    assert.match(cert.downloadUrl, /\/api\/certificates\/CERT-[^/]+\/download\?token=/);
    assert.equal(cert.verifyUrl, `https://api.thinkz.test/api/certificates/verify/${cert.certificateNo}`);

    const stored = db.s3.get(`thinkz-certificates-test/certificates/${cert.certificateNo}.pdf`);
    assert.ok(stored, "PDF uploaded to the certificate bucket");
    assert.equal(stored.body.subarray(0, 5).toString(), "%PDF-");
    assert.equal(stored.input.ContentType, "application/pdf");
    assert.equal(stored.input.ServerSideEncryption, "AES256");
    assert.equal(db.certificates[0].pdfUrl, `s3://thinkz-certificates-test/certificates/${cert.certificateNo}.pdf`);

    assert.equal(db.emails.length, 1);
    const email = db.emails[0];
    assert.equal(email.to, "learner@example.com");
    assert.equal(email.type, "certificate-issued");
    assert.match(email.text, /Download your PDF: https:\/\/api\.thinkz\.test\/api\/certificates\/CERT-[^/]+\/download\?token=/);
    assert.match(email.html, /Download your certificate \(PDF\)/);
});

test("TC-J19-02: generating again returns the same certificate and sends no second email", async () => {
    reset();
    const first = await issue();
    const again = await issue();
    assert.equal(again.status, 200);
    assert.equal(again.body.created, false);
    assert.equal(again.body.data.certificateNo, first.body.data.certificateNo);
    assert.equal(db.certificates.length, 1);
    assert.equal(db.emails.length, 1);
});

test("TC-J19-03: not eligible -> 409 NOT_ELIGIBLE with details; locked access -> 403 PAYMENT_REQUIRED; nothing is created", async () => {
    reset();
    const lowProgress = await issue(12);
    assert.equal(lowProgress.status, 409);
    assert.equal(lowProgress.body.code, "NOT_ELIGIBLE");
    assert.equal(lowProgress.body.details.completionPercentage, 60);
    assert.equal(lowProgress.body.details.requiredPercentage, 80);

    const failedTest = await issue(14);
    assert.equal(failedTest.status, 409);
    assert.equal(failedTest.body.code, "NOT_ELIGIBLE");
    assert.deepEqual(failedTest.body.details, { passedAssessments: 1, totalAssessments: 2 });

    const locked = await issue(13);
    assert.equal(locked.status, 403);
    assert.equal(locked.body.code, "PAYMENT_REQUIRED");

    assert.equal(db.certificates.length, 0);
    assert.equal(db.s3.size, 0);
    assert.equal(db.emails.length, 0);
});

test("TC-J19-04: who may generate: own enrollment, Admin/Instructor for anyone; other learners and TAs cannot", async () => {
    reset();
    assert.equal((await issue(11, LEARNER)).body.code, "FORBIDDEN");
    assert.equal((await issue(11, TA)).status, 403);
    assert.equal((await issue(11, INSTRUCTOR)).status, 201);
    assert.equal((await issue(10, ADMIN)).status, 201);
    assert.equal(db.emails.map((e) => e.to).sort().join(","), "learner@example.com,other@example.com");
});

test("TC-J19-05: generate input checks: missing/bad id 400, unknown enrollment 404, no sign-in 401", async () => {
    reset();
    const missing = await call("POST", "/api/certificates/generate", { body: {}, as: LEARNER });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, "VALIDATION_ERROR");
    assert.equal(missing.body.field, "enrollmentId");
    assert.equal((await call("POST", "/api/certificates/generate", { body: { enrollmentId: "abc" }, as: LEARNER })).status, 400);
    const unknown = await issue(999);
    assert.equal(unknown.status, 404);
    assert.equal(unknown.body.code, "ENROLLMENT_NOT_FOUND");
    const anonymous = await call("POST", "/api/certificates/generate", { body: { enrollmentId: 10 } });
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.code, "AUTH_REQUIRED");
});

test("TC-J19-06: GET /certificates/:id works by id or number for the holder and staff only", async () => {
    reset();
    const cert = (await issue()).body.data;
    for (const key of [String(cert.id), cert.certificateNo]) {
        const res = await call("GET", `/api/certificates/${key}`, { as: LEARNER });
        assert.equal(res.status, 200);
        assert.equal(res.body.data.certificateNo, cert.certificateNo);
    }
    assert.equal((await call("GET", `/api/certificates/${cert.id}`, { as: TA })).status, 200);
    assert.equal((await call("GET", `/api/certificates/${cert.id}`, { as: INSTRUCTOR })).status, 200);
    const other = await call("GET", `/api/certificates/${cert.id}`, { as: OTHER });
    assert.equal(other.status, 403);
    assert.equal(other.body.code, "FORBIDDEN");
    const missing = await call("GET", "/api/certificates/CERT-2026-0000000000", { as: ADMIN });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, "CERTIFICATE_NOT_FOUND");
    assert.equal((await call("GET", `/api/certificates/${cert.id}`)).status, 401);
});

test("TC-J19-07: GET /certificates/user/:id lists own certificates ('me' works); staff can list anyone", async () => {
    reset();
    await issue(10);
    await issue(11, OTHER);
    const mine = await call("GET", "/api/certificates/user/me", { as: LEARNER });
    assert.equal(mine.status, 200);
    assert.equal(mine.body.total, 1);
    assert.equal(mine.body.user.email, "learner@example.com");
    assert.equal(mine.body.data[0].courseName, "React Fundamentals");
    assert.equal((await call("GET", "/api/certificates/user/2", { as: LEARNER })).body.total, 1);

    const notMine = await call("GET", "/api/certificates/user/3", { as: LEARNER });
    assert.equal(notMine.status, 403);
    const byAdmin = await call("GET", "/api/certificates/user/3", { as: ADMIN });
    assert.equal(byAdmin.status, 200);
    assert.equal(byAdmin.body.total, 1);
    assert.equal(byAdmin.body.data[0].studentName, "Other Learner");
    assert.equal((await call("GET", "/api/certificates/user/404", { as: ADMIN })).status, 404);
    assert.equal((await call("GET", "/api/certificates/user/x", { as: ADMIN })).status, 400);
});

test("TC-J19-08: download: signed link without sign-in, or signed in as holder/staff; everything else refused", async () => {
    reset();
    const cert = (await issue()).body.data;

    const withLink = await call("GET", local(cert.downloadUrl), { raw: true });
    assert.equal(withLink.status, 200);
    assert.equal(withLink.type, "application/pdf");
    assert.equal(withLink.bytes.subarray(0, 5).toString(), "%PDF-");

    const emailLink = /(https:\/\/\S+download\?token=\S+)/.exec(db.emails[0].text)[1];
    assert.equal((await call("GET", local(emailLink), { raw: true })).status, 200, "the email link works");

    assert.equal((await call("GET", `/api/certificates/${cert.certificateNo}/download`, { as: LEARNER, raw: true })).status, 200);
    assert.equal((await call("GET", `/api/certificates/${cert.certificateNo}/download`, { as: TA, raw: true })).status, 200);
    assert.equal((await call("GET", `/api/certificates/${cert.certificateNo}/download`, { as: OTHER })).status, 403);

    const anonymous = await call("GET", `/api/certificates/${cert.certificateNo}/download`);
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.code, "AUTH_REQUIRED");

    const forged = await call("GET", `/api/certificates/${cert.certificateNo}/download?token=not-a-token`);
    assert.equal(forged.body.code, "DOWNLOAD_LINK_INVALID");

    // A link for certificate A cannot open certificate B.
    const other = (await issue(11, OTHER)).body.data;
    const tokenA = new URL(cert.downloadUrl).searchParams.get("token");
    assert.equal((await call("GET", `/api/certificates/${other.certificateNo}/download?token=${tokenA}`)).status, 401);

    const expired = jwt.sign({ purpose: "certificate-pdf", cid: cert.id, no: cert.certificateNo }, getTokenSecret(), { algorithm: "HS256", audience: "certificate-download", expiresIn: -10 });
    assert.equal((await call("GET", `/api/certificates/${cert.certificateNo}/download?token=${expired}`)).status, 401);
});

test("TC-J19-09: share: holder turns on a public link with LinkedIn add-to-profile; the public view hides private data", async () => {
    reset();
    const cert = (await issue()).body.data;
    const shared = await call("POST", `/api/certificates/${cert.certificateNo}/share`, { body: {}, as: LEARNER });
    assert.equal(shared.status, 201);
    const { shareUrl, pdfUrl, linkedInUrl, expiresAt } = shared.body.data;
    assert.match(shareUrl, /^https:\/\/api\.thinkz\.test\/api\/certificates\/shared\/[A-Za-z0-9_-]{32}$/);
    assert.equal(pdfUrl, `${shareUrl}/pdf`);
    assert.equal(expiresAt, null);
    const linkedIn = new URL(linkedInUrl);
    assert.equal(linkedIn.hostname, "www.linkedin.com");
    assert.equal(linkedIn.searchParams.get("certId"), cert.certificateNo);
    assert.equal(linkedIn.searchParams.get("organizationName"), "Thinkz AI");

    const publicView = await call("GET", local(shareUrl));
    assert.equal(publicView.status, 200);
    assert.equal(publicView.body.data.studentName, "Asha Rao");
    assert.equal(publicView.body.data.verified, true);
    for (const hidden of ["studentEmail", "enrollmentId", "pdfUrl_raw", "id", "shareToken"]) assert.equal(publicView.body.data[hidden], undefined, hidden);
    assert.doesNotMatch(JSON.stringify(publicView.body), /learner@example\.com|s3:\/\//);

    const pdf = await call("GET", local(pdfUrl), { raw: true });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.bytes.subarray(0, 5).toString(), "%PDF-");

    const view = await call("GET", `/api/certificates/${cert.id}`, { as: LEARNER });
    assert.equal(view.body.data.share.active, true);
    assert.equal(view.body.data.share.views, 1);
});

test("TC-J19-10: share again keeps the link; regenerate replaces it; DELETE turns it off at once", async () => {
    reset();
    const cert = (await issue()).body.data;
    const first = (await call("POST", `/api/certificates/${cert.id}/share`, { body: {}, as: LEARNER })).body.data.shareUrl;
    const same = await call("POST", `/api/certificates/${cert.id}/share`, { body: {}, as: LEARNER });
    assert.equal(same.status, 200);
    assert.equal(same.body.data.shareUrl, first);

    const fresh = await call("POST", `/api/certificates/${cert.id}/share`, { body: { regenerate: true }, as: LEARNER });
    assert.equal(fresh.status, 201);
    assert.notEqual(fresh.body.data.shareUrl, first);
    assert.equal((await call("GET", local(first))).body.code, "SHARE_LINK_INVALID");

    const off = await call("DELETE", `/api/certificates/${cert.id}/share`, { as: LEARNER });
    assert.deepEqual(off.body.data, { certificateNo: cert.certificateNo, shared: false });
    assert.equal((await call("GET", local(fresh.body.data.shareUrl))).status, 404);
    assert.equal((await call("GET", `${local(fresh.body.data.shareUrl)}/pdf`)).status, 404);
});

test("TC-J19-11: share rules: holder or admin only, PDF must exist, expiry 1-365 days, expired links stop working", async () => {
    reset();
    const cert = (await issue()).body.data;
    assert.equal((await call("POST", `/api/certificates/${cert.id}/share`, { body: {}, as: TA })).status, 403);
    assert.equal((await call("POST", `/api/certificates/${cert.id}/share`, { body: {}, as: OTHER })).status, 403);
    assert.equal((await call("POST", `/api/certificates/${cert.id}/share`, { body: {}, as: ADMIN })).status, 201);

    const bad = await call("POST", `/api/certificates/${cert.id}/share`, { body: { expiresInDays: 0 }, as: LEARNER });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.field, "expiresInDays");
    const timed = await call("POST", `/api/certificates/${cert.id}/share`, { body: { expiresInDays: 30 }, as: LEARNER });
    const days = (new Date(timed.body.data.expiresAt) - Date.now()) / 86400000;
    assert.ok(days > 29.9 && days <= 30, `expires in ${days} days`);

    db.certificates[0].shareExpiresAt = new Date(Date.now() - 1000);
    assert.equal((await call("GET", local(timed.body.data.shareUrl))).body.code, "SHARE_LINK_INVALID");

    db.certificates[0].pdfUrl = null;
    const pending = await call("POST", `/api/certificates/${cert.id}/share`, { body: { regenerate: true }, as: LEARNER });
    assert.equal(pending.status, 409);
    assert.equal(pending.body.code, "CERTIFICATE_PENDING");
    assert.equal((await call("GET", "/api/certificates/shared/short")).status, 404);
});

test("TC-J19-12: verify is public and shows only public fields; ids and unknown numbers are 404", async () => {
    reset();
    const cert = (await issue()).body.data;
    const res = await call("GET", `/api/certificates/verify/${cert.certificateNo}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.valid, true);
    assert.equal(res.body.data.certificate.courseName, "React Fundamentals");
    assert.equal(res.body.data.certificate.issuer, "Thinkz AI");
    assert.doesNotMatch(JSON.stringify(res.body), /learner@example\.com|pdfUrl|enrollmentId|s3:\/\//);
    assert.equal((await call("GET", `/api/certificates/verify/${cert.id}`)).status, 404, "plain ids are not accepted");
    assert.equal((await call("GET", "/api/certificates/verify/CERT-2026-FFFFFFFFFF")).body.code, "CERTIFICATE_NOT_FOUND");
});

test("TC-J19-13: eligibility and enrollment lookups now need sign-in and ownership", async () => {
    reset();
    assert.equal((await call("GET", "/api/certificates/eligibility/10")).status, 401);
    assert.equal((await call("GET", "/api/certificates/eligibility/11", { as: LEARNER })).status, 403);
    const own = await call("GET", "/api/certificates/eligibility/10", { as: LEARNER });
    assert.equal(own.status, 200);
    assert.equal(own.body.data.eligible, true);
    assert.equal((await call("GET", "/api/certificates/eligibility/12", { as: TA })).body.data.eligible, false);

    assert.equal((await call("GET", "/api/certificates/enrollment/10", { as: LEARNER })).body.code, "CERTIFICATE_NOT_FOUND");
    await issue();
    const found = await call("GET", "/api/certificates/enrollment/10", { as: LEARNER });
    assert.equal(found.status, 200);
    assert.equal(found.body.data.status, "ISSUED");
    assert.equal((await call("GET", "/api/certificates/enrollment/10", { as: OTHER })).status, 403);
    assert.equal((await call("GET", "/api/certificates/enrollment/10")).status, 401);
});

test("TC-J19-14: storage safety: local files only from the certificates folder; missing or non-PDF files are refused", async () => {
    await assert.rejects(storage.read(path.resolve(__dirname, "package.json")), { code: "INVALID_CERTIFICATE_PATH" });
    await assert.rejects(storage.read(path.join(storage.LOCAL_DIR, "..", "..", ".env")), { code: "INVALID_CERTIFICATE_PATH" });
    await assert.rejects(storage.read(path.join(storage.LOCAL_DIR, "CERT-missing-j19-test.pdf")), { code: "CERTIFICATE_PENDING" });
    await assert.rejects(storage.read(null), { code: "CERTIFICATE_PENDING" });
    await assert.rejects(storage.read("s3://thinkz-certificates-test/certificates/none.pdf"), { code: "CERTIFICATE_PENDING" });
    await assert.rejects(storage.save("../escape", Buffer.from("%PDF-1")), { code: "INVALID_CERTIFICATE" });
    await assert.rejects(storage.save("CERT-ok", Buffer.from("not a pdf")), { code: "INVALID_CERTIFICATE" });

    // Local mode (no bucket): saved inside generated/certificates and read back.
    process.env.CERTIFICATE_STORAGE = "local";
    const name = `CERT-J19-TEST-${Date.now()}`;
    try {
        assert.equal(storage.mode(), "local");
        const saved = await storage.save(name, Buffer.from("%PDF-1.4 test"));
        assert.equal(path.dirname(saved), storage.LOCAL_DIR);
        assert.equal((await storage.read(saved)).toString(), "%PDF-1.4 test");
    } finally {
        delete process.env.CERTIFICATE_STORAGE;
        fs.rmSync(path.join(storage.LOCAL_DIR, `${name}.pdf`), { force: true });
    }

    // Certificates issued by the LMS module (/api/lms) in local mode.
    const lmsDir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "j19-lms-"));
    process.env.LMS_LOCAL_CERTIFICATE_DIR = lmsDir;
    try {
        fs.writeFileSync(path.join(lmsDir, "CERT-lms-1.pdf"), "%PDF-1.4 lms");
        assert.equal((await storage.read("local-certificate://CERT-lms-1.pdf")).toString(), "%PDF-1.4 lms");
        await assert.rejects(storage.read("local-certificate://CERT-lms-2.pdf"), { code: "CERTIFICATE_PENDING" });
        await assert.rejects(storage.read("local-certificate://../x.pdf"), { code: "INVALID_CERTIFICATE_PATH" });
        assert.equal(storage.isCurrent("local-certificate://CERT-lms-1.pdf"), false);
    } finally {
        delete process.env.LMS_LOCAL_CERTIFICATE_DIR;
        fs.rmSync(lmsDir, { recursive: true, force: true });
    }
});

test("TC-J19-16: the LMS guard lets /api/certificates reach the J19 routes", () => {
    const lmsIndex = fs.readFileSync(path.join(__dirname, "lms/index.js"), "utf8");
    assert.match(lmsIndex, /\/\^\\\/certificates\(\\\/\|\$\)\/\.test\(req\.path\)/);
    assert.doesNotMatch(lmsIndex, /"\/certificates\/generate"/);
    const lmsRouter = fs.readFileSync(path.join(__dirname, "lms/router.js"), "utf8");
    const aliases = lmsRouter.slice(lmsRouter.indexOf("function canonicalAliases"));
    assert.doesNotMatch(aliases, /^\s*"\/certificates\/generate",/m);
});

test("TC-J19-15: certificate PDFs are no longer public static files, and the email escapes names", () => {
    const appSource = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
    assert.doesNotMatch(appSource, /express\.static\([\s\S]{0,80}generated\/certificates/);

    const email = certificateEmail({
        name: "<b>Asha</b>",
        courseName: "React",
        certificateId: "CERT-1",
        certificateUrl: "https://api.thinkz.test/verify",
        downloadUrl: "https://api.thinkz.test/download?token=a&b=1",
    });
    assert.match(email.html, /&lt;b&gt;Asha&lt;\/b&gt;/);
    assert.match(email.html, /token=a&amp;b=1/);
    assert.match(email.text, /Download your PDF: https:\/\/api\.thinkz\.test\/download/);

    const noLink = certificateEmail({ name: "A", courseName: "C", certificateId: "X", certificateUrl: "u" });
    assert.doesNotMatch(noLink.text, /Download/);
    assert.ok(links.emailLinkSeconds() >= 86400);
});
