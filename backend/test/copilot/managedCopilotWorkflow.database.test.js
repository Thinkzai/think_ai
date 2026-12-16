const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { Client } = require('pg');
const { createManagedCopilotPolicy } = require('../../services/copilot/managedCopilotPolicy');

test('managed policy applies concurrent rate and budget limits in PostgreSQL', { skip: !process.env.DATABASE_URL || !process.env.COPILOT_PRISMA_CLIENT }, async () => {
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)) throw new Error('Test requires local PostgreSQL.');
  const schema = `copilot_managed_test_${crypto.randomBytes(8).toString('hex')}`;
  if (!/^copilot_managed_test_[0-9a-f]{16}$/.test(schema)) throw new Error('Invalid temporary schema name.');
  const pg = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  await pg.connect(); let created = false; let prisma;
  try {
    await pg.query(`CREATE SCHEMA "${schema}"`); created = true;
    await pg.query(`SET search_path TO "${schema}"`);
    for (const migration of ['20261204120000_copilot_admin_config', '20261206100000_copilot_rate_bucket', '20261206110000_copilot_daily_budget']) {
      await pg.query(readFileSync(join(__dirname, '../../prisma/migrations', migration, 'migration.sql'), 'utf8'));
    }
    url.searchParams.set('schema', schema);
    const { PrismaClient } = require(resolve(process.env.COPILOT_PRISMA_CLIENT));
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    const defaults = { rateLimits: { free: 3, premium: 3 }, dailyTokenBudget: 20, enabledContentTypes: ['chat'], model: 'test-model', cacheTtlSeconds: 3600 };
    const managed = createManagedCopilotPolicy({ db: prisma, defaults, reservationFor: (model, feature) => model === 'test-model' && feature === 'chat' ? 10 : undefined });
    const seconds = Number((await pg.query('SELECT EXTRACT(SECOND FROM clock_timestamp()) AS seconds')).rows[0].seconds);
    if (seconds > 54) await new Promise(resolve => setTimeout(resolve, 7000));
    const decisions = await Promise.all(Array.from({ length: 6 }, () => managed.policy.check({ id: 7, role: 'Learner' }, 'chat')));
    assert.equal(decisions.filter(item => item.allowed).length, 2);
    assert.equal(decisions.filter(item => item.code === 'RATE_LIMITED').length, 3);
    assert.equal(decisions.filter(item => item.code === 'COPILOT_DAILY_BUDGET_EXCEEDED').length, 1);
    const res = { json(value) { this.body = value; return this; } };
    await managed.configHandlers.patch({ lmsUser: { id: 9 }, body: { ...defaults, enabledContentTypes: [] } }, res, assert.fail);
    assert.equal(res.body.active, false);
    assert.equal((await managed.policy.check({ id: 8, role: 'Learner' }, 'chat')).code, 'COPILOT_FEATURE_DISABLED');
    assert.equal(await prisma.copilotConfigAudit.count(), 1);
  } finally {
    if (prisma) await prisma.$disconnect();
    if (created) await pg.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pg.end();
  }
});
