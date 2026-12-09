const { randomUUID, createHmac } = require("node:crypto");
const db = require("../../config/database");

function trackInteraction({ userId, lessonId, question, kind, tokenCount, latencyMs }) {
    const id = randomUUID();
    const secret = process.env.COPILOT_ANALYTICS_HASH_KEY || process.env.ACCESS_TOKEN_SECRET || process.env.JWT_SECRET;
    if (!secret) return null;
    const data = {
        id, userId, userHash: createHmac("sha256", secret).update(`copilot:user:${userId}`).digest("hex"),
        lessonId, kind, tokenCount, latencyMs,
        createdAt: new Date(),
        questionHash: createHmac("sha256", secret).update(question.trim()).digest("hex"),
    };
    setImmediate(async () => {
        try {
            await db.copilotInteraction.create({ data });
        } catch (error) {
            console.warn("[copilot] Could not save interaction analytics:", error.code || error.name);
        }
    });
    return id;
}

async function copilotUsage(now = new Date()) {
    const since = new Date(now.getTime() - 30 * 86400000);
    const rows = await db.copilotInteraction.groupBy({
        by: ["kind"],
        where: { createdAt: { gte: since, lte: now } },
        _count: { _all: true, feedbackRating: true },
        _sum: { tokenCount: true },
        _avg: { latencyMs: true, feedbackRating: true },
        orderBy: { kind: "asc" },
    });
    return {
        from: since.toISOString(), to: now.toISOString(),
        endpoints: rows.map((row) => ({
            kind: row.kind, requests: row._count._all, tokens: row._sum.tokenCount ?? 0,
            averageLatencyMs: row._avg.latencyMs, feedbackCount: row._count.feedbackRating,
            averageFeedback: row._avg.feedbackRating,
        })),
    };
}

module.exports = { trackInteraction, copilotUsage };
