// Uses an isolated schema and always rolls back; no persistent migration.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');
const { createFeedbackService } = require('../../services/copilot/feedbackService');
const { createFeedbackAnalytics } = require('../../services/copilot/feedbackAnalytics');
const { createUsageAnalytics } = require('../../services/copilot/usageAnalytics');
const { createUsageExport } = require('../../services/copilot/usageExport');

test('feedback is saved for its owner, prevents duplicates and appears in analytics', { skip: !process.env.DATABASE_URL }, async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query('CREATE SCHEMA copilot_feedback_flow_test');
    await db.query('SET LOCAL search_path TO copilot_feedback_flow_test');
    await db.query(readFileSync(join(__dirname, '../../prisma/migrations/20261204140000_copilot_feedback/migration.sql'), 'utf8'));
    await db.query(readFileSync(join(__dirname, '../../prisma/migrations/20261204150000_copilot_response_latency/migration.sql'), 'utf8'));
    await db.query(readFileSync(join(__dirname, '../../prisma/migrations/20261204160000_copilot_token_usage/migration.sql'), 'utf8'));
    // Prisma-shaped adapter runs the real service against real PostgreSQL.
    let queryQueue = Promise.resolve();
    const serialQuery = (sql, params) => {
      const result = queryQueue.then(() => db.query(sql, params));
      queryQueue = result.then(() => undefined, () => undefined);
      return result;
    };
    const adapter = {
      $queryRaw: async (strings, ...values) => {
        const sql = strings.reduce((result, part, i) => result + part + (i < values.length ? `$${i + 1}` : ''), '');
        return (await serialQuery(sql, values)).rows;
      },
      copilotResponseRecord: {
        create: async ({ data }) => (await db.query('INSERT INTO "CopilotResponseRecord" ("id", "ownerId", "feature") VALUES ($1,$2,$3) RETURNING "id"', [data.id, data.ownerId, data.feature])).rows[0],
        findFirst: async ({ where }) => (await db.query('SELECT "id" FROM "CopilotResponseRecord" WHERE "id"=$1 AND "ownerId"=$2', [where.id, where.ownerId])).rows[0] || null,
        findMany: async ({ where, take }) => (await db.query('SELECT "createdAt", "feature", "latencyMs", "promptTokens", "completionTokens" FROM "CopilotResponseRecord" WHERE "createdAt" >= $1 AND "createdAt" <= $2 ORDER BY "createdAt", "id" LIMIT $3', [where.createdAt.gte, where.createdAt.lte, take])).rows,
        groupBy: async ({ by, where }) => {
          const start = where.createdAt.gte; const end = where.createdAt.lte;
          if (by[0] === 'ownerId') return (await serialQuery('SELECT "ownerId" FROM "CopilotResponseRecord" WHERE "createdAt" >= $1 AND "createdAt" <= $2 GROUP BY "ownerId"', [start, end])).rows;
          return (await serialQuery('SELECT "feature", COUNT(*)::integer AS count, COUNT("latencyMs")::integer AS measured, AVG("latencyMs")::float AS average, COUNT("promptTokens")::integer AS pc, COUNT("completionTokens")::integer AS cc, SUM("promptTokens")::integer AS ps, SUM("completionTokens")::integer AS cs FROM "CopilotResponseRecord" WHERE "createdAt" >= $1 AND "createdAt" <= $2 GROUP BY "feature"', [start, end])).rows.map(row => ({ feature: row.feature, _count: { _all: row.count, latencyMs: row.measured, promptTokens: row.pc, completionTokens: row.cc }, _avg: { latencyMs: row.average }, _sum: { promptTokens: row.ps, completionTokens: row.cs } }));
        },
      },
      copilotFeedback: {
        create: async ({ data }) => {
          // Savepoint lets the outer test transaction continue after a unique violation.
          await db.query('SAVEPOINT feedback_insert');
          try { await db.query('INSERT INTO "CopilotFeedback" ("responseId", "userId", "rating", "comment") VALUES ($1,$2,$3,$4)', [data.responseId, data.userId, data.rating, data.comment]); }
          catch (error) { await db.query('ROLLBACK TO SAVEPOINT feedback_insert'); if (error.code === '23505') error.code = 'P2002'; throw error; }
        },
        groupBy: async () => (await db.query('SELECT "rating", COUNT(*)::integer AS count FROM "CopilotFeedback" GROUP BY "rating"')).rows.map(row => ({ rating: row.rating, _count: { _all: row.count } })),
      },
    };
    const feedback = createFeedbackService(adapter);
    const id = await feedback.recordResponse(7, 'summarize');
    assert.equal((await feedback.submit(8, { responseId: id, rating: 'up' })).status, 404);
    assert.equal((await feedback.submit(7, { responseId: id, rating: 'down', comment: 'Needs detail' })).status, 201);
    assert.equal((await feedback.submit(7, { responseId: id, rating: 'up' })).status, 409);
    assert.deepEqual(await createFeedbackAnalytics(adapter).summary(), { up: 0, down: 1, total: 1, positivePercent: 0 });
    const usage = await createUsageAnalytics(adapter).summary();
    assert.equal(usage.feedbackTrend.length, 1);
    assert.equal(usage.feedbackTrend[0].positivePercent, 0);
    assert.equal(usage.feedbackTrend[0].down, 1);
    assert.deepEqual(usage.activeUsers, { day: 1, week: 1, month: 1 });
    const unmeasured = { measuredLatencyCount: 0, averageLatencyMs: null, promptTokens: null, promptTokenSamples: 0, completionTokens: null, completionTokenSamples: 0 };
    assert.deepEqual(usage.completedResponses, [{ feature: 'summarize', count: 1, ...unmeasured }]);
    await db.query('INSERT INTO "CopilotResponseRecord" ("id", "ownerId", "feature", "createdAt") VALUES ($1,$2,$3,NOW() - INTERVAL \'2 days\'), ($4,$5,$6,NOW() - INTERVAL \'40 days\'), ($7,$8,$9,NOW() + INTERVAL \'1 day\')', ['older', 8, 'chat', 'expired', 9, 'hint', 'future', 10, 'hint']);
    await db.query('UPDATE "CopilotResponseRecord" SET "latencyMs" = 120, "promptTokens" = 10, "completionTokens" = 3 WHERE "id" = $1', ['older']);
    const expanded = await createUsageAnalytics(adapter).summary();
    assert.deepEqual(expanded.activeUsers, { day: 1, week: 2, month: 2 });
    assert.deepEqual(expanded.completedResponses, [{ feature: 'chat', count: 1, measuredLatencyCount: 1, averageLatencyMs: 120, promptTokens: 10, promptTokenSamples: 1, completionTokens: 3, completionTokenSamples: 1 }, { feature: 'summarize', count: 1, ...unmeasured }]);
    assert.equal(expanded.latencyTrend.length, 1);
    assert.equal(expanded.latencyTrend[0].feature, 'chat');
    assert.equal(expanded.latencyTrend[0].averageLatencyMs, 120);
    const daily = await createUsageAnalytics(adapter).summary(1);
    assert.deepEqual(daily.completedResponses, [{ feature: 'summarize', count: 1, ...unmeasured }]);
    const csv = await createUsageExport(adapter)(30);
    assert.match(csv, /"chat","120","10","3"/);
    assert.match(csv, /"summarize",""/);
    assert.doesNotMatch(csv, /"hint"|ownerId/);
    const rows = await db.query('SELECT "userId", "rating", "comment" FROM "CopilotFeedback"');
    assert.deepEqual(rows.rows, [{ userId: 7, rating: 'down', comment: 'Needs detail' }]);
  } finally { await db.query('ROLLBACK'); await db.end(); }
});
