/*
 * Fixed-window rate limiter shared by the copilot HTTP routes and the
 * Socket.IO namespace, so a user's quota is the same on both transports.
 * In-memory: per backend instance.
 */
class RateLimiter {
    /** @param {{ limit: number, windowMs: number }} options */
    constructor({ limit, windowMs }) {
        this.limit = limit;
        this.windowMs = windowMs;
        this.buckets = new Map(); // key -> { count, resetAt }
    }

    /** Consumes one unit. Returns { allowed, remaining, retryAfterMs, limit }. */
    hit(key, limit = this.limit) {
        if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError('Rate limit must be a positive integer.');
        const now = Date.now();
        let bucket = this.buckets.get(key);
        if (!bucket || bucket.resetAt <= now) {
            bucket = { count: 0, resetAt: now + this.windowMs };
            this.buckets.set(key, bucket);
        }
        if (bucket.count >= limit) {
            return { allowed: false, remaining: 0, retryAfterMs: bucket.resetAt - now, limit };
        }
        bucket.count += 1;
        if (this.buckets.size > 10000) this.sweep(now);
        return { allowed: true, remaining: limit - bucket.count, retryAfterMs: 0, limit };
    }

    sweep(now = Date.now()) {
        for (const [key, bucket] of this.buckets) if (bucket.resetAt <= now) this.buckets.delete(key);
    }

    reset() {
        this.buckets.clear();
    }
}

const num = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback);

// Limits are read once at startup (override via env).
//   chat          free tier       20 / min / user        (J-02)
//   chatPremium   premium tier   100 / min / user        (J-02)
//   hint          5 per hint session (24 h window)       (J-08)
//   generate      10 / min / user                        (J-07)
const limiters = {
    chat: new RateLimiter({ limit: num(process.env.COPILOT_CHAT_LIMIT, 20), windowMs: num(process.env.COPILOT_CHAT_WINDOW_MS, 60000) }),
    chatPremium: new RateLimiter({ limit: num(process.env.COPILOT_CHAT_PREMIUM_LIMIT, 100), windowMs: num(process.env.COPILOT_CHAT_WINDOW_MS, 60000) }),
    hint: new RateLimiter({ limit: num(process.env.COPILOT_HINT_LIMIT, 5), windowMs: num(process.env.COPILOT_HINT_WINDOW_MS, 24 * 60 * 60000) }),
    generate: new RateLimiter({ limit: num(process.env.COPILOT_GENERATE_LIMIT, 10), windowMs: num(process.env.COPILOT_GENERATE_WINDOW_MS, 60000) }),
};

const list = (value) => String(value || "").split(",").map((v) => v.trim().toLowerCase()).filter(Boolean);

/**
 * Copilot plan tier for a user: "premium" or "free".
 * The User table has no plan column, so premium is configured by env:
 *   COPILOT_PREMIUM_EMAILS  comma-separated emails
 *   COPILOT_PREMIUM_ROLES   comma-separated roles (default "Admin,Instructor")
 */
function tierOf(user) {
    if (!user) return "free";
    if (list(process.env.COPILOT_PREMIUM_EMAILS).includes(String(user.email || "").toLowerCase())) return "premium";
    const roles = process.env.COPILOT_PREMIUM_ROLES === undefined ? ["admin", "instructor"] : list(process.env.COPILOT_PREMIUM_ROLES);
    return roles.includes(String(user.role || "").toLowerCase()) ? "premium" : "free";
}

/** The chat limiter for this user's tier (shared by HTTP and Socket.IO). */
const chatLimiterFor = (user) => (tierOf(user) === "premium" ? limiters.chatPremium : limiters.chat);

module.exports = { RateLimiter, limiters, tierOf, chatLimiterFor };
