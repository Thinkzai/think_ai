// J17: user management for admins.
//   list / search / get / create / update profile / delete (only without history)
//   status (deactivation signs the user out everywhere, immediately)
//   role (old tokens stop working, so the new role applies at once)
//   CSV import (dry run, per-row results, invite emails)
//   activity timeline built from existing tables
// Every change is written to AdminAuditLog.
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const prisma = require("../config/database");
const authTokens = require("./authTokenService");
const revocation = require("./accessTokenRevocation");
const legacyAudit = require("./auditLogService");
const { sendEmail } = require("./notificationService");

const BCRYPT_COST = 12;
const ROLES = ["Learner", "Instructor", "TA", "Admin"];
const IMPORT_ROLES = ["Learner", "Instructor", "TA"]; // admins are never created from a file
const MAX_IMPORT_ROWS = 1000;
const USER_SELECT = { id: true, name: true, email: true, role: true, status: true, emailVerifiedAt: true, createdAt: true, updatedAt: true };

class UserError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message);
        this.status = status;
        this.code = code;
        Object.assign(this, extra);
    }
}

const isAdminRole = (role) => ["ADMIN", "SUPERADMIN"].includes(String(role || "").toUpperCase());
const view = (u) => (u ? { ...u, status: String(u.status || "ACTIVE").toLowerCase(), emailVerified: Boolean(u.emailVerifiedAt) } : u);
const appUrl = () => String(process.env.APP_URL || process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/+$/, "");
const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function audit(actor, action, targetUserId, details) {
    return prisma.adminAuditLog.create({ data: { actorId: Number(actor?.id) || null, action, targetUserId, details: details ?? undefined } });
}

async function load(id) {
    const user = await prisma.user.findUnique({ where: { id }, select: USER_SELECT });
    if (!user) throw new UserError(404, "USER_NOT_FOUND", "User not found.");
    return user;
}

/** Never leave the platform without an active admin. */
async function assertNotLastActiveAdmin(user, what) {
    if (!isAdminRole(user.role) || user.status === "INACTIVE") return;
    const others = await prisma.user.count({ where: { id: { not: user.id }, status: "ACTIVE", role: { in: ["Admin", "SuperAdmin", "ADMIN", "SUPERADMIN"] } } });
    if (others === 0) throw new UserError(409, "LAST_ADMIN", `You cannot ${what} the last active admin.`);
}

function assertNotSelf(actor, id, message) {
    if (Number(actor?.id) === id) throw new UserError(400, "CANNOT_CHANGE_SELF", message);
}

/** SuperAdmin accounts can only be changed by a SuperAdmin. */
function assertCanManage(actor, target) {
    if (String(target.role).toUpperCase() === "SUPERADMIN" && String(actor?.role).toUpperCase() !== "SUPERADMIN") {
        throw new UserError(403, "FORBIDDEN", "Only a SuperAdmin can change a SuperAdmin account.");
    }
}

async function sendInvite(user) {
    try {
        const { token } = await authTokens.createOneTimeToken(user.id, authTokens.TYPES.PASSWORD_RESET);
        const link = `${appUrl()}/reset-password/${encodeURIComponent(token)}`;
        await sendEmail({
            to: user.email,
            subject: "Your Thinkz AI account is ready",
            text: `Hi ${user.name || "there"},\n\nAn account has been created for you on Thinkz AI. Set your password here (link valid for 30 minutes, works once):\n${link}\n\nIf the link has expired, use "Forgot password" on the sign-in page.`,
            html: `<p>Hi ${escapeHtml(user.name || "there")},</p><p>An account has been created for you on Thinkz AI. Set your password here (link valid for 30 minutes, works once):</p><p><a href="${link}">Set my password</a></p><p>If the link has expired, use "Forgot password" on the sign-in page.</p>`,
        });
        return true;
    } catch (error) {
        console.warn(`[users] invite email failed for user ${user.id}: ${error.message}`);
        return false;
    }
}

// ---------------------------------------------------------------- read

function listWhere({ q, role, status }) {
    const where = {};
    if (role) where.role = { equals: role, mode: "insensitive" };
    if (status) where.status = status;
    if (q) {
        const term = q.trim();
        where.OR = [{ name: { contains: term, mode: "insensitive" } }, { email: { contains: term, mode: "insensitive" } }, ...(/^\d+$/.test(term) ? [{ id: Number(term) }] : [])];
    }
    return where;
}

