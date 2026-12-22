// J17: request validation + responses for user management.
const { z } = require("zod");
const svc = require("../services/userManagementService");

const positiveId = z.coerce.number({ invalid_type_error: "id must be a number" }).int("id must be a whole number").positive("id must be a positive number");
const email = z.string({ required_error: "email is required" }).trim().toLowerCase().email("Please enter a valid email address.").max(254);
const name = z.string({ required_error: "name is required" }).trim().min(1, "name is required").max(100, "name must be 100 characters or fewer");
const role = z.string({ required_error: "role is required" }).trim().transform((r) => svc.ROLES.find((x) => x.toLowerCase() === r.toLowerCase()) || r).pipe(z.enum(svc.ROLES, { errorMap: () => ({ message: `role must be one of: ${svc.ROLES.join(", ")}` }) }));
const status = z.string({ required_error: "status is required" }).trim().transform((s) => s.toUpperCase()).pipe(z.enum(["ACTIVE", "INACTIVE"], { errorMap: () => ({ message: "status must be active or inactive" }) }));
const reason = z.string().trim().max(300, "reason must be 300 characters or fewer").optional();
const bool = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);

const listQuery = z.object({
    page: z.coerce.number().int().min(1, "page must be 1 or more").max(10000).optional().default(1),
    limit: z.coerce.number().int().min(1, "limit must be between 1 and 100").max(100, "limit must be between 1 and 100").optional().default(20),
    q: z.string().trim().max(100).optional(),
    role: role.optional(),
    status: status.optional(),
    sort: z.enum(["newest", "oldest", "name"]).optional(),
});
const searchQuery = z.object({
    q: z.string({ required_error: "q is required" }).trim().min(2, "Search needs at least 2 characters").max(100),
    limit: z.coerce.number().int().min(1).max(50, "limit must be 50 or less").optional().default(10),
    role: role.optional(),
    status: status.optional(),
});
const createBody = z
    .object({
        name,
        email,
        password: z.string().min(8, "Password must be at least 8 characters long.").max(200).optional(),
        role: role.optional().default("Learner"),
        sendInvite: z.boolean().optional().default(false),
    })
    .strict();
const updateBody = z
    .object({ name: name.optional(), email: email.optional() })
    .strict()
    .refine((v) => Object.keys(v).length > 0, { message: "Send name or email to change. Use /status and /role for those." });
const statusBody = z.object({ status, reason }).strict();
const roleBody = z.object({ role, reason }).strict();
const importOptions = z.object({
    dryRun: bool.optional().default(false),
    sendInvites: bool.optional().default(true),
    defaultRole: role.optional().default("Learner"),
});
const activityQuery = z.object({
    limit: z.coerce.number().int().min(1).max(500, "limit must be 500 or less").optional().default(50),
    types: z
        .string()
        .transform((s) => s.split(",").map((t) => t.trim()).filter(Boolean))
        .pipe(z.array(z.enum(svc.ACTIVITY_TYPES, { errorMap: () => ({ message: `types can be: ${svc.ACTIVITY_TYPES.join(", ")}` }) })))
        .optional(),
});

class ValidationFailure extends Error {
    constructor(error) {
        super("validation");
        this.zodError = error;
    }
}
function parse(schema, value) {
    const result = schema.safeParse(value);
    if (!result.success) throw new ValidationFailure(result.error);
    return result.data;
}

function handle(label, fn) {
    return async (req, res) => {
        try {
            await fn(req, res);
        } catch (error) {
            if (error instanceof ValidationFailure) {
                const issue = error.zodError.issues[0];
                const field = issue.path.join(".") || undefined;
                return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: issue.message, ...(field ? { field } : {}) });
            }
            if (error instanceof svc.UserError) {
                return res.status(error.status).json({ success: false, code: error.code, message: error.message, ...(error.field ? { field: error.field } : {}), ...(error.details ? { details: error.details } : {}) });
            }
            console.error(`[users] ${label} failed:`, error);
            return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." });
        }
    };
}

const actor = (req) => req.lmsUser || req.user;
const ok = (res, data, status = 200, extra = {}) => res.status(status).json({ success: true, data, ...extra });
const idParam = (req) => parse(positiveId, req.params.id);

module.exports = {
    list: handle("list", async (req, res) => {
        const { items, meta } = await svc.list(parse(listQuery, req.query || {}));
        return ok(res, items, 200, { meta });
    }),
    search: handle("search", async (req, res) => ok(res, await svc.search(parse(searchQuery, req.query || {})))),
    get: handle("get", async (req, res) => ok(res, await svc.get(idParam(req)))),
    create: handle("create", async (req, res) => {
        const { user, inviteSent } = await svc.create(actor(req), parse(createBody, req.body || {}));
        return ok(res, user, 201, { inviteSent });
    }),
    update: handle("update", async (req, res) => ok(res, await svc.update(actor(req), idParam(req), parse(updateBody, req.body || {})))),
    setStatus: handle("status", async (req, res) => {
        const id = idParam(req);
        const body = parse(statusBody, req.body || {});
        const { user, changed, sessionsEnded } = await svc.setStatus(actor(req), id, body.status, body.reason);
        return ok(res, user, 200, { changed, ...(sessionsEnded !== undefined ? { sessionsEnded } : {}), message: !changed ? "No change." : body.status === "INACTIVE" ? "User deactivated and signed out everywhere." : "User reactivated." });
    }),
    setRole: handle("role", async (req, res) => {
        const id = idParam(req);
        const body = parse(roleBody, req.body || {});
        const { user, changed } = await svc.setRole(actor(req), id, body.role, body.reason);
        return ok(res, user, 200, { changed, message: changed ? "Role changed. The user must sign in again." : "No change." });
    }),
    remove: handle("delete", async (req, res) => ok(res, await svc.remove(actor(req), idParam(req)))),
    importCsv: handle("import", async (req, res) => {
        // Either raw text/csv (options in the query string) or JSON { csv, dryRun, sendInvites, defaultRole }.
        const isJson = req.is("application/json");
        const csv = isJson ? req.body?.csv : req.body;
        if (typeof csv !== "string" || !csv.trim()) {
            return res.status(400).json({ success: false, code: "CSV_EMPTY", message: "Send the CSV as text/csv, or as JSON { \"csv\": \"...\" }.", field: "csv" });
        }
        const options = parse(importOptions, isJson ? { dryRun: req.body.dryRun, sendInvites: req.body.sendInvites, defaultRole: req.body.defaultRole } : req.query || {});
        const result = await svc.importCsv(actor(req), csv, options);
        return ok(res, result, options.dryRun ? 200 : result.summary.created > 0 ? 201 : 200);
    }),
    activity: handle("activity", async (req, res) => ok(res, await svc.activity(idParam(req), parse(activityQuery, req.query || {})))),
};
