// Only aggregated counts leave this service; comments and user IDs are not
// included in the dashboard response.
function createFeedbackAnalytics(db) {
  return {
    async summary() {
      const rows = await db.copilotFeedback.groupBy({ by: ['rating'], _count: { _all: true } });
      const up = rows.find(row => row.rating === 'up')?._count._all ?? 0;
      const down = rows.find(row => row.rating === 'down')?._count._all ?? 0;
      const total = up + down;
      return { up, down, total, positivePercent: total ? Math.round((up / total) * 10000) / 100 : null };
    },
  };
}
module.exports = { createFeedbackAnalytics };
