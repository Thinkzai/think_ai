const test = require('node:test');
const assert = require('node:assert/strict');
const { createUsageAnalytics } = require('../../services/copilot/usageAnalytics');

test('returns rolling active-user and feature counts without exposing IDs', async () => {
  const end = new Date('2026-12-04T12:00:00Z'); const calls = [];
  const db = { copilotResponseRecord: { groupBy: async args => {
    calls.push(args);
    if (args.by[0] === 'feature') return [{ feature: 'hint', _count: { _all: 2, latencyMs: 0, promptTokens: 0, completionTokens: 1 }, _avg: { latencyMs: null }, _sum: { promptTokens: null, completionTokens: 7 } }, { feature: 'chat', _count: { _all: 4, latencyMs: 2, promptTokens: 1, completionTokens: 1 }, _avg: { latencyMs: 15.5 }, _sum: { promptTokens: 20, completionTokens: 10 } }];
    const days = (end - args.where.createdAt.gte) / 86400000;
    return Array.from({ length: days === 1 ? 1 : days === 7 ? 2 : 3 }, (_, i) => ({ ownerId: i + 1 }));
  } }, $queryRaw: async (sql, start, finish) => { assert.equal(end - start, 30 * 86400000); assert.equal(finish, end); return sql.join('').includes('CopilotFeedback') ? [{ day: '2026-12-04', up: 2, down: 1 }] : [{ day: '2026-12-04', feature: 'chat', count: 2, average: 15.5 }]; } };
  const result = await createUsageAnalytics(db, () => end).summary();
  assert.deepEqual(result, { periodEnd: end.toISOString(), periodDays: 30, activeUsers: { day: 1, week: 2, month: 3 }, latencyTrend: [{ day: '2026-12-04', feature: 'chat', measuredCount: 2, averageLatencyMs: 16 }], feedbackTrend: [{ day: '2026-12-04', up: 2, down: 1, positivePercent: 66.67 }], completedResponses: [{ feature: 'chat', count: 4, measuredLatencyCount: 2, averageLatencyMs: 16, promptTokens: 20, promptTokenSamples: 1, completionTokens: 10, completionTokenSamples: 1 }, { feature: 'hint', count: 2, measuredLatencyCount: 0, averageLatencyMs: null, promptTokens: null, promptTokenSamples: 0, completionTokens: 7, completionTokenSamples: 1 }] });
  assert.equal(calls.length, 4);
  assert.ok(calls.every(call => call.where.createdAt.lte === end));
  assert.equal(JSON.stringify(result).includes('ownerId'), false);
});
test('uses the requested window for response counts and rejects invalid ranges', async () => {
  const end = new Date('2026-12-04T12:00:00Z'); const calls = [];
  const db = { copilotResponseRecord: { groupBy: async args => { calls.push(args); return []; } }, $queryRaw: async () => [] };
  const service = createUsageAnalytics(db, () => end);
  assert.equal((await service.summary(7)).periodDays, 7);
  const featureCall = calls.find(call => call.by[0] === 'feature');
  assert.equal(end - featureCall.where.createdAt.gte, 7 * 86400000);
  await assert.rejects(service.summary(0), /Days/);
  await assert.rejects(service.summary(91), /Days/);
});
test('uses explicit date boundaries for response counts and latency trends', async () => {
  const end = new Date('2026-12-04T12:00:00Z'); const start = new Date('2026-12-01T00:00:00Z'); const finish = new Date('2026-12-02T23:59:59.999Z');
  const calls = []; let trendBounds;
  const db = { copilotResponseRecord: { groupBy: async args => { calls.push(args); return []; } }, $queryRaw: async (_sql, from, to) => { trendBounds = [from, to]; return []; } };
  const result = await createUsageAnalytics(db, () => end).summary(2, { start, end: finish, from: '2026-12-01', to: '2026-12-02' });
  assert.equal(calls.find(call => call.by[0] === 'feature').where.createdAt.gte, start);
  assert.deepEqual(trendBounds, [start, finish]);
  assert.equal(result.rangeFrom, '2026-12-01'); assert.equal(result.rangeTo, '2026-12-02');
});
test('propagates database failures rather than reporting zero activity', async () => {
  const db = { copilotResponseRecord: { groupBy: async () => { throw new Error('offline'); } }, $queryRaw: async () => [] };
  await assert.rejects(createUsageAnalytics(db).summary(), /offline/);
});
