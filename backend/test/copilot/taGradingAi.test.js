const test = require('node:test');
const assert = require('node:assert/strict');
const { db } = require('./harness');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

let recorded;
let audit;
db.gradingAuditEvent = { create: ({ data }) => { audit = data; return Promise.resolve(data); } };
db.$transaction = (operations) => Promise.all(operations);
db.assessmentSubmission = {
  findUnique: async () => ({ totalMarks: 10 }),
  update: async ({ data }) => {
    recorded = data;
    return { id: 1, ...data, totalMarks: 10, assessment: { title: 'Coding' }, enrollment: { studentName: 'Learner', studentEmail: 'learner@test.local' }, answers: [] };
  },
};
const app = express();
app.use(express.json());
app.use('/api/ta', require('../../routes/taRoutes'));
const token = (role) => `Bearer ${jwt.sign({ id: 5, role }, process.env.ACCESS_TOKEN_SECRET)}`;

test('grading deadlines are staff-only, validated, and stored separately from assessment timers', async () => {
  const previous = db.assessmentSubmission.updateMany;
  let update;
  db.assessmentSubmission.updateMany = async (input) => { update = input; return { count: 1 }; };
  try {
    const path = '/api/ta/submissions/1/deadline';
    const valid = { gradingDeadline: '2027-01-15T14:30:00.000Z' };
    assert.equal((await request(app).patch(path).set('Authorization', token('Learner')).send(valid)).status, 403);
    assert.equal((await request(app).patch(path).set('Authorization', token('TA')).send({ gradingDeadline: '2027-02-30T14:30:00.000Z' })).status, 400);
    assert.equal((await request(app).patch(path).set('Authorization', token('TA')).send({})).status, 400);
    const result = await request(app).patch(path).set('Authorization', token('TA')).send(valid);
    assert.equal(result.status, 200);
    assert.equal(update.data.gradingDeadline.toISOString(), valid.gradingDeadline);
    assert.deepEqual(Object.keys(update.data), ['gradingDeadline']);
    assert.equal((await request(app).patch(path).set('Authorization', token('TA')).send({ gradingDeadline: null })).status, 200);
    assert.equal(update.data.gradingDeadline, null);
    db.assessmentSubmission.updateMany = async () => ({ count: 0 });
    assert.equal((await request(app).patch(path).set('Authorization', token('TA')).send(valid)).status, 404);
  } finally { db.assessmentSubmission.updateMany = previous; }
});

test('queue suggests MCQ marks only when every MCQ answer was evaluated', async () => {
  const previous = db.assessmentSubmission.findMany;
  const questions = [{ id: 1, questionType: 'MCQ', marks: 3 }, { id: 2, questionType: 'MCQ', marks: 2 }];
  const row = { id: 1, totalMarks: 5, assessment: { title: 'Quiz', questions }, enrollment: { studentName: 'Learner', studentEmail: 'learner@test.local' }, answers: [{ questionId: 1, marksObtained: 3 }, { questionId: 2, marksObtained: 0 }] };
  try {
    let query;
    db.assessmentSubmission.findMany = async (input) => { query = input; return [row]; };
    let result = await request(app).get('/api/ta/grading-queue').set('Authorization', token('TA'));
    assert.equal(result.body.data[0].suggestedMcqScore, 3);
    assert.deepEqual(query.orderBy, [{ gradingDeadline: { sort: 'asc', nulls: 'last' } }, { submittedAt: 'asc' }, { id: 'asc' }]);
    row.answers[1].marksObtained = null;
    result = await request(app).get('/api/ta/grading-queue').set('Authorization', token('TA'));
    assert.equal(result.body.data[0].suggestedMcqScore, null);
    row.answers[1].marksObtained = 2;
    questions[1].questionType = 'CODING';
    result = await request(app).get('/api/ta/grading-queue').set('Authorization', token('TA'));
    assert.equal(result.body.data[0].suggestedMcqScore, null);
  } finally { db.assessmentSubmission.findMany = previous; }
});

