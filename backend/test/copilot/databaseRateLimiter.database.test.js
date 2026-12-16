const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client, Pool } = require('pg');
const { createDatabaseRateLimiter } = require('../../services/copilot/databaseRateLimiter');
const { createDailyBudget } = require('../../services/copilot/dailyBudget');

test('PostgreSQL atomically enforces rate and daily budget reservations across connections', { skip: !process.env.DATABASE_URL }, async () => {
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) throw new Error('Test requires a local PostgreSQL database.');
  const schema = `copilot_rate_test_${crypto.randomBytes(8).toString('hex')}`;
  if (!/^copilot_rate_test_[0-9a-f]{16}$/.test(schema)) throw new Error('Invalid test schema.');
  const admin = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  await admin.connect();
  let pool; let created = false;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`); created = true;
    await admin.query(`SET search_path TO "${schema}"`);
    await admin.query(readFileSync(join(__dirname, '../../prisma/migrations/20261206100000_copilot_rate_bucket/migration.sql'), 'utf8'));
    await admin.query(readFileSync(join(__dirname, '../../prisma/migrations/20261206110000_copilot_daily_budget/migration.sql'), 'utf8'));
    pool = new Pool({ connectionString: process.env.DATABASE_URL, options: `-c search_path=${schema}`, max: 10 });
    const db = { $queryRaw: async (parts, ...values) => {
      const sql = parts.reduce((result, part, index) => result + (index ? `$${index}` : '') + part, '');
      return (await pool.query(sql, values)).rows;
    } };
    const limiter = createDatabaseRateLimiter(db);
    // Start away from a minute boundary so the quota window cannot turn over mid-test.
    const seconds = (await admin.query('SELECT EXTRACT(SECOND FROM clock_timestamp()) AS seconds')).rows[0].seconds;
    if (Number(seconds) > 54) await new Promise(resolve => setTimeout(resolve, 7000));
    const results = await Promise.all(Array.from({ length: 12 }, () => limiter.hit('user:7', 3)));
    assert.equal(results.filter(result => result.allowed).length, 3);
    assert.equal((await limiter.hit('user:7', 2)).allowed, false);
    assert.equal((await limiter.hit('user:7', 4)).allowed, true);
    assert.equal((await limiter.hit('user:8', 3)).allowed, true);
    await admin.query('UPDATE "CopilotRateBucket" SET "windowStart" = "windowStart" - 1 WHERE "userId" = 7');
    assert.equal((await limiter.hit('user:7', 3)).remaining, 2);
    const budget = createDailyBudget(db);
    const reservations = await Promise.all(Array.from({ length: 12 }, () => budget.reserve(10, 30)));
    assert.equal(reservations.filter(result => result.allowed).length, 3);
    assert.equal((await budget.reserve(1, 29)).allowed, false);
    assert.equal((await budget.reserve(11, 40)).allowed, false);
    assert.deepEqual(await budget.reserve(10, 40), { allowed: true, remaining: 0 });
  } finally {
    if (pool) await pool.end();
    if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  }
});
