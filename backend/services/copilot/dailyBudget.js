// Atomic global UTC-day reservations. Until provider usage and safe upper
// bounds are integrated, reservations are conservatively charged in full.
// This component alone does not activate or guarantee runtime enforcement.
function createDailyBudget(db) {
  return {
    async reserve(tokens, limit) {
      if (!Number.isSafeInteger(tokens) || tokens < 1 || tokens > 1000000000) throw new TypeError('Invalid token reservation.');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000000000) throw new TypeError('Invalid daily token budget.');
      const rows = await db.$queryRaw`
        INSERT INTO "CopilotDailyBudget" ("utcDay", "reservedTokens")
        SELECT FLOOR(EXTRACT(EPOCH FROM clock_timestamp()) / 86400)::bigint, ${tokens}::bigint
        WHERE ${tokens}::bigint <= ${limit}::bigint
        ON CONFLICT ("utcDay") DO UPDATE SET
          "reservedTokens" = "CopilotDailyBudget"."reservedTokens" + EXCLUDED."reservedTokens"
        WHERE "CopilotDailyBudget"."reservedTokens" + EXCLUDED."reservedTokens" <= ${limit}::bigint
        RETURNING "reservedTokens"
      `;
      if (!rows.length) return { allowed: false, remaining: 0 };
      return { allowed: true, remaining: Math.max(0, limit - Number(rows[0].reservedTokens)) };
    },
  };
}

module.exports = { createDailyBudget };
