const test = require('node:test');
const assert = require('node:assert/strict');
const { createFeedbackService } = require('../../services/copilot/feedbackService');

function setup() {
  const responses = new Map(); const feedback = new Map();
  const db = {
    copilotResponseRecord: {
      create: async ({ data }) => { responses.set(data.id, data); return { id: data.id }; },
      findFirst: async ({ where }) => { const r = responses.get(where.id); return r && r.ownerId === where.ownerId ? { id: r.id } : null; },
    },
    copilotFeedback: { create: async ({ data }) => { if (feedback.has(data.responseId)) throw Object.assign(new Error('duplicate'), { code: 'P2002' }); feedback.set(data.responseId, data); } },
  };
  return { service: createFeedbackService(db), responses, feedback };
}
test('records a response and attaches feedback to its owner', async () => {
  const { service, feedback } = setup(); const id = await service.recordResponse(3, 'chat');
  assert.deepEqual(await service.submit(3, { responseId: id, rating: 'down', comment: ' unclear ' }), { status: 201 });
  assert.deepEqual(feedback.get(id), { responseId: id, userId: 3, rating: 'down', comment: 'unclear' });
});
test('rejects invalid and unregistered response IDs', async () => {
  const { service } = setup();
  assert.equal((await service.submit(1, { responseId: 'bad', rating: 'up' })).status, 400);
  assert.equal((await service.submit(1, { responseId: '00000000-0000-4000-8000-000000000000', rating: 'up' })).status, 404);
});
test('another user cannot rate a private response', async () => {
  const { service, feedback } = setup(); const id = await service.recordResponse(3, 'hint');
  assert.equal((await service.submit(4, { responseId: id, rating: 'up' })).status, 404);
  assert.equal(feedback.size, 0);
});
test('concurrent duplicate submissions produce one stored rating', async () => {
  const { service, feedback } = setup(); const id = await service.recordResponse(3, 'chat');
  const results = await Promise.all([service.submit(3, { responseId: id, rating: 'up' }), service.submit(3, { responseId: id, rating: 'up' })]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409]); assert.equal(feedback.size, 1);
});
test('rejects invalid ratings and oversized comments', async () => {
  const { service } = setup(); const id = await service.recordResponse(3, 'summarize');
  assert.equal((await service.submit(3, { responseId: id, rating: 'bad' })).status, 400);
  assert.equal((await service.submit(3, { responseId: id, rating: 'down', comment: 'x'.repeat(1001) })).status, 400);
});
test('does not store comments on positive ratings', async () => {
  const { service, feedback } = setup(); const id = await service.recordResponse(3, 'chat');
  await service.submit(3, { responseId: id, rating: 'up', comment: 'ignored' });
  assert.equal(feedback.get(id).comment, null);
});
test('stores measured latency and rejects invalid values', async () => {
  const { service, responses } = setup();
  const id = await service.recordResponse(3, 'chat', 42);
  assert.equal(responses.get(id).latencyMs, 42);
  await assert.rejects(service.recordResponse(3, 'chat', -1), /latency/);
  await assert.rejects(service.recordResponse(3, 'chat', 0.5), /latency/);
});
test('stores reported token counts without substituting missing values', async () => {
  const { service, responses } = setup();
  const id = await service.recordResponse(3, 'chat', 42, { promptTokens: 10, completionTokens: null });
  assert.equal(responses.get(id).promptTokens, 10);
  assert.equal(responses.get(id).completionTokens, undefined);
  await assert.rejects(service.recordResponse(3, 'chat', 42, { promptTokens: -1 }), /token usage/);
});
