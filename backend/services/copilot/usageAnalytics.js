// Counts completed responses recorded since feedback tracking was enabled.
// Intervals are rolling UTC durations; raw questions and user IDs are not returned.
function createUsageAnalytics(db, now = () => new Date()) {
  return {
    async summary(days = 30, range = null) {
      if (!Number.isSafeInteger(days) || days < 1 || days > 90) throw new RangeError('Days must be an integer from 1 to 90.');
      const end = now();
      const since = days => new Date(end.getTime() - days * 86400000);
      const reportStart = range?.start ?? since(days); const reportEnd = range?.end ?? end;
      const users = days => db.copilotResponseRecord.groupBy({
        by: ['ownerId'], where: { createdAt: { gte: since(days), lte: end } },
      });
      const [daily, weekly, monthly, features, latencyTrend, feedbackTrend] = await Promise.all([
        users(1), users(7), users(30),
        db.copilotResponseRecord.groupBy({
          by: ['feature'], where: { createdAt: { gte: reportStart, lte: reportEnd } }, _count: { _all: true, latencyMs: true, promptTokens: true, completionTokens: true }, _avg: { latencyMs: true }, _sum: { promptTokens: true, completionTokens: true },
        }),
        db.$queryRaw`SELECT to_char("createdAt", 'YYYY-MM-DD') AS "day", "feature", COUNT(*)::int AS "count", AVG("latencyMs")::float AS "average" FROM "CopilotResponseRecord" WHERE "createdAt" >= ${reportStart} AND "createdAt" <= ${reportEnd} AND "latencyMs" IS NOT NULL GROUP BY 1, "feature" ORDER BY 1, "feature"`,
        db.$queryRaw`SELECT to_char("createdAt", 'YYYY-MM-DD') AS "day", COUNT(*) FILTER (WHERE "rating" = 'up')::int AS "up", COUNT(*) FILTER (WHERE "rating" = 'down')::int AS "down" FROM "CopilotFeedback" WHERE "createdAt" >= ${reportStart} AND "createdAt" <= ${reportEnd} GROUP BY 1 ORDER BY 1`,
      ]);
      return {
        periodEnd: end.toISOString(),
        periodDays: days,
        ...(range ? { rangeFrom: range.from, rangeTo: range.to } : {}),
        activeUsers: { day: daily.length, week: weekly.length, month: monthly.length },
        latencyTrend: latencyTrend.map(row => ({ day: row.day, feature: row.feature, measuredCount: row.count, averageLatencyMs: Math.round(row.average) })),
        feedbackTrend: feedbackTrend.map(row => ({ day: row.day, up: row.up, down: row.down, positivePercent: Math.round((row.up / (row.up + row.down)) * 10000) / 100 })),
        completedResponses: features.map(row => ({ feature: row.feature, count: row._count._all, measuredLatencyCount: row._count.latencyMs, averageLatencyMs: row._avg.latencyMs === null ? null : Math.round(row._avg.latencyMs), promptTokens: row._sum.promptTokens, promptTokenSamples: row._count.promptTokens, completionTokens: row._sum.completionTokens, completionTokenSamples: row._count.completionTokens })).sort((a, b) => a.feature.localeCompare(b.feature)),
      };
    },
  };
}
module.exports = { createUsageAnalytics };
