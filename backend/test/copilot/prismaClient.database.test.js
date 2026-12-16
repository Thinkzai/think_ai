// Optional generated-client verification. COPILOT_PRISMA_CLIENT must point to
// a client generated from this branch's schema. The temporary schema is removed.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { Client } = require('pg');
const { createConfigStore } = require('../../services/copilot/configStore');
const { createFeedbackService } = require('../../services/copilot/feedbackService');
const { createUsageAnalytics } = require('../../services/copilot/usageAnalytics');

test('generated Prisma client reads and writes Copilot migrations', { skip: !process.env.DATABASE_URL || !process.env.COPILOT_PRISMA_CLIENT }, async () => {
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) throw new Error('Generated-client verification requires a local test database.');
  const schema = `copilot_verify_${crypto.randomBytes(8).toString('hex')}`;
  if (!/^copilot_verify_[0-9a-f]{16}$/.test(schema)) throw new Error('Invalid temporary schema name.');
  const pg = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  await pg.connect(); let created = false; let prisma;
  try {
    await pg.query(`CREATE SCHEMA "${schema}"`); created = true;
    await pg.query(`SET search_path TO "${schema}"`);
    for (const migration of ['20261204120000_copilot_admin_config', '20261204140000_copilot_feedback', '20261204150000_copilot_response_latency', '20261204160000_copilot_token_usage', '20261206100000_copilot_rate_bucket', '20261206110000_copilot_daily_budget']) {
      await pg.query(readFileSync(join(__dirname, '../../prisma/migrations', migration, 'migration.sql'), 'utf8'));
    }
    url.searchParams.set('schema', schema);
    const { PrismaClient } = require(resolve(process.env.COPILOT_PRISMA_CLIENT));
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    await prisma.copilotRateBucket.create({ data: { userId: 7, windowStart: 1n, count: 1 } });
    await prisma.copilotDailyBudget.create({ data: { utcDay: 1n, reservedTokens: 10n } });
    assert.equal((await prisma.copilotRateBucket.findUnique({ where: { userId: 7 } })).count, 1);
    assert.equal((await prisma.copilotDailyBudget.findUnique({ where: { utcDay: 1n } })).reservedTokens, 10n);
    const settings = { rateLimits: { free: 20, premium: 100 }, dailyTokenBudget: 100000, enabledContentTypes: ['chat'], model: 'test-model', cacheTtlSeconds: 3600 };
    const store = createConfigStore(prisma);
    assert.deepEqual(await store.save(7, settings), settings);
    assert.deepEqual(await store.read(), settings);
    assert.equal(await prisma.copilotConfigAudit.count(), 1);
    const feedback = createFeedbackService(prisma);
    const id = await feedback.recordResponse(7, 'chat', 120, { promptTokens: 10, completionTokens: 3 });
    assert.equal((await feedback.submit(7, { responseId: id, rating: 'up' })).status, 201);
    assert.equal((await feedback.submit(7, { responseId: id, rating: 'up' })).status, 409);
    const result = await createUsageAnalytics(prisma).summary(30);
    assert.deepEqual(result.activeUsers, { day: 1, week: 1, month: 1 });
    assert.equal(result.completedResponses[0].promptTokens, 10);
    assert.equal(result.completedResponses[0].averageLatencyMs, 120);
    assert.equal(result.feedbackTrend[0].positivePercent, 100);
  } finally {
    if (prisma) await prisma.$disconnect();
    if (created) await pg.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pg.end();
  }
});
