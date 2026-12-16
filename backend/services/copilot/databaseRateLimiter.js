// One fixed one-minute bucket per user, shared by all backend processes.
// Database time and an atomic upsert avoid races between instances.
function createDatabaseRateLimiter(db) {
  return {
    async hit(key, limit) {
      const match = typeof key === 'string' && /^user:([1-9]\d*)$/.exec(key);
      const userId = match ? Number(match[1]) : NaN;
      if (!Number.isSafeInteger(userId) || userId > 2147483647) throw new TypeError('Invalid user key.');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10000) throw new TypeError('Invalid rate limit.');
      const rows = await db.$queryRaw`
        INSERT INTO "CopilotRateBucket" ("userId", "windowStart", "count")
        VALUES (${userId}, FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) / 60)::bigint, 1)
        ON CONFLICT ("userId") DO UPDATE SET
          "windowStart" = EXCLUDED."windowStart",
          "count" = CASE WHEN "CopilotRateBucket"."windowStart" < EXCLUDED."windowStart"
                    THEN 1 ELSE "CopilotRateBucket"."count" + 1 END
        WHERE "CopilotRateBucket"."windowStart" < EXCLUDED."windowStart"
           OR ("CopilotRateBucket"."windowStart" = EXCLUDED."windowStart" AND "CopilotRateBucket"."count" < ${limit})
        RETURNING "count"
      `;
      if (!rows.length) return { allowed: false, remaining: 0, retryAfterMs: 60000, limit };
      return { allowed: true, remaining: Math.max(0, limit - rows[0].count), retryAfterMs: 0, limit };
    },
  };
}

module.exports = { createDatabaseRateLimiter };
