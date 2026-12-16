const test = require('node:test');
const assert = require('node:assert/strict');
const { createService } = require('../service');

function fixture(status = 'GRADED') {
  const course = { status: 'ACTIVE', modules: [] };
  const enrollment = { id: 3, studentEmail: 'learner@example.test', courseAccess: true, enrollmentStatus: 'ENROLLED', batch: { status: 'ACTIVE', course } };
  const attempt = { id: 7, enrollmentId: 3, assessmentId: 9, status, score: 5, totalMarks: 10, percentage: 50, feedback: 'Review the addition operator.', submittedAt: new Date(), answers: [], assessment: { title: 'Coding', passPercentage: 60, maxAttempts: 3, questions: [] } };
  const db = {
    assessmentSubmission: { findUnique: async () => attempt, count: async () => 1, findMany: async () => [attempt] },
    enrollment: { findUnique: async () => enrollment, findMany: async () => [enrollment] },
    certificate: { findUnique: async () => null, findMany: async () => [] },
    lessonProgress: { findMany: async () => [] },
  };
  return createService({ db, executor: {}, certificates: {} });
}
const owner = { id: 1, role: 'Learner', email: 'learner@example.test' };

test('only the enrolled learner can read their graded feedback', async () => {
  const service = fixture();
  assert.equal((await service.result(owner, 7)).feedback, 'Review the addition operator.');
  await assert.rejects(service.result({ ...owner, email: 'other@example.test' }, 7), error => error.status === 403);
});

test('failed or pending attempts do not expose feedback', async () => {
  assert.equal((await fixture('FAILED').result(owner, 7)).feedback, null);
  assert.equal((await fixture('SUBMITTED').result(owner, 7)).feedback, undefined);
});

test('the learner profile identifies owned assessment attempts for navigation', async () => {
  const profile = await fixture().profile(owner);
  assert.equal(profile.activity.find(item => item.type === 'assessment').attemptId, 7);
});
