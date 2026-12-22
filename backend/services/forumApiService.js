// J14: forum APIs on the Postgres community tables, for signed-in LMS accounts.
// Reuses src/services/postgresCommunityService for the parts that already work
// (thread/reply creation, report thresholds, moderation + audit log) and adds
// edit/delete, search, tag counts and proper error codes.
const prisma = require("../config/database");
const community = require("../src/services/postgresCommunityService");
const notifications = require("./notificationApiService");

const MODERATOR_ROLES = ["ADMIN", "ADMINISTRATOR", "SUPERADMIN", "MODERATOR"];

const THREAD_INCLUDE = {
    author: true,
    category: true,
    tags: { include: { tag: true } },
    votes: { select: { userId: true, direction: true } },
    _count: { select: { comments: { where: { hidden: false } } } },
};

class ForumError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message);
        this.status = status;
        this.code = code;
        Object.assign(this, extra);
    }
}

const isModerator = (member) => MODERATOR_ROLES.includes(String(member?.role || "").toUpperCase());

/** The caller's community profile, created on first use. Banned members are refused. */
async function memberFor(lmsUser) {
    let member;
    try {
        member = await community.ensureCommunityUser({ id: lmsUser.id, email: lmsUser.email });
    } catch (error) {
        throw new ForumError(403, "COMMUNITY_ACCOUNT_UNAVAILABLE", error.message || "Community account unavailable.");
    }
    if (member.banned) throw new ForumError(403, "COMMUNITY_BANNED", "This account cannot use the forum.");
    return member;
}

async function findThread(id, member, { allowHidden = false } = {}) {
    const row = await prisma.forumDiscussion.findUnique({ where: { id }, include: THREAD_INCLUDE });
    if (!row || (row.hidden && !(allowHidden && isModerator(member)))) throw new ForumError(404, "THREAD_NOT_FOUND", "Thread not found.");
    return row;
}

function assertAuthorOrModerator(row, member, what) {
    if (row.authorId !== member.id && !isModerator(member)) {
        throw new ForumError(403, "FORBIDDEN", `Only the author or a moderator can ${what}.`);
    }
}

async function assertCategory(categoryId) {
    if (categoryId && !(await prisma.forumCategory.findUnique({ where: { id: categoryId } }))) {
        throw new ForumError(400, "CATEGORY_NOT_FOUND", "Category not found.", { field: "categoryId" });
    }
}

