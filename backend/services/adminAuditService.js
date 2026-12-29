// J16: the admin audit log, stored in the AdminAuditLog table.
//
// Two kinds of rows live in the table:
// - Event rows written by features themselves (user.status, rbac.grant,
//   attendance.correct, mfa.*): they say exactly what changed.
// - Request rows captured by middleware/adminAuditCapture.js for every change
//   an Admin makes anywhere in the API (method, path, status, IP).
// This service records request rows and lists, searches and exports both.
const prisma = require("../config/database");

const ADMIN_ROLES = new Set(["admin", "superadmin"]);
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const MAX_PAGE_SIZE = 100;
const MAX_EXPORT_ROWS = 10000;
const SECRET_KEY = /pass|token|secret|key|otp|code|cvv|card|authorization|cookie|signature/i;

// Routes that already write their own, more detailed audit rows.
const OWN_AUDIT_PREFIXES = [
    "/api/admin/users",
    "/api/admin/rbac",
    "/api/attendance/mark",
    "/api/auth",
    "/api/admin/audit-logs",
];

class AuditError extends Error {
    constructor(status, code, message, field) {
        super(message);
        this.status = status;
        this.code = code;
        if (field) this.field = field;
    }
}

const roleOf = (user) => String(user?.role || "").toLowerCase();

/** Removes secrets and keeps request bodies small (depth 3, short strings, max 4 KB). */
function redact(value, depth = 0) {
    if (value === null || value === undefined) return value;
    if (typeof value === "string") return value.length > 200 ? `${value.slice(0, 200)}…` : value;
    if (typeof value !== "object") return value;
    if (depth >= 3) return "[…]";
    if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
    const out = {};
    for (const [key, v] of Object.entries(value).slice(0, 40)) {
        out[key] = SECRET_KEY.test(key) ? "[redacted]" : redact(v, depth + 1);
    }
    return out;
}

function capped(details) {
    const text = JSON.stringify(details);
    if (!text || text.length <= 4096) return details;
    return { note: "Request body too large to store; keys only.", keys: Object.keys(details.body || {}) };
}

const isId = (segment) => /^\d+$/.test(segment) || /^[0-9a-f-]{20,}$/i.test(segment) || /^[A-Z]+-\d{4}-/.test(segment);

/** "PATCH /api/v1/courses/12/publish" -> { action: "courses.publish", target: "courses/12" }. */
function describe(method, path) {
    const parts = String(path || "").split("?")[0].split("/").filter(Boolean);
    const rest = parts.filter((p, i) => !(i === 0 && p === "api") && !/^v\d+$/.test(p) && p !== "admin");
    const resource = rest.find((p) => !isId(p)) || "api";
    const idIndex = rest.findIndex(isId);
    const target = idIndex > 0 ? `${rest[idIndex - 1]}/${rest[idIndex]}` : null;
    const last = rest[rest.length - 1];
    const verbs = { POST: "create", PUT: "update", PATCH: "update", DELETE: "delete" };
    const verb = last && !isId(last) && last !== resource ? last : verbs[method] || method.toLowerCase();
    return { action: `${resource}.${verb}`.toLowerCase(), target };
}

