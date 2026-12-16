const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { db, auth } = require('./harness');

db.copilotFeedback = { groupBy: async () => [{ rating: 'up', _count: { _all: 3 } }, { rating: 'down', _count: { _all: 1 } }] };
db.copilotResponseRecord = { groupBy: async ({ by }) => by[0] === 'feature' ? [{ feature: 'chat', _count: { _all: 3, latencyMs: 2, promptTokens: 1, completionTokens: 1 }, _avg: { latencyMs: 42 }, _sum: { promptTokens: 10, completionTokens: 5 } }] : [{ ownerId: 7 }], findMany: async () => [{ createdAt: new Date('2026-12-04T12:00:00Z'), feature: 'chat', latencyMs: 42 }] };
db.$queryRaw = async () => [];
const app = express();
app.use('/api/admin/copilot-analytics', require('../../routes/adminCopilotFeedbackRoutes'));
app.use((err, _req, res, _next) => res.status(err.status || 500).json({ message: err.message }));

test('feedback summary is restricted to authenticated admins', async () => {
  process.env.COPILOT_FEEDBACK_ENABLED = 'true';
  try {
  const path = '/api/admin/copilot-analytics/feedback-summary';
  assert.equal((await request(app).get(path)).status, 401);
  for (const id of [2, 4, 5]) assert.equal((await request(app).get(path).set(auth(id))).status, 403);
  const result = await request(app).get(path).set(auth(1));
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data, { up: 3, down: 1, total: 4, positivePercent: 75 });
  } finally { delete process.env.COPILOT_FEEDBACK_ENABLED; }
});

test('feedback summary is unavailable while feedback is disabled', async () => {
  delete process.env.COPILOT_FEEDBACK_ENABLED;
  assert.equal((await request(app).get('/api/admin/copilot-analytics/feedback-summary').set(auth(1))).status, 404);
});
test('usage summary is admin-only and exposes only aggregate counts', async () => {
  process.env.COPILOT_FEEDBACK_ENABLED = 'true';
  try {
    const path = '/api/admin/copilot-analytics/usage-summary';
    assert.equal((await request(app).get(path)).status, 401);
    assert.equal((await request(app).get(path).set(auth(2))).status, 403);
    const result = await request(app).get(path).set(auth(1));
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.data.activeUsers, { day: 1, week: 1, month: 1 });
    assert.deepEqual(result.body.data.completedResponses, [{ feature: 'chat', count: 3, measuredLatencyCount: 2, averageLatencyMs: 42, promptTokens: 10, promptTokenSamples: 1, completionTokens: 5, completionTokenSamples: 1 }]);
    assert.equal((await request(app).get(path + '?days=7').set(auth(1))).body.data.periodDays, 7);
    for (const value of ['0', '91', '1.5', 'abc']) assert.equal((await request(app).get(path + '?days=' + value).set(auth(1))).status, 400);
    assert.equal(JSON.stringify(result.body).includes('ownerId'), false);
  } finally { delete process.env.COPILOT_FEEDBACK_ENABLED; }
});
test('CSV export requires an admin and validates the period', async () => {
  process.env.COPILOT_FEEDBACK_ENABLED = 'true';
  try {
    const path = '/api/admin/copilot-analytics/usage-export.csv';
    assert.equal((await request(app).get(path)).status, 401);
    assert.equal((await request(app).get(path).set(auth(2))).status, 403);
    assert.equal((await request(app).get(path + '?days=91').set(auth(1))).status, 400);
    const result = await request(app).get(path + '?days=7').set(auth(1));
    assert.equal(result.status, 200); assert.match(result.headers['content-type'], /^text\/csv/);
    assert.match(result.text, /created_at_utc,feature,latency_ms/); assert.match(result.text, /"chat"/);
  } finally { delete process.env.COPILOT_FEEDBACK_ENABLED; }
});
