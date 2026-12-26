// Runs the real HTTP route with a PostgreSQL-backed Prisma-shaped test adapter.
// An isolated schema is created and removed; production tables are not used.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');
const { db } = require('./harness');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

test('TA grading commits audit records and rolls back grades if audit storage fails', { skip: !process.env.DATABASE_URL }, async () => {
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1'].includes(url.hostname)) throw new Error('Test requires local PostgreSQL.');
  const schema = `copilot_grading_test_${crypto.randomBytes(8).toString('hex')}`;
  if (!/^copilot_grading_test_[0-9a-f]{16}$/.test(schema)) throw new Error('Invalid test schema.');
  const pg = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  await pg.connect(); let created = false;
  try {
    await pg.query(`CREATE SCHEMA "${schema}"`); created = true;
    await pg.query(`SET search_path TO "${schema}"`);
    await pg.query('CREATE TABLE "AssessmentSubmission" ("id" INTEGER PRIMARY KEY, "totalMarks" INTEGER NOT NULL, "score" DOUBLE PRECISION, "feedback" TEXT)');
    for (const migration of ['20261203120000_grading_ai_assisted', '20261203130000_grading_audit_events']) {
      await pg.query(readFileSync(join(__dirname, '../../prisma/migrations', migration, 'migration.sql'), 'utf8'));
    }
    await pg.query('INSERT INTO "AssessmentSubmission" ("id", "totalMarks", "score") VALUES (1, 10, 2), (2, 10, 3)');
    const serialize = row => ({ ...row, assessment: { title: 'Code' }, enrollment: { studentName: 'Learner', studentEmail: 'test@example.test' }, answers: [] });
    db.assessmentSubmission = {
      findUnique: async ({ where }) => (await pg.query('SELECT "totalMarks" FROM "AssessmentSubmission" WHERE "id" = $1', [where.id])).rows[0] || null,
      findMany: async ({ where, select }) => {
        const rows = (await pg.query('SELECT * FROM "AssessmentSubmission" WHERE "id" = ANY($1::int[])', [where.id.in])).rows;
        return select ? rows : rows.map(serialize);
      },
      update: ({ where, data }) => async () => {
        const rows = (await pg.query('UPDATE "AssessmentSubmission" SET "score"=$1, "feedback"=$2, "feedbackAiAssisted"=$3 WHERE "id"=$4 RETURNING *', [data.score, data.feedback, data.feedbackAiAssisted, where.id])).rows;
        return serialize(rows[0]);
      },
    };
    db.gradingAuditEvent = { create: ({ data }) => () => pg.query('INSERT INTO "GradingAuditEvent" ("submissionId", "actor", "aiAssisted") VALUES ($1,$2,$3)', [data.submissionId, data.actor, data.aiAssisted]) };
    db.$transaction = async operations => {
      await pg.query('BEGIN');
      try { const result = []; for (const operation of operations) result.push(await operation()); await pg.query('COMMIT'); return result; }
      catch (error) { await pg.query('ROLLBACK'); throw error; }
    };
    const app = express(); app.use(express.json()); app.use('/api/ta', require('../../routes/taRoutes'));
    const authorization = `Bearer ${jwt.sign({ id: 5, role: 'TA' }, process.env.ACCESS_TOKEN_SECRET)}`;
    const save = () => request(app).patch('/api/ta/submissions/1/grade').set('Authorization', authorization).send({ score: 7, feedback: 'Reviewed', aiAssisted: true });
    assert.equal((await save()).status, 200);
    assert.deepEqual((await pg.query('SELECT "score", "feedbackAiAssisted" FROM "AssessmentSubmission" WHERE "id"=1')).rows[0], { score: 7, feedbackAiAssisted: true });
    assert.equal(Number((await pg.query('SELECT COUNT(*) FROM "GradingAuditEvent"')).rows[0].count), 1);
    await pg.query('ALTER TABLE "GradingAuditEvent" ADD CONSTRAINT fail_ai_audit CHECK (NOT "aiAssisted") NOT VALID');
    const failedSingle = await request(app).patch('/api/ta/submissions/1/grade').set('Authorization', authorization).send({ score: 10, feedback: 'Not saved', aiAssisted: true });
    assert.equal(failedSingle.status, 500);
    assert.deepEqual((await pg.query('SELECT "score", "feedback" FROM "AssessmentSubmission" WHERE "id"=1')).rows[0], { score: 7, feedback: 'Reviewed' });
    await pg.query('ALTER TABLE "GradingAuditEvent" DROP CONSTRAINT fail_ai_audit');
    await pg.query('ALTER TABLE "GradingAuditEvent" ADD CONSTRAINT fail_second_audit CHECK ("submissionId" <> 2) NOT VALID');
    const failed = await request(app).post('/api/ta/submissions/bulk-grade').set('Authorization', authorization).send({ submissions: [{ id: 1, score: 9, aiAssisted: true }, { id: 2, score: 8, aiAssisted: false }] });
    assert.equal(failed.status, 500);
    assert.deepEqual((await pg.query('SELECT "id", "score" FROM "AssessmentSubmission" ORDER BY "id"')).rows, [{ id: 1, score: 7 }, { id: 2, score: 3 }]);
    assert.equal(Number((await pg.query('SELECT COUNT(*) FROM "GradingAuditEvent"')).rows[0].count), 1);
  } finally {
    if (created) await pg.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pg.end();
  }
});