function shouldCapture(req, user) {
    if (!user || !ADMIN_ROLES.has(roleOf(user))) return false;
    if (!WRITE_METHODS.has(req.method)) return false;
    const path = (req.originalUrl || req.url || "").split("?")[0];
    return !OWN_AUDIT_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/** Saves one captured request. Never throws: auditing must not break the request. */
async function recordRequest({ user, method, url, statusCode, ip, body, params }) {
    try {
        const path = String(url || "").split("?")[0].slice(0, 300);
        const { action, target } = describe(method, path);
        const targetUserId = /^users\/\d+$/.test(target || "") ? Number(target.split("/")[1]) : null;
        await prisma.adminAuditLog.create({
            data: {
                actorId: Number.isInteger(Number(user.id)) ? Number(user.id) : null,
                actorEmail: user.email ? String(user.email).slice(0, 200) : null,
                actorRole: user.role ? String(user.role).slice(0, 40) : null,
                action,
                method,
                path,
                target,
                targetUserId,
                statusCode,
                ip: ip ? String(ip).slice(0, 64) : null,
                details: capped({ body: redact(body || {}), ...(params && Object.keys(params).length ? { params } : {}) }),
            },
        });
    } catch (error) {
        console.error("[audit] could not record admin action:", error.message);
    }
}

/** Writes a feature event row (used for audit.export). */
async function recordEvent(user, action, details) {
    try {
        await prisma.adminAuditLog.create({
            data: {
                actorId: Number.isInteger(Number(user?.id)) ? Number(user.id) : null,
                actorEmail: user?.email || null,
                actorRole: user?.role || null,
                action,
                details: details ?? undefined,
            },
        });
    } catch (error) {
        console.error("[audit] could not record event:", error.message);
    }
}

function parseDate(value, field, endOfDay) {
    if (value === undefined || value === "") return undefined;
    const text = String(value);
    const date = new Date(text);
    if (!/^\d{4}-\d{2}-\d{2}/.test(text) || Number.isNaN(date.getTime())) {
        throw new AuditError(400, "VALIDATION_ERROR", `${field} must be a date like 2026-12-29.`, field);
    }
    return endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(text) ? new Date(date.getTime() + 86399999) : date;
}

function positiveInt(value, field, { max } = {}) {
    if (value === undefined || value === "") return undefined;
    const n = Number(value);
    if (!Number.isInteger(n) || n <= 0) throw new AuditError(400, "VALIDATION_ERROR", `${field} must be a positive whole number.`, field);
    return max ? Math.min(n, max) : n;
}

/** Builds the Prisma filter from query parameters (shared by list, search and export). */
async function buildWhere(query = {}) {
    const and = [];
    const from = parseDate(query.from, "from");
    const to = parseDate(query.to, "to", true);
    if (from && to && from > to) throw new AuditError(400, "VALIDATION_ERROR", "from must be before to.", "from");
    if (from || to) and.push({ createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } });

    const actorId = positiveInt(query.actorId, "actorId");
    if (actorId) and.push({ actorId });
    if (query.actor) {
        const text = String(query.actor).trim().slice(0, 100);
        const users = await prisma.user.findMany({
            where: { OR: [{ email: { contains: text, mode: "insensitive" } }, { name: { contains: text, mode: "insensitive" } }] },
            select: { id: true },
            take: 200,
        });
        and.push({ OR: [{ actorEmail: { contains: text, mode: "insensitive" } }, ...(users.length ? [{ actorId: { in: users.map((u) => u.id) } }] : [])] });
    }
    if (query.action) {
        const actions = String(query.action).split(",").map((a) => a.trim()).filter(Boolean).slice(0, 20);
        and.push({ OR: actions.map((a) => (a.endsWith(".*") ? { action: { startsWith: a.slice(0, -1) } } : { action: a })) });
    }
    if (query.actorRole) and.push({ actorRole: { equals: String(query.actorRole), mode: "insensitive" } });
    const targetUserId = positiveInt(query.targetUserId, "targetUserId");
    if (targetUserId) and.push({ targetUserId });
    if (query.method) and.push({ method: String(query.method).toUpperCase() });
    if (query.outcome === "success") and.push({ statusCode: { lt: 400 } });
    else if (query.outcome === "failed") and.push({ statusCode: { gte: 400 } });
    else if (query.outcome) throw new AuditError(400, "VALIDATION_ERROR", "outcome must be success or failed.", "outcome");

    if (query.q !== undefined) {
        const q = String(query.q).trim();
        if (q.length < 2 || q.length > 100) throw new AuditError(400, "VALIDATION_ERROR", "Search text must be 2 to 100 characters.", "q");
        const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        const [detailHits, users] = await Promise.all([
            prisma.$queryRaw`SELECT "id" FROM "AdminAuditLog" WHERE "details"::text ILIKE ${like} ORDER BY "id" DESC LIMIT 5000`,
            prisma.user.findMany({
                where: { OR: [{ email: { contains: q, mode: "insensitive" } }, { name: { contains: q, mode: "insensitive" } }] },
                select: { id: true },
                take: 200,
            }),
        ]);
        const contains = { contains: q, mode: "insensitive" };
        and.push({
            OR: [
                { action: contains }, { actorEmail: contains }, { path: contains }, { target: contains },
                ...(detailHits.length ? [{ id: { in: detailHits.map((r) => Number(r.id)) } }] : []),
                ...(users.length ? [{ actorId: { in: users.map((u) => u.id) } }, { targetUserId: { in: users.map((u) => u.id) } }] : []),
            ],
        });
    }
    return and.length ? { AND: and } : {};
}

