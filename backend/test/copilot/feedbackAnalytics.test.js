const test = require('node:test');
const assert = require('node:assert/strict');
const { createFeedbackAnalytics } = require('../../services/copilot/feedbackAnalytics');

test('returns aggregate counts and percentage without private feedback data', async () => {
  const db = { copilotFeedback: { groupBy: async args => {
    assert.deepEqual(args, { by: ['rating'], _count: { _all: true } });
    return [{ rating: 'up', _count: { _all: 2 } }, { rating: 'down', _count: { _all: 1 } }];
  } } };
  assert.deepEqual(await createFeedbackAnalytics(db).summary(), { up: 2, down: 1, total: 3, positivePercent: 66.67 });
});
test('reports no percentage when no feedback exists', async () => {
  const db = { copilotFeedback: { groupBy: async () => [] } };
  assert.deepEqual(await createFeedbackAnalytics(db).summary(), { up: 0, down: 0, total: 0, positivePercent: null });
});
test('propagates database failures instead of inventing a zero score', async () => {
  const db = { copilotFeedback: { groupBy: async () => { throw new Error('offline'); } } };
  await assert.rejects(createFeedbackAnalytics(db).summary(), /offline/);
});