function tagNames(tags) {
    return [...new Set((tags || []).map((t) => String(t).trim().toLowerCase().replace(/^#/, "")).filter(Boolean))].slice(0, 6);
}

const audit = (actorId, action, threadOrReplyId, contentType, detail) =>
    prisma.forumAuditLog.create({ data: { actorId, action, targetContentId: threadOrReplyId, contentType, detail: detail ? String(detail).slice(0, 500) : null } });

// ---------------------------------------------------------------- threads

async function listThreads(lmsUser, query) {
    const member = await memberFor(lmsUser);
    const result = await community.listDiscussions({ ...query, tags: query.tags }, member.id);
    return { items: result.items, meta: { page: result.page, limit: result.limit, total: result.total, totalPages: result.totalPages } };
}

async function getThread(lmsUser, id) {
    const member = await memberFor(lmsUser);
    await findThread(id, member, { allowHidden: true });
    await prisma.forumDiscussion.updateMany({ where: { id, hidden: false }, data: { views: { increment: 1 } } });
    const row = await prisma.forumDiscussion.findUnique({ where: { id }, include: THREAD_INCLUDE });
    const thread = community.serializeDiscussion(row, member.id);
    const bookmarked = Boolean(await prisma.forumBookmark.findUnique({ where: { userId_discussionId: { userId: member.id, discussionId: id } } }));
    return { ...thread, bookmarked, canEdit: row.authorId === member.id || isModerator(member) };
}

async function createThread(lmsUser, { title, body, tags, categoryId }) {
    const member = await memberFor(lmsUser);
    if (member.muted) throw new ForumError(403, "COMMUNITY_MUTED", "Your account is muted and cannot post right now.");
    await assertCategory(categoryId);
    return community.createDiscussion({ title, body, tags: tagNames(tags), categoryId, authorId: member.id });
}

async function updateThread(lmsUser, id, patch) {
    const member = await memberFor(lmsUser);
    const row = await findThread(id, member);
    assertAuthorOrModerator(row, member, "edit this thread");
    await assertCategory(patch.categoryId);
    const data = {};
    if (patch.title !== undefined) data.title = patch.title;
    if (patch.body !== undefined) data.body = patch.body;
    if (patch.categoryId !== undefined) data.categoryId = patch.categoryId;
    if (patch.tags !== undefined) {
        const tagRows = (await Promise.all(tagNames(patch.tags).map(community.ensureTag))).filter(Boolean);
        data.tags = { deleteMany: {}, create: tagRows.map((tag) => ({ tag: { connect: { id: tag.id } } })) };
    }
    const updated = await prisma.forumDiscussion.update({ where: { id }, data, include: THREAD_INCLUDE });
    if (row.authorId !== member.id) await audit(member.id, "edit_thread", id, "discussion", `fields: ${Object.keys(data).join(", ")}`);
    return community.serializeDiscussion(updated, member.id);
}

/** Soft delete: the thread is hidden (replies, reports and history stay for audit). */
async function deleteThread(lmsUser, id) {
    const member = await memberFor(lmsUser);
    const row = await findThread(id, member);
    assertAuthorOrModerator(row, member, "delete this thread");
    await prisma.forumDiscussion.update({ where: { id }, data: { hidden: true, flagged: false } });
    await prisma.forumBookmark.deleteMany({ where: { discussionId: id } });
    await audit(member.id, row.authorId === member.id ? "delete_own_thread" : "delete_thread", id, "discussion");
    return { id, deleted: true };
}

async function setSolved(lmsUser, id, solved) {
    const member = await memberFor(lmsUser);
    const row = await findThread(id, member);
    assertAuthorOrModerator(row, member, "change the solved state");
    const updated = await prisma.forumDiscussion.update({ where: { id }, data: { solved }, include: THREAD_INCLUDE });
    return community.serializeDiscussion(updated, member.id);
}

// ---------------------------------------------------------------- replies

async function listReplies(lmsUser, threadId) {
    const member = await memberFor(lmsUser);
    await findThread(threadId, member, { allowHidden: true });
    return community.listReplies(threadId, isModerator(member));
}

async function createReply(lmsUser, threadId, { body, parentId }) {
    const member = await memberFor(lmsUser);
    if (member.muted) throw new ForumError(403, "COMMUNITY_MUTED", "Your account is muted and cannot post right now.");
    const thread = await findThread(threadId, member);
    if (parentId && !(await prisma.forumComment.findFirst({ where: { id: parentId, discussionId: threadId, hidden: false } }))) {
        throw new ForumError(400, "PARENT_REPLY_NOT_FOUND", "The reply you are answering was not found in this thread.", { field: "parentId" });
    }
    const reply = await community.createReply({ discussionId: threadId, parentId, body, authorId: member.id });
    // J13: the thread author also gets a notification in the main bell (if they allow forum replies).
    if (thread.authorId !== member.id && thread.author?.lmsUserId) {
        await notifications.notify(thread.author.lmsUserId, {
            category: "forumReplies",
            type: "forum.reply",
            title: "New reply to your thread",
            message: `${member.name} replied to "${thread.title}".`,
            link: `/forum/${threadId}`,
            data: { threadId, replyId: reply.id },
        });
    }
    return reply;
}

// ---------------------------------------------------------------- tags + search

async function listTags({ q } = {}) {
    const rows = await prisma.forumTag.findMany({
        where: q ? { name: { contains: q.toLowerCase(), mode: "insensitive" } } : {},
        include: { _count: { select: { discussions: { where: { discussion: { hidden: false } } } } } },
    });
    return rows
        .map((t) => ({ name: t.name, slug: t.slug, threadCount: t._count.discussions }))
        .sort((a, b) => b.threadCount - a.threadCount || a.name.localeCompare(b.name));
}

/** Matches the title, body, a tag, or a visible reply. Newest first. */
async function search(lmsUser, { q, tags, categoryId, solved, page, limit }) {
    const member = await memberFor(lmsUser);
    const term = q.trim();
    const where = {
        hidden: false,
        OR: [
            { title: { contains: term, mode: "insensitive" } },
            { body: { contains: term, mode: "insensitive" } },
            { tags: { some: { tag: { name: { equals: term.replace(/^#/, "").toLowerCase() } } } } },
            { comments: { some: { hidden: false, body: { contains: term, mode: "insensitive" } } } },
        ],
        ...(categoryId ? { categoryId } : {}),
        ...(solved !== undefined ? { solved } : {}),
        ...(tags?.length ? { AND: tagNames(tags).map((name) => ({ tags: { some: { tag: { name } } } })) } : {}),
    };
    const [total, rows] = await Promise.all([
        prisma.forumDiscussion.count({ where }),
        prisma.forumDiscussion.findMany({ where, include: THREAD_INCLUDE, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * limit, take: limit }),
    ]);
    const lower = term.toLowerCase();
    const items = rows.map((row) => {
        const t = community.serializeDiscussion(row, member.id);
        const matchedIn = row.title.toLowerCase().includes(lower) ? "title" : row.body.toLowerCase().includes(lower) ? "body" : t.tags.includes(lower.replace(/^#/, "")) ? "tag" : "reply";
        return { ...t, matchedIn };
    });
    return { items, meta: { q: term, page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } };
}

// ---------------------------------------------------------------- flags + moderation

async function flag(lmsUser, { type, id, reason }) {
    const member = await memberFor(lmsUser);
    const kind = type === "thread" || type === "discussion" ? "discussion" : "comment";
    const target = kind === "discussion"
        ? await prisma.forumDiscussion.findUnique({ where: { id } })
        : await prisma.forumComment.findUnique({ where: { id } });
    if (!target || target.hidden) throw new ForumError(404, kind === "discussion" ? "THREAD_NOT_FOUND" : "REPLY_NOT_FOUND", `${kind === "discussion" ? "Thread" : "Reply"} not found.`);
    if (target.authorId === member.id) throw new ForumError(400, "CANNOT_FLAG_OWN_POST", "You cannot flag your own post.");
    const result = await community.reportContent({ type: kind, id, reporterId: member.id, reason });
    return { ...result, type: kind === "discussion" ? "thread" : "reply", alreadyReported: result.action === "already-reported" };
}

async function flagQueue(lmsUser) {
    const member = await memberFor(lmsUser);
    if (!isModerator(member)) throw new ForumError(403, "FORBIDDEN", "Moderator permission is required.");
    return community.flaggedQueue();
}

async function postAction(lmsUser, id, { type, action, reason }) {
    const member = await memberFor(lmsUser);
    if (!isModerator(member)) throw new ForumError(403, "FORBIDDEN", "Moderator permission is required.");
    const kind = type === "thread" || type === "discussion" ? "discussion" : "comment";
    if (action === "pin" || action === "unpin") {
        if (kind !== "discussion") throw new ForumError(400, "VALIDATION_ERROR", "Only threads can be pinned.", { field: "type" });
        const res = await prisma.forumDiscussion.updateMany({ where: { id }, data: { pinned: action === "pin" } });
        if (!res.count) throw new ForumError(404, "THREAD_NOT_FOUND", "Thread not found.");
        await audit(member.id, `${action}_thread`, id, "discussion", reason);
        return { id, type: "thread", pinned: action === "pin" };
    }
    const result = await community.actionContent({ type: kind, id, action, actorId: member.id });
    if (!result) throw new ForumError(404, kind === "discussion" ? "THREAD_NOT_FOUND" : "REPLY_NOT_FOUND", `${kind === "discussion" ? "Thread" : "Reply"} not found.`);
    if (reason) await prisma.forumAuditLog.updateMany({ where: { actorId: member.id, targetContentId: id, action: `${action}_content`, detail: null }, data: { detail: String(reason).slice(0, 500) } });
    return { ...result, type: kind === "discussion" ? "thread" : "reply" };
}

// ---------------------------------------------------------------- bookmarks

async function addBookmark(lmsUser, threadId) {
    const member = await memberFor(lmsUser);
    await findThread(threadId, member);
    const existing = await prisma.forumBookmark.findUnique({ where: { userId_discussionId: { userId: member.id, discussionId: threadId } } });
    if (existing) return { bookmark: { id: existing.id, threadId, createdAt: existing.createdAt }, created: false };
    const row = await community.addBookmark(member.id, threadId);
    return { bookmark: { id: row.id, threadId, createdAt: row.createdAt }, created: true };
}

async function listBookmarks(lmsUser) {
    const member = await memberFor(lmsUser);
    return (await community.listBookmarks(member.id)).map((b) => ({ id: Number(b.id), threadId: b.discussionId, createdAt: b.createdAt, thread: b.discussion }));
}

async function removeBookmark(lmsUser, threadId) {
    const member = await memberFor(lmsUser);
    const removed = await community.removeBookmark(member.id, threadId);
    if (!removed) throw new ForumError(404, "BOOKMARK_NOT_FOUND", "This thread is not bookmarked.");
    return { threadId, removed: true };
}

module.exports = {
    ForumError,
    isModerator,
    memberFor,
    listThreads,
    getThread,
    createThread,
    updateThread,
    deleteThread,
    setSolved,
    listReplies,
    createReply,
    listTags,
    search,
    flag,
    flagQueue,
    postAction,
    addBookmark,
    listBookmarks,
    removeBookmark,
};