/** Adds actor and target names (current values from the user table). */
async function withPeople(rows) {
    const ids = [...new Set(rows.flatMap((r) => [r.actorId, r.targetUserId]).filter(Boolean))];
    const users = ids.length
        ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true, role: true } })
        : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    return rows.map((r) => {
        const actor = byId.get(r.actorId);
        const target = byId.get(r.targetUserId);
        return {
            id: r.id,
            createdAt: r.createdAt,
            action: r.action,
            kind: r.method ? "request" : "event",
            actor: r.actorId || r.actorEmail
                ? { id: r.actorId, name: actor?.name ?? null, email: actor?.email ?? r.actorEmail, role: r.actorRole ?? actor?.role ?? null }
                : null,
            targetUser: r.targetUserId ? { id: r.targetUserId, name: target?.name ?? null, email: target?.email ?? null } : null,
            target: r.target,
            method: r.method,
            path: r.path,
            statusCode: r.statusCode,
            outcome: r.statusCode == null ? null : r.statusCode < 400 ? "success" : "failed",
            ip: r.ip,
            details: r.details ?? null,
        };
    });
}

/** GET /api/admin/audit-logs and /search: one page, newest first. */
async function list(query = {}) {
    const page = positiveInt(query.page, "page") || 1;
    const limit = positiveInt(query.limit, "limit", { max: MAX_PAGE_SIZE }) || 25;
    const where = await buildWhere(query);
    const [rows, total] = await Promise.all([
        prisma.adminAuditLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * limit, take: limit }),
        prisma.adminAuditLog.count({ where }),
    ]);
    return { items: await withPeople(rows), pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}

/** The distinct actions, for the filter dropdown. */
async function actions() {
    const groups = await prisma.adminAuditLog.groupBy({ by: ["action"], _count: { _all: true }, orderBy: { action: "asc" } });
    return groups.map((g) => ({ action: g.action, count: g._count._all }));
}

function csvCell(value) {
    let text = value === null || value === undefined ? "" : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`; // no spreadsheet formulas
    return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** GET /api/admin/audit-logs/export?format=csv|json - every matching row, up to 10,000. */
async function exportLogs(user, query = {}) {
    const format = String(query.format || "csv").toLowerCase();
    if (!["csv", "json"].includes(format)) throw new AuditError(400, "VALIDATION_ERROR", "format must be csv or json.", "format");
    const where = await buildWhere(query);
    const total = await prisma.adminAuditLog.count({ where });
    const rows = await prisma.adminAuditLog.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: MAX_EXPORT_ROWS });
    const items = await withPeople(rows);
    const stamp = new Date().toISOString().slice(0, 10);
    const filters = Object.fromEntries(Object.entries(query).filter(([k]) => k !== "format"));
    await recordEvent(user, "audit.export", { format, rows: items.length, total, filters });

    if (format === "json") {
        return {
            filename: `audit-log-${stamp}.json`,
            contentType: "application/json; charset=utf-8",
            body: JSON.stringify({ exportedAt: new Date().toISOString(), total, returned: items.length, truncated: total > items.length, filters, items }, null, 2),
            truncated: total > items.length,
        };
    }
    const header = ["ID", "Time (UTC)", "Actor", "Actor email", "Actor role", "Action", "Method", "Path", "Target", "Target user", "Result", "Status code", "IP", "Details"];
    const lines = [header.map(csvCell).join(",")];
    for (const i of items) {
        lines.push([
            i.id, new Date(i.createdAt).toISOString(), i.actor?.name, i.actor?.email, i.actor?.role, i.action, i.method, i.path, i.target,
            i.targetUser ? i.targetUser.email || i.targetUser.id : "", i.outcome, i.statusCode, i.ip, i.details ? JSON.stringify(i.details) : "",
        ].map(csvCell).join(","));
    }
    return {
        filename: `audit-log-${stamp}.csv`,
        contentType: "text/csv; charset=utf-8",
        body: `\uFEFF${lines.join("\r\n")}\r\n`,
        truncated: total > items.length,
    };
}

module.exports = {
    AuditError,
    OWN_AUDIT_PREFIXES,
    MAX_EXPORT_ROWS,
    redact,
    describe,
    shouldCapture,
    recordRequest,
    recordEvent,
    buildWhere,
    list,
    actions,
    exportLogs,
};