test('grading rejects learners and persists the explicit AI-assisted flag', async () => {
  const path = '/api/ta/submissions/1/grade';
  const body = { score: 7, feedback: 'Edited feedback', aiAssisted: true };
  assert.equal((await request(app).patch(path).set('Authorization', token('Learner')).send(body)).status, 403);
  const result = await request(app).patch(path).set('Authorization', token('TA')).send(body);
  assert.equal(result.status, 200);
  assert.equal(recorded.feedback, 'Edited feedback');
  assert.equal(recorded.feedbackAiAssisted, true);
  assert.equal(result.body.data.aiAssisted, true);
  assert.deepEqual(audit, { submissionId: 1, actor: '5', aiAssisted: true });
});

test('single and batch grading reject missing or nonnumeric scores without writing grades', async () => {
  const previousFindMany = db.assessmentSubmission.findMany;
  const previousUpdate = db.assessmentSubmission.update;
  const previousAudit = db.gradingAuditEvent.create;
  let writes = 0;
  db.assessmentSubmission.findMany = async () => [{ id: 1, totalMarks: 10 }, { id: 2, totalMarks: 10 }];
  db.assessmentSubmission.update = () => { writes++; return Promise.resolve({}); };
  db.gradingAuditEvent.create = () => { writes++; return Promise.resolve({}); };
  try {
    for (const score of [null, '', '   ', true, {}, []]) {
      const single = await request(app).patch('/api/ta/submissions/1/grade').set('Authorization', token('TA')).send({ score });
      assert.equal(single.status, 400);
      const batch = await request(app).post('/api/ta/submissions/bulk-grade').set('Authorization', token('TA')).send({ submissions: [{ id: 1, score: 2 }, { id: 2, score }] });
      assert.equal(batch.status, 400);
    }
    assert.equal(writes, 0);
  } finally {
    db.assessmentSubmission.findMany = previousFindMany;
    db.assessmentSubmission.update = previousUpdate;
    db.gradingAuditEvent.create = previousAudit;
  }
});

test('bulk grading records an audit flag for each submission', async () => {
  const events = [];
  const updates = [];
  db.gradingAuditEvent.create = ({ data }) => { events.push(data); return Promise.resolve(data); };
  db.assessmentSubmission.findMany = async ({ select }) => select
    ? [{ id: 1, totalMarks: 10 }, { id: 2, totalMarks: 10 }]
    : updates.map(({ id, ...data }) => ({ id, ...data, totalMarks: 10, assessment: { title: 'Coding' }, enrollment: { studentName: 'Learner', studentEmail: 'learner@test.local' }, answers: [] }));
  db.assessmentSubmission.update = async ({ where, data }) => { const row = { id: where.id, ...data }; updates.push(row); return row; };
  const result = await request(app).post('/api/ta/submissions/bulk-grade').set('Authorization', token('TA')).send({ submissions: [
    { id: 1, score: 7, feedback: 'Edited AI suggestion', aiAssisted: true },
    { id: 2, score: 8, feedback: 'Manual feedback', aiAssisted: false },
  ] });
  assert.equal(result.status, 200);
  assert.deepEqual(events.map((e) => [e.submissionId, e.aiAssisted]), [[1, true], [2, false]]);
  assert.deepEqual(updates.map((e) => e.feedbackAiAssisted), [true, false]);
});

test('batch grading does not expose internal database errors', async () => {
  const previous = db.assessmentSubmission.findMany;
  db.assessmentSubmission.findMany = async () => { throw new Error('private database details'); };
  try {
    const result = await request(app).post('/api/ta/submissions/bulk-grade')
      .set('Authorization', token('TA')).send({ submissions: [{ id: 1, score: 2 }] });
    assert.equal(result.status, 500);
    assert.equal(result.body.message, 'Could not save selected grades.');
    assert.doesNotMatch(JSON.stringify(result.body), /private database details/);
  } finally { db.assessmentSubmission.findMany = previous; }
});

test('grade save reports failure when its audit transaction fails', async () => {
  const previous = db.$transaction;
  db.$transaction = async (operations) => {
    // Consume the stub promises; a real Prisma transaction rolls them back.
    await Promise.all(operations);
    throw new Error('audit storage unavailable');
  };
  try {
    const result = await request(app).patch('/api/ta/submissions/1/grade')
      .set('Authorization', token('TA')).send({ score: 7, feedback: 'AI draft', aiAssisted: true });
    assert.equal(result.status, 500);
    assert.equal(result.body.success, false);
  } finally { db.$transaction = previous; }
});
