const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');

test('grading deadline migration preserves existing rows and supports due-date ordering', { skip: !process.env.DATABASE_URL }, async () => {
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) throw new Error('Test requires local PostgreSQL.');
  const schema = `grading_deadline_test_${crypto.randomBytes(8).toString('hex')}`;
  if (!/^grading_deadline_test_[0-9a-f]{16}$/.test(schema)) throw new Error('Invalid test schema.');
  const pg = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  await pg.connect();
  let created = false;
  try {
    await pg.query(`CREATE SCHEMA "${schema}"`); created = true;
    await pg.query(`SET search_path TO "${schema}"`);
    await pg.query('CREATE TABLE "AssessmentSubmission" ("id" INTEGER PRIMARY KEY, "submittedAt" TIMESTAMP(3) NOT NULL)');
    await pg.query('INSERT INTO "AssessmentSubmission" ("id", "submittedAt") VALUES (1, $1), (2, $1), (3, $1)', ['2026-01-01T00:00:00Z']);
    await pg.query(readFileSync(join(__dirname, '../../prisma/migrations/20261222000000_grading_deadline/migration.sql'), 'utf8'));
    assert.equal((await pg.query('SELECT "gradingDeadline" FROM "AssessmentSubmission" WHERE "id"=3')).rows[0].gradingDeadline, null);
    await pg.query('UPDATE "AssessmentSubmission" SET "gradingDeadline"=$1 WHERE "id"=1', ['2027-02-01T00:00:00Z']);
    await pg.query('UPDATE "AssessmentSubmission" SET "gradingDeadline"=$1 WHERE "id"=2', ['2027-01-01T00:00:00Z']);
    const result = await pg.query('SELECT "id" FROM "AssessmentSubmission" ORDER BY "gradingDeadline" ASC NULLS LAST, "submittedAt" ASC, "id" ASC');
    assert.deepEqual(result.rows.map(row => row.id), [2, 1, 3]);
  } finally {
    if (created) await pg.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pg.end();
  }
});
