// J13: notifications for LMS accounts, stored in Postgres.
//   list / unread count / mark one read / mark all read
//   per-user preferences (channels + categories)
//   notify(): used by other modules to create a notification; it respects the
//   user's preferences and never breaks the caller if it fails.
const prisma = require("../config/database");

const CATEGORIES = ["courseUpdates", "forumReplies", "paymentAlerts", "systemAnnouncements", "liveSessions"];
const CHANNELS = ["inAppEnabled", "emailEnabled", "pushEnabled", "smsEnabled"];
const DEFAULT_CHANNELS = { inAppEnabled: true, emailEnabled: true, pushEnabled: true, smsEnabled: false };
const DEFAULT_CATEGORIES = Object.fromEntries(CATEGORIES.map((c) => [c, true]));

class NotificationError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message);
        this.status = status;
        this.code = code;
        Object.assign(this, extra);
    }
}

const isAdmin = (user) => ["ADMIN", "SUPERADMIN"].includes(String(user?.role || "").toUpperCase());

function view(n) {
    return {
        id: n.id,
        category: n.category,
        type: n.type,
        title: n.title,
        message: n.message,
        link: n.link ?? null,
        data: n.data ?? null,
        read: Boolean(n.readAt),
        readAt: n.readAt ?? null,
        createdAt: n.createdAt,
    };
}

async function list(userId, { page = 1, limit = 20, unreadOnly = false, category } = {}) {
    const where = { userId, ...(unreadOnly ? { readAt: null } : {}), ...(category ? { category } : {}) };
    const [rows, total, unreadCount] = await Promise.all([
        prisma.userNotification.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * limit, take: limit }),
        prisma.userNotification.count({ where }),
        prisma.userNotification.count({ where: { userId, readAt: null } }),
    ]);
    return { items: rows.map(view), meta: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)), unreadCount } };
}

function unreadCount(userId) {
    return prisma.userNotification.count({ where: { userId, readAt: null } });
}

/** Marks one of the user's own notifications read. Someone else's id is a 404, not a 403. */
async function markRead(userId, id) {
    const existing = await prisma.userNotification.findFirst({ where: { id, userId } });
    if (!existing) throw new NotificationError(404, "NOTIFICATION_NOT_FOUND", "Notification not found.");
    if (existing.readAt) return { notification: view(existing), unreadCount: await unreadCount(userId) };
    const updated = await prisma.userNotification.update({ where: { id }, data: { readAt: new Date() } });
    return { notification: view(updated), unreadCount: await unreadCount(userId) };
}

async function markAllRead(userId, { category } = {}) {
    const result = await prisma.userNotification.updateMany({
        where: { userId, readAt: null, ...(category ? { category } : {}) },
        data: { readAt: new Date() },
    });
    return { marked: result.count, unreadCount: await unreadCount(userId) };
}

// ---------------------------------------------------------------- preferences

function prefsView(userId, row) {
    const stored = row?.categories && typeof row.categories === "object" ? row.categories : {};
    const categories = Object.fromEntries(CATEGORIES.map((c) => [c, typeof stored[c] === "boolean" ? stored[c] : DEFAULT_CATEGORIES[c]]));
    const channels = Object.fromEntries(CHANNELS.map((k) => [k, typeof row?.[k] === "boolean" ? row[k] : DEFAULT_CHANNELS[k]]));
    return { userId, ...channels, categories, isDefault: !row, updatedAt: row?.updatedAt ?? null };
}

async function assertUser(userId) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
    if (!user) throw new NotificationError(404, "USER_NOT_FOUND", "User not found.");
}

/** Owner or admin only. Returns defaults when nothing has been saved yet. */
function assertCanAccess(actor, userId) {
    if (Number(actor?.id) !== userId && !isAdmin(actor)) {
        throw new NotificationError(403, "FORBIDDEN", "You can only view or change your own notification preferences.");
    }
}

async function getPreferences(actor, userId) {
    assertCanAccess(actor, userId);
    await assertUser(userId);
    const row = await prisma.userNotificationPreference.findUnique({ where: { userId } });
    return prefsView(userId, row);
}

/** Partial update: only the fields sent change. Categories merge key by key. */
async function updatePreferences(actor, userId, patch) {
    assertCanAccess(actor, userId);
    await assertUser(userId);
    const current = prefsView(userId, await prisma.userNotificationPreference.findUnique({ where: { userId } }));
    const channels = Object.fromEntries(CHANNELS.map((k) => [k, typeof patch[k] === "boolean" ? patch[k] : current[k]]));
    const categories = { ...current.categories, ...(patch.categories || {}) };
    const row = await prisma.userNotificationPreference.upsert({
        where: { userId },
        create: { userId, ...channels, categories },
        update: { ...channels, categories },
    });
    return prefsView(userId, row);
}

// ---------------------------------------------------------------- creating

/**
 * Creates an in-app notification if the user allows it (in-app channel on and
 * the category on). Returns the row, or { skipped } with the reason.
 * Never throws: a notification must not break a payment or enrollment.
 */
async function notify(userId, { category = "systemAnnouncements", type = "system", title, message, link = null, data = null }) {
    try {
        const id = Number(userId);
        if (!Number.isInteger(id) || id <= 0 || !title || !message) return { skipped: "INVALID_INPUT" };
        if (!CATEGORIES.includes(category)) return { skipped: "UNKNOWN_CATEGORY" };
        const prefs = prefsView(id, await prisma.userNotificationPreference.findUnique({ where: { userId: id } }));
        if (!prefs.inAppEnabled) return { skipped: "IN_APP_DISABLED" };
        if (!prefs.categories[category]) return { skipped: "CATEGORY_DISABLED" };
        const row = await prisma.userNotification.create({
            data: { userId: id, category, type, title: String(title).slice(0, 200), message: String(message).slice(0, 1000), link, data },
        });
        const notification = view(row);
        try {
            require("../sockets/notifications").pushNotification(id, notification);
        } catch (error) {
            console.warn("[notifications] realtime delivery failed:", error.message);
        }
        return { notification };
    } catch (error) {
        console.warn(`[notifications] could not notify user ${userId}: ${error.message}`);
        return { skipped: "ERROR" };
    }
}

module.exports = {
    CATEGORIES,
    NotificationError,
    list,
    unreadCount,
    markRead,
    markAllRead,
    getPreferences,
    updatePreferences,
    notify,
    view,
    prefsView,
};
