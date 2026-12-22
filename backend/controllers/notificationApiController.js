// J13: request validation + responses for the notification APIs.
const { z } = require("zod");
const svc = require("../services/notificationApiService");

const category = z.enum(svc.CATEGORIES, { errorMap: () => ({ message: `category must be one of: ${svc.CATEGORIES.join(", ")}` }) });
const bool = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);
const positiveId = (name) =>
    z.coerce.number({ invalid_type_error: `${name} must be a number` }).int(`${name} must be a whole number`).positive(`${name} must be a positive number`);

// Unknown query keys (for example the forum client's ?userId=) are ignored, never trusted.
const listQuery = z.object({
    page: z.coerce.number().int().min(1, "page must be 1 or more").max(10000).optional().default(1),
    limit: z.coerce.number().int().min(1, "limit must be between 1 and 100").max(100, "limit must be between 1 and 100").optional().default(20),
    unreadOnly: bool.optional().default(false),
    category: category.optional(),
});

const readAllBody = z.object({ category: category.optional() }).passthrough();

const prefsPatch = z
    .object({
        inAppEnabled: z.boolean({ invalid_type_error: "inAppEnabled must be true or false" }).optional(),
        emailEnabled: z.boolean({ invalid_type_error: "emailEnabled must be true or false" }).optional(),
        pushEnabled: z.boolean({ invalid_type_error: "pushEnabled must be true or false" }).optional(),
        smsEnabled: z.boolean({ invalid_type_error: "smsEnabled must be true or false" }).optional(),
        categories: z
            .object(Object.fromEntries(svc.CATEGORIES.map((c) => [c, z.boolean({ invalid_type_error: `categories.${c} must be true or false` }).optional()])))
            .strict()
            .optional(),
    })
    .strict()
    .refine((v) => Object.keys(v).length > 0 && (v.categories === undefined || Object.keys(v.categories).length > 0), {
        message: "Send at least one preference to change.",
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
            if (error instanceof svc.NotificationError) {
                return res.status(error.status).json({ success: false, code: error.code, message: error.message });
            }
            console.error(`[notifications] ${label} failed:`, error);
            return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." });
        }
    };
}

const me = (req) => Number((req.lmsUser || req.user).id);

const list = handle("list", async (req, res) => {
    const query = parse(listQuery, req.query || {});
    const { items, meta } = await svc.list(me(req), query);
    // `data` stays a plain array so existing dropdown code keeps working.
    return res.status(200).json({ success: true, data: items, meta });
});

const unreadCount = handle("unread count", async (req, res) => {
    return res.status(200).json({ success: true, data: { unreadCount: await svc.unreadCount(me(req)) } });
});

const markRead = handle("mark read", async (req, res) => {
    const id = parse(positiveId("id"), req.params.id);
    const { notification, unreadCount: count } = await svc.markRead(me(req), id);
    return res.status(200).json({ success: true, data: notification, meta: { unreadCount: count } });
});

const markAllRead = handle("mark all read", async (req, res) => {
    const { category: only } = parse(readAllBody, req.body || {});
    return res.status(200).json({ success: true, data: await svc.markAllRead(me(req), { category: only }) });
});

const getPreferences = handle("get preferences", async (req, res) => {
    const userId = parse(positiveId("id"), req.params.id);
    return res.status(200).json({ success: true, data: await svc.getPreferences(req.lmsUser || req.user, userId) });
});

const updatePreferences = handle("update preferences", async (req, res) => {
    const userId = parse(positiveId("id"), req.params.id);
    const patch = parse(prefsPatch, req.body || {});
    return res.status(200).json({ success: true, message: "Preferences updated", data: await svc.updatePreferences(req.lmsUser || req.user, userId, patch) });
});

module.exports = { list, unreadCount, markRead, markAllRead, getPreferences, updatePreferences };
