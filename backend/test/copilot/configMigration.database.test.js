// Run against a disposable test database or inside an outer rollback as here.
// The isolated schema and all test rows are rolled back even if assertions fail.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');
const { createConfigStore } = require('../../services/copilot/configStore');

test('configuration migration creates usable settings and audit tables in PostgreSQL', { skip: !process.env.DATABASE_URL }, async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query('CREATE SCHEMA copilot_config_migration_test');
    await db.query('SET LOCAL search_path TO copilot_config_migration_test');
    const migration = readFileSync(join(__dirname, '../../prisma/migrations/20261204120000_copilot_admin_config/migration.sql'), 'utf8');
    await db.query(migration);
    const original = { model: 'model-a', dailyTokenBudget: 1000 };
    const updated = { model: 'model-b', dailyTokenBudget: 2000 };
    await db.query('INSERT INTO "CopilotConfig" ("id", "settings", "updatedAt") VALUES ($1, $2, NOW())', [1, original]);
    await db.query('UPDATE "CopilotConfig" SET "settings" = $1 WHERE "id" = $2', [updated, 1]);
    await db.query('INSERT INTO "CopilotConfigAudit" ("actorId", "before", "after") VALUES ($1, $2, $3)', [7, original, updated]);
    const saved = await db.query('SELECT "settings" FROM "CopilotConfig" WHERE "id" = $1', [1]);
    const audit = await db.query('SELECT "actorId", "before", "after" FROM "CopilotConfigAudit"');
    assert.deepEqual(saved.rows[0].settings, updated);
    assert.deepEqual(audit.rows[0], { actorId: 7, before: original, after: updated });
    // Exercise the actual store against the temporary tables through a small
    // Prisma-shaped adapter; the enclosing rollback leaves no persistent data.
    const adapter = {
      copilotConfig: {
        findUnique: async () => (await db.query('SELECT "settings" FROM "CopilotConfig" WHERE "id" = 1')).rows[0] || null,
        upsert: async ({ create, update }) => (await db.query(
          'INSERT INTO "CopilotConfig" ("id", "settings", "updatedAt") VALUES (1, $1, NOW()) ON CONFLICT ("id") DO UPDATE SET "settings" = $2, "updatedAt" = NOW() RETURNING "settings"',
          [create.settings, update.settings],
        )).rows[0],
      },
      copilotConfigAudit: { create: async ({ data }) => db.query('INSERT INTO "CopilotConfigAudit" ("actorId", "before", "after") VALUES ($1, $2, $3)', [data.actorId, data.before || null, data.after]) },
    };
    adapter.$transaction = async work => work(adapter);
    const settings = { rateLimits: { free: 20, premium: 100 }, dailyTokenBudget: 100000, enabledContentTypes: ['chat'], model: 'model-c', cacheTtlSeconds: 3600 };
    await createConfigStore(adapter).save(9, settings);
    assert.deepEqual(await createConfigStore(adapter).read(), settings);
    const last = await db.query('SELECT "actorId", "before", "after" FROM "CopilotConfigAudit" ORDER BY "id" DESC LIMIT 1');
    assert.deepEqual(last.rows[0], { actorId: 9, before: updated, after: settings });
  } finally {
    await db.query('ROLLBACK');
    await db.end();
  }
});
