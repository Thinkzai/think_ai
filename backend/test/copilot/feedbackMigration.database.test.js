const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');

test('feedback migration enforces response links, rating values and one rating per response', { skip: !process.env.DATABASE_URL }, async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query('CREATE SCHEMA copilot_feedback_migration_test');
    await db.query('SET LOCAL search_path TO copilot_feedback_migration_test');
    await db.query(readFileSync(join(__dirname, '../../prisma/migrations/20261204140000_copilot_feedback/migration.sql'), 'utf8'));
    await db.query(readFileSync(join(__dirname, '../../prisma/migrations/20261204150000_copilot_response_latency/migration.sql'), 'utf8'));
    await db.query(readFileSync(join(__dirname, '../../prisma/migrations/20261204160000_copilot_token_usage/migration.sql'), 'utf8'));
    await db.query('INSERT INTO "CopilotResponseRecord" ("id", "ownerId", "feature") VALUES ($1, $2, $3)', ['response', 1, 'chat']);
    await db.query('UPDATE "CopilotResponseRecord" SET "latencyMs" = $1 WHERE "id" = $2', [42, 'response']);
    await db.query('SAVEPOINT before_bad_latency');
    await assert.rejects(db.query('UPDATE "CopilotResponseRecord" SET "latencyMs" = -1 WHERE "id" = $1', ['response']), e => e.code === '23514');
    await db.query('ROLLBACK TO SAVEPOINT before_bad_latency');
    await db.query('SAVEPOINT before_bad_tokens');
    await assert.rejects(db.query('UPDATE "CopilotResponseRecord" SET "promptTokens" = -1 WHERE "id" = $1', ['response']), e => e.code === '23514');
    await db.query('ROLLBACK TO SAVEPOINT before_bad_tokens');
    await db.query('INSERT INTO "CopilotFeedback" ("responseId", "userId", "rating") VALUES ($1, $2, $3)', ['response', 1, 'up']);
    await db.query('SAVEPOINT before_duplicate');
    await assert.rejects(db.query('INSERT INTO "CopilotFeedback" ("responseId", "userId", "rating") VALUES ($1, $2, $3)', ['response', 1, 'down']), e => e.code === '23505');
    await db.query('ROLLBACK TO SAVEPOINT before_duplicate');
    await db.query('SAVEPOINT before_missing');
    await assert.rejects(db.query('INSERT INTO "CopilotFeedback" ("responseId", "userId", "rating") VALUES ($1, $2, $3)', ['missing', 1, 'up']), e => e.code === '23503');
    await db.query('ROLLBACK TO SAVEPOINT before_missing');
    await db.query('SAVEPOINT before_invalid');
    await assert.rejects(db.query('INSERT INTO "CopilotFeedback" ("responseId", "userId", "rating") VALUES ($1, $2, $3)', ['response', 1, 'invalid']), e => e.code === '23514');
  } finally { await db.query('ROLLBACK'); await db.end(); }
});