async function list({ page, limit, q, role, status, sort }) {
    const where = listWhere({ q, role, status });
    const orderBy = sort === "name" ? [{ name: "asc" }, { id: "asc" }] : sort === "oldest" ? [{ createdAt: "asc" }, { id: "asc" }] : [{ createdAt: "desc" }, { id: "desc" }];
    const [total, rows] = await Promise.all([prisma.user.count({ where }), prisma.user.findMany({ where, select: USER_SELECT, orderBy, skip: (page - 1) * limit, take: limit })]);
    return { items: rows.map(view), meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}

/** Quick lookup for pickers: exact email / id first, then name or email matches. */
async function search({ q, limit, role, status }) {
    const rows = await prisma.user.findMany({ where: listWhere({ q, role, status }), select: USER_SELECT, orderBy: [{ name: "asc" }, { id: "asc" }], take: 200 });
    const term = q.trim().toLowerCase();
    const rank = (u) => (String(u.id) === term || u.email.toLowerCase() === term ? 0 : u.email.toLowerCase().startsWith(term) || String(u.name || "").toLowerCase().startsWith(term) ? 1 : 2);
    return rows.sort((a, b) => rank(a) - rank(b)).slice(0, limit).map(view);
}

async function get(id) {
    return view(await load(id));
}

// ---------------------------------------------------------------- write

async function create(actor, { name, email, password, role, sendInvite: invite }) {
    if (await prisma.user.findUnique({ where: { email } })) throw new UserError(409, "EMAIL_TAKEN", "A user with this email already exists.", { field: "email" });
    // Without a password the account gets a random one and the user sets their own from the invite.
    const hash = await bcrypt.hash(password || crypto.randomBytes(32).toString("base64url"), BCRYPT_COST);
    let user;
    try {
        user = await prisma.user.create({ data: { name, email, password: hash, role }, select: USER_SELECT });
    } catch (error) {
        if (error?.code === "P2002") throw new UserError(409, "EMAIL_TAKEN", "A user with this email already exists.", { field: "email" });
        throw error;
    }
    const inviteSent = invite || !password ? await sendInvite(user) : false;
    await audit(actor, "user.create", user.id, { email, role, inviteSent });
    return { user: view(user), inviteSent };
}

async function update(actor, id, patch) {
    const user = await load(id);
    assertCanManage(actor, user);
    const data = {};
    if (patch.name !== undefined) data.name = patch.name;
    if (patch.email !== undefined && patch.email !== user.email) {
        if (await prisma.user.findFirst({ where: { email: patch.email, NOT: { id } } })) throw new UserError(409, "EMAIL_TAKEN", "This email is already used by another account.", { field: "email" });
        data.email = patch.email;
        data.emailVerifiedAt = null; // the new address must be verified again
    }
    if (!Object.keys(data).length) return view(user);
    const updated = await prisma.user.update({ where: { id }, data, select: USER_SELECT });
    await audit(actor, "user.update", id, { changes: Object.fromEntries(Object.keys(data).filter((k) => k !== "emailVerifiedAt").map((k) => [k, { from: user[k], to: data[k] }])) });
    return view(updated);
}

async function setStatus(actor, id, status, reason) {
    assertNotSelf(actor, id, "You cannot change your own account status.");
    const user = await load(id);
    assertCanManage(actor, user);
    if (user.status === status) return { user: view(user), changed: false };
    if (status === "INACTIVE") await assertNotLastActiveAdmin(user, "deactivate");
    const updated = await prisma.user.update({ where: { id }, data: { status }, select: USER_SELECT });
    let sessionsEnded = 0;
    if (status === "INACTIVE") {
        // Deactivation blocks login: refresh tokens die, and every access token is refused from now on.
        const revoked = await prisma.authToken.updateMany({ where: { userId: id, type: "REFRESH", revokedAt: null, usedAt: null }, data: { revokedAt: new Date() } });
        sessionsEnded = revoked.count;
        revocation.setUserBlocked(id, true);
        await revocation.cutoffUserTokens(id);
    } else {
        revocation.setUserBlocked(id, false);
    }
    await audit(actor, "user.status", id, { from: user.status, to: status, reason: reason || null, sessionsEnded });
    return { user: view(updated), changed: true, sessionsEnded };
}

async function setRole(actor, id, role, reason) {
    assertNotSelf(actor, id, "You cannot change your own role.");
    const user = await load(id);
    assertCanManage(actor, user);
    if (user.role === role) return { user: view(user), changed: false };
    if (!isAdminRole(role)) await assertNotLastActiveAdmin(user, "remove the admin role from");
    const updated = await prisma.user.update({ where: { id }, data: { role }, select: USER_SELECT });
    // Tokens carry the old role; make the user sign in again so it can't be used.
    await authTokens.revokeAllForUser(id, authTokens.TYPES.REFRESH);
    await revocation.cutoffUserTokens(id);
    await audit(actor, "user.role", id, { from: user.role, to: role, reason: reason || null });
    legacyAudit.logRoleChange({ actorRole: actor?.role, targetUserId: id, targetUserName: user.name || user.email, oldRole: user.role, newRole: role });
    return { user: view(updated), changed: true };
}

/** Counts the records that would be lost or orphaned by deleting this user. */
async function historyCounts(user) {
    const byEmail = { studentEmail: { equals: user.email, mode: "insensitive" } };
    const safe = (p) => p.catch(() => 0);
    const [enrollments, payments, paymentOrders, forumPosts] = await Promise.all([
        safe(prisma.enrollment.count({ where: byEmail })),
        safe(prisma.payment.count({ where: { userId: user.id } })),
        safe(prisma.paymentOrder.count({ where: { userId: user.id } })),
        safe(prisma.forumDiscussion.count({ where: { authorId: String(user.id) } })),
    ]);
    return { enrollments, payments, paymentOrders, forumPosts };
}

async function remove(actor, id) {
    assertNotSelf(actor, id, "You cannot delete your own account.");
    const user = await load(id);
    assertCanManage(actor, user);
    await assertNotLastActiveAdmin(user, "delete");
    const history = await historyCounts(user);
    if (Object.values(history).some((n) => n > 0)) {
        throw new UserError(409, "USER_HAS_HISTORY", "This user has learning or payment history. Deactivate the account instead of deleting it.", { details: history });
    }
    try {
        await prisma.user.delete({ where: { id } });
    } catch (error) {
        if (error?.code === "P2003" || error?.code === "P2014") {
            throw new UserError(409, "USER_HAS_HISTORY", "This user has related records. Deactivate the account instead of deleting it.");
        }
        throw error;
    }
    revocation.setUserBlocked(id, true); // any token still out there is refused
    await audit(actor, "user.delete", id, { email: user.email, name: user.name, role: user.role });
    return { id, deleted: true };
}

// ---------------------------------------------------------------- CSV import

/** RFC 4180 CSV: quoted fields, "" escapes, commas and new lines inside quotes. */
function parseCsv(text) {
    const rows = [];
    let row = [];
    let field = "";
    let quoted = false;
    const src = String(text).replace(/^\uFEFF/, "");
    for (let i = 0; i < src.length; i++) {
        const ch = src[i];
        if (quoted) {
            if (ch === '"' && src[i + 1] === '"') { field += '"'; i++; }
            else if (ch === '"') quoted = false;
            else field += ch;
        } else if (ch === '"') quoted = true;
        else if (ch === ",") { row.push(field); field = ""; }
        else if (ch === "\n" || ch === "\r") {
            if (ch === "\r" && src[i + 1] === "\n") i++;
            row.push(field);
            rows.push(row);
            row = [];
            field = "";
        } else field += ch;
    }
    if (quoted) throw new UserError(400, "CSV_INVALID", "The CSV has an unclosed quote.");
    if (field !== "" || row.length) { row.push(field); rows.push(row); }
    return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function importCsv(actor, csv, { dryRun = false, sendInvites = true, defaultRole = "Learner" } = {}) {
    const rows = parseCsv(csv);
    if (rows.length < 2) throw new UserError(400, "CSV_EMPTY", "The CSV needs a header row and at least one user.");
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const col = (name) => header.indexOf(name);
    if (col("email") === -1) throw new UserError(400, "CSV_MISSING_COLUMN", "The CSV must have an 'email' column (optional: name, role).");
    if (rows.length - 1 > MAX_IMPORT_ROWS) throw new UserError(400, "CSV_TOO_LARGE", `Import at most ${MAX_IMPORT_ROWS} users at a time.`);

    const seen = new Set();
    const results = [];
    const candidates = [];
    rows.slice(1).forEach((cells, index) => {
        const line = index + 2; // header is line 1
        const email = String(cells[col("email")] ?? "").trim().toLowerCase();
        const name = col("name") === -1 ? "" : String(cells[col("name")] ?? "").trim();
        const rawRole = col("role") === -1 ? "" : String(cells[col("role")] ?? "").trim();
        const role = rawRole ? ROLES.find((r) => r.toLowerCase() === rawRole.toLowerCase()) : defaultRole;
        const fail = (reason) => results.push({ line, email, result: "failed", reason });
        if (!EMAIL_RE.test(email) || email.length > 254) return fail("Invalid email address.");
        if (name.length > 100) return fail("Name is longer than 100 characters.");
        if (!role) return fail(`Unknown role "${rawRole}". Use ${IMPORT_ROLES.join(", ")}.`);
        if (!IMPORT_ROLES.includes(role)) return fail("Admins cannot be created by import. Create them one by one.");
        if (seen.has(email)) return fail("This email appears more than once in the file.");
        seen.add(email);
        candidates.push({ line, email, name: name || email.split("@")[0], role });
    });

    const existing = new Set(
        (await prisma.user.findMany({ where: { email: { in: candidates.map((c) => c.email) } }, select: { email: true } })).map((u) => u.email.toLowerCase())
    );
    let created = 0;
    let invites = 0;
    for (const c of candidates) {
        if (existing.has(c.email)) {
            results.push({ line: c.line, email: c.email, result: "skipped", reason: "A user with this email already exists." });
            continue;
        }
        if (dryRun) {
            results.push({ line: c.line, email: c.email, result: "would-create", role: c.role, name: c.name });
            continue;
        }
        try {
            const user = await prisma.user.create({
                data: { email: c.email, name: c.name, role: c.role, password: await bcrypt.hash(crypto.randomBytes(32).toString("base64url"), BCRYPT_COST) },
                select: USER_SELECT,
            });
            created++;
            const inviteSent = sendInvites ? await sendInvite(user) : false;
            if (inviteSent) invites++;
            results.push({ line: c.line, email: c.email, result: "created", userId: user.id, role: c.role, inviteSent });
        } catch (error) {
            results.push({ line: c.line, email: c.email, result: error?.code === "P2002" ? "skipped" : "failed", reason: error?.code === "P2002" ? "A user with this email already exists." : "Could not create this user." });
        }
    }
    results.sort((a, b) => a.line - b.line);
    const count = (r) => results.filter((x) => x.result === r).length;
    const summary = { totalRows: rows.length - 1, created, wouldCreate: count("would-create"), skipped: count("skipped"), failed: count("failed"), invitesSent: invites, dryRun };
    if (!dryRun) await audit(actor, "user.import", null, { ...summary, createdUserIds: results.filter((r) => r.userId).map((r) => r.userId) });
    return { summary, rows: results };
}

// ---------------------------------------------------------------- activity

const ACTIVITY_TYPES = ["account", "login", "enrollment", "lesson", "assessment", "certificate", "payment", "forum", "admin"];

/**
 * One timeline from existing tables. A source that fails (for example a table
 * missing on an older database) is reported in `unavailable` instead of
 * failing the whole request.
 */
async function activity(id, { limit, types }) {
    const user = await load(id);
    const want = new Set(types?.length ? types : ACTIVITY_TYPES);
    const byEmail = { studentEmail: { equals: user.email, mode: "insensitive" } };
    const unavailable = [];
    const sources = {
        account: async () => [{ type: "account.created", at: user.createdAt, summary: "Account created" }],
        login: async () => {
            const rows = await prisma.authToken.findMany({ where: { userId: id, type: "REFRESH" }, select: { familyId: true, createdAt: true }, orderBy: { createdAt: "asc" }, take: 1000 });
            const firstPerSession = new Map();
            for (const r of rows) if (!firstPerSession.has(r.familyId || r.createdAt.toISOString())) firstPerSession.set(r.familyId || r.createdAt.toISOString(), r.createdAt);
            return [...firstPerSession.values()].map((at) => ({ type: "auth.login", at, summary: "Signed in" }));
        },
        enrollment: async () =>
            (await prisma.enrollment.findMany({ where: byEmail, select: { id: true, enrolledAt: true, enrollmentStatus: true, batch: { select: { name: true, course: { select: { id: true, title: true } } } } }, take: 200 })).map((e) => ({
                type: "enrollment.created",
                at: e.enrolledAt,
                summary: `Enrolled in ${e.batch?.course?.title || "a course"} (${e.batch?.name || "batch"})`,
                data: { enrollmentId: e.id, courseId: e.batch?.course?.id, status: e.enrollmentStatus },
            })),
        lesson: async () =>
            (await prisma.lessonProgress.findMany({ where: { completed: true, enrollment: byEmail }, select: { lessonId: true, completedAt: true, updatedAt: true, lesson: { select: { title: true } } }, take: 500 })).map((p) => ({
                type: "lesson.completed",
                at: p.completedAt || p.updatedAt,
                summary: `Completed lesson "${p.lesson?.title || p.lessonId}"`,
                data: { lessonId: p.lessonId },
            })),
        assessment: async () =>
            (await prisma.assessmentSubmission.findMany({ where: { enrollment: byEmail }, select: { id: true, assessmentId: true, submittedAt: true, status: true, percentage: true, assessment: { select: { title: true } } }, take: 500 })).map((s) => ({
                type: "assessment.submitted",
                at: s.submittedAt,
                summary: `Submitted "${s.assessment?.title || s.assessmentId}"${s.percentage != null ? ` - ${Math.round(s.percentage * 100) / 100}%` : ""}`,
                data: { submissionId: s.id, assessmentId: s.assessmentId, status: s.status, percentage: s.percentage },
            })),
        certificate: async () =>
            (await prisma.certificate.findMany({ where: { enrollment: byEmail }, select: { id: true, issuedAt: true, enrollmentId: true }, take: 100 })).map((c) => ({ type: "certificate.issued", at: c.issuedAt, summary: "Certificate issued", data: { certificateId: c.id, enrollmentId: c.enrollmentId } })),
        payment: async () =>
            (await prisma.payment.findMany({ where: { userId: id }, select: { id: true, amount: true, currency: true, status: true, courseTitle: true, createdAt: true }, take: 200 })).map((p) => ({
                type: "payment",
                at: p.createdAt,
                summary: `Paid ${p.currency} ${(p.amount / 100).toFixed(2)} for ${p.courseTitle || "a course"} (${p.status})`,
                data: { paymentId: p.id, status: p.status },
            })),
        forum: async () => {
            const [threads, replies] = await Promise.all([
                prisma.forumDiscussion.findMany({ where: { authorId: String(id) }, select: { id: true, title: true, createdAt: true }, take: 200 }),
                prisma.forumComment.findMany({ where: { authorId: String(id) }, select: { id: true, discussionId: true, createdAt: true }, take: 200 }),
            ]);
            return [
                ...threads.map((t) => ({ type: "forum.thread", at: t.createdAt, summary: `Started thread "${t.title}"`, data: { threadId: t.id } })),
                ...replies.map((r) => ({ type: "forum.reply", at: r.createdAt, summary: "Replied in the forum", data: { threadId: r.discussionId, replyId: r.id } })),
            ];
        },
        admin: async () =>
            (await prisma.adminAuditLog.findMany({ where: { targetUserId: id }, orderBy: { createdAt: "desc" }, take: 200 })).map((a) => ({
                type: `admin.${a.action.replace(/^user\./, "")}`,
                at: a.createdAt,
                summary: adminSummary(a),
                data: { actorId: a.actorId, ...(a.details && typeof a.details === "object" ? a.details : {}) },
            })),
    };
    const parts = await Promise.all(
        Object.entries(sources)
            .filter(([key]) => want.has(key))
            .map(async ([key, fn]) => {
                try {
                    return await fn();
                } catch (error) {
                    unavailable.push(key);
                    console.warn(`[users] activity source "${key}" failed: ${error.message}`);
                    return [];
                }
            })
    );
    const events = parts.flat().filter((e) => e.at).sort((a, b) => new Date(b.at) - new Date(a.at));
    const counts = events.reduce((acc, e) => ((acc[e.type] = (acc[e.type] || 0) + 1), acc), {});
    const lastLogin = events.find((e) => e.type === "auth.login")?.at ?? null;
    return { user: view(user), summary: { totalEvents: events.length, lastLogin, counts }, items: events.slice(0, limit), unavailable: unavailable.sort() };
}

function adminSummary(a) {
    const d = a.details && typeof a.details === "object" ? a.details : {};
    switch (a.action) {
        case "user.create": return `Account created by an admin as ${d.role || "user"}`;
        case "user.status": return `${d.to === "INACTIVE" ? "Deactivated" : "Reactivated"} by an admin${d.reason ? `: ${d.reason}` : ""}`;
        case "user.role": return `Role changed from ${d.from} to ${d.to}${d.reason ? `: ${d.reason}` : ""}`;
        case "user.update": return `Profile updated by an admin (${Object.keys(d.changes || {}).join(", ") || "details"})`;
        default: return a.action;
    }
}

module.exports = {
    ROLES,
    IMPORT_ROLES,
    ACTIVITY_TYPES,
    MAX_IMPORT_ROWS,
    UserError,
    parseCsv,
    list,
    search,
    get,
    create,
    update,
    setStatus,
    setRole,
    remove,
    importCsv,
    activity,
};
