// J14: request validation + responses for the forum APIs.
const { z } = require("zod");
const svc = require("../services/forumApiService");

const id = (name) => z.string({ required_error: `${name} is required` }).trim().min(1, `${name} is required`).max(64, `${name} is too long`).regex(/^[A-Za-z0-9_-]+$/, `${name} is not valid`);
const bool = z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]);
const tagsField = z
    .union([z.array(z.string()), z.string().transform((s) => s.split(","))])
    .transform((list) => list.map((t) => t.trim()).filter(Boolean))
    .pipe(z.array(z.string().max(40, "Each tag must be 40 characters or fewer").regex(/^#?[A-Za-z0-9][A-Za-z0-9 ._+#-]*$/, "Tags may use letters, numbers, spaces and . _ + # -")).max(6, "Use at most 6 tags"));
const title = z.string({ required_error: "title is required" }).trim().min(5, "Title must be between 5 and 150 characters").max(150, "Title must be between 5 and 150 characters");
const body = z.string({ required_error: "body is required" }).trim().min(10, "Body must be between 10 and 5000 characters").max(5000, "Body must be between 10 and 5000 characters");
const paging = {
    page: z.coerce.number().int().min(1, "page must be 1 or more").max(10000).optional().default(1),
    limit: z.coerce.number().int().min(1, "limit must be between 1 and 100").max(100, "limit must be between 1 and 100").optional().default(20),
};

const listQuery = z.object({
    ...paging,
    categoryId: id("categoryId").optional(),
    tags: tagsField.optional(),
    tag: tagsField.optional(),
    solved: bool.optional(),
    author: z.string().trim().max(60).optional(),
    sort: z.enum(["newest", "recent", "recently-active", "votes", "most-voted"]).optional(),
});
const createBody = z.object({ title, body, tags: tagsField.optional(), categoryId: id("categoryId").optional() }).strict();
const updateBody = z
    .object({ title: title.optional(), body: body.optional(), tags: tagsField.optional(), categoryId: id("categoryId").nullable().optional() })
    .strict()
    .refine((v) => Object.keys(v).length > 0, { message: "Send at least one field to change." });
const solvedBody = z.object({ solved: z.boolean({ required_error: "solved is required", invalid_type_error: "solved must be true or false" }) }).strict();
const replyBody = z
    .object({ body: z.string({ required_error: "body is required" }).trim().min(2, "Reply must be between 2 and 5000 characters").max(5000, "Reply must be between 2 and 5000 characters"), parentId: id("parentId").optional() })
    .strict();
const tagQuery = z.object({ q: z.string().trim().max(40).optional() });
const searchQuery = z.object({
    ...paging,
    q: z.string({ required_error: "q is required" }).trim().min(2, "Search needs at least 2 characters").max(100, "Search is too long"),
    tags: tagsField.optional(),
    categoryId: id("categoryId").optional(),
    solved: bool.optional(),
});
const postType = z.enum(["thread", "reply", "discussion", "comment"], { errorMap: () => ({ message: "type must be 'thread' or 'reply'" }) });
const flagBody = z
    .object({ type: postType, id: id("id"), reason: z.string({ required_error: "reason is required" }).trim().min(3, "Please give a reason (3-300 characters)").max(300, "Please give a reason (3-300 characters)") })
    .strict();
const actionBody = z
    .object({
        type: postType,
        action: z.enum(["hide", "show", "delete", "resolve", "pin", "unpin"], { errorMap: () => ({ message: "action must be one of: hide, show, delete, resolve, pin, unpin" }) }),
        reason: z.string().trim().max(300).optional(),
    })
    .strict();
const bookmarkBody = z.object({ threadId: id("threadId") }).strict();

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
            if (error instanceof svc.ForumError) {
                return res.status(error.status).json({ success: false, code: error.code, message: error.message, ...(error.field ? { field: error.field } : {}) });
            }
            console.error(`[forum] ${label} failed:`, error);
            return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." });
        }
    };
}

const me = (req) => req.lmsUser || req.user;
const ok = (res, data, status = 200, extra = {}) => res.status(status).json({ success: true, data, ...extra });

module.exports = {
    listThreads: handle("list threads", async (req, res) => {
        const q = parse(listQuery, req.query || {});
        const { items, meta } = await svc.listThreads(me(req), { ...q, tags: q.tags || q.tag });
        return ok(res, items, 200, { meta });
    }),
    getThread: handle("get thread", async (req, res) => ok(res, await svc.getThread(me(req), parse(id("id"), req.params.id)))),
    createThread: handle("create thread", async (req, res) => ok(res, await svc.createThread(me(req), parse(createBody, req.body || {})), 201)),
    updateThread: handle("update thread", async (req, res) => ok(res, await svc.updateThread(me(req), parse(id("id"), req.params.id), parse(updateBody, req.body || {})))),
    deleteThread: handle("delete thread", async (req, res) => ok(res, await svc.deleteThread(me(req), parse(id("id"), req.params.id)))),
    setSolved: handle("solved", async (req, res) => ok(res, await svc.setSolved(me(req), parse(id("id"), req.params.id), parse(solvedBody, req.body || {}).solved))),
    listReplies: handle("list replies", async (req, res) => ok(res, await svc.listReplies(me(req), parse(id("id"), req.params.id)))),
    createReply: handle("create reply", async (req, res) => ok(res, await svc.createReply(me(req), parse(id("id"), req.params.id), parse(replyBody, req.body || {})), 201)),
    listTags: handle("tags", async (req, res) => ok(res, await svc.listTags(parse(tagQuery, req.query || {})))),
    search: handle("search", async (req, res) => {
        const { items, meta } = await svc.search(me(req), parse(searchQuery, req.query || {}));
        return ok(res, items, 200, { meta });
    }),
    flag: handle("flag", async (req, res) => {
        const result = await svc.flag(me(req), parse(flagBody, req.body || {}));
        return ok(res, result, result.alreadyReported ? 200 : 201);
    }),
    flagQueue: handle("flag queue", async (req, res) => ok(res, await svc.flagQueue(me(req)))),
    postAction: handle("post action", async (req, res) => ok(res, await svc.postAction(me(req), parse(id("id"), req.params.id), parse(actionBody, req.body || {})))),
    addBookmark: handle("add bookmark", async (req, res) => {
        const { bookmark, created } = await svc.addBookmark(me(req), parse(bookmarkBody, req.body || {}).threadId);
        return ok(res, bookmark, created ? 201 : 200, { created });
    }),
    listBookmarks: handle("list bookmarks", async (req, res) => ok(res, await svc.listBookmarks(me(req)))),
    removeBookmark: handle("remove bookmark", async (req, res) => ok(res, await svc.removeBookmark(me(req), parse(id("threadId"), req.params.threadId)))),
};
