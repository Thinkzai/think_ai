const test = require('node:test');
const assert = require('node:assert/strict');
const { db, auth, startFakeOpenAI } = require('./harness');
const express = require('express');
const request = require('supertest');
const { limiters } = require('../../services/copilot/rateLimiter');
test.beforeEach(() => Object.values(limiters).forEach(limiter => limiter.reset()));

let banned = false;
db.communityUser = { findUnique: async () => ({ banned }) };
db.forumDiscussion = { findFirst: async ({ where }) => where.hidden === false ? {
  title: 'Discussion', body: 'Question', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })),
} : null };
const app = express();
app.use(express.json());
app.use('/api/copilot', require('../../routes/copilotRoutes'));
app.use((err, _req, res, _next) => res.status(err.status || 500).json({ message: err.message }));

test('forum summary requires login, blocks banned accounts, and marks output as AI generated', async () => {
  const server = await startFakeOpenAI();
  try {
    const path = '/api/copilot/forum/thread-1/summary';
    assert.equal((await request(app).post(path)).status, 401);
    banned = true;
    assert.equal((await request(app).post(path).set(auth(2))).status, 403);
    banned = false;
    const result = await request(app).post(path).set(auth(2));
    assert.equal(result.status, 200);
    assert.equal(result.body.data.aiGenerated, true);
    assert.equal(result.body.data.summary, 'Hello world');
    const cached = await request(app).post(path).set(auth(2));
    assert.equal(cached.body.data.cached, true);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('opt-in summary feedback uses owned response IDs and rejects duplicate ratings', async () => {
  const responses = new Map(); const feedback = new Map();
  db.copilotResponseRecord = {
    create: async ({ data }) => { responses.set(data.id, data); return { id: data.id }; },
    findFirst: async ({ where }) => { const row = responses.get(where.id); return row?.ownerId === where.ownerId ? { id: row.id } : null; },
  };
  db.copilotFeedback = { create: async ({ data }) => { if (feedback.has(data.responseId)) throw Object.assign(new Error('duplicate'), { code: 'P2002' }); feedback.set(data.responseId, data); } };
  process.env.COPILOT_FEEDBACK_ENABLED = 'true';
  const server = await startFakeOpenAI();
  try {
    const summary = await request(app).post('/api/copilot/forum/another-thread/summary').set(auth(2));
    assert.equal(summary.status, 200);
    const responseId = summary.body.data.responseId;
    assert.ok(responseId);
    assert.equal((await request(app).post('/api/copilot/feedback').send({ responseId, rating: 'up' })).status, 401);
    assert.equal((await request(app).post('/api/copilot/feedback').set(auth(3)).send({ responseId, rating: 'up' })).status, 404);
    assert.equal((await request(app).post('/api/copilot/feedback').set(auth(2)).send({ responseId, rating: 'down', comment: 'Needs detail' })).status, 201);
    assert.equal(feedback.get(responseId).comment, 'Needs detail');
    assert.equal((await request(app).post('/api/copilot/feedback').set(auth(2)).send({ responseId, rating: 'up' })).status, 409);
  } finally { delete process.env.COPILOT_FEEDBACK_ENABLED; await new Promise(resolve => server.close(resolve)); }
});

test('enabled chat, hint and generation return rateable owned response IDs', async () => {
  const responses = new Map();
  db.copilotResponseRecord = {
    create: async ({ data }) => { responses.set(data.id, data); return { id: data.id }; },
    findFirst: async ({ where }) => { const row = responses.get(where.id); return row?.ownerId === where.ownerId ? { id: row.id } : null; },
  };
  db.copilotFeedback = { create: async () => ({}) };
  process.env.COPILOT_FEEDBACK_ENABLED = 'true';
  const server = await startFakeOpenAI();
  try {
    const cases = [
      ['/api/copilot/chat', 2, { question: 'Explain trees', contextType: 'general', stream: false }, 'chat'],
      ['/api/copilot/hint', 2, { codeSnippet: 'x = 1', language: 'python' }, 'hint'],
      ['/api/copilot/generate', 4, { topic: 'Binary trees', contentType: 'mcq' }, 'generate'],
    ];
    for (const [path, userId, body, feature] of cases) {
      const result = await request(app).post(path).set(auth(userId)).send(body);
      assert.equal(result.status, 200, path);
      assert.equal(responses.get(result.body.data.responseId).feature, feature);
      assert.ok(Number.isSafeInteger(responses.get(result.body.data.responseId).latencyMs));
      assert.equal((await request(app).post('/api/copilot/feedback').set(auth(userId)).send({ responseId: result.body.data.responseId, rating: 'up' })).status, 201);
    }
  } finally { delete process.env.COPILOT_FEEDBACK_ENABLED; await new Promise(resolve => server.close(resolve)); }
});

test('feedback remains unavailable unless enabled and rejects invalid submissions', async () => {
  delete process.env.COPILOT_FEEDBACK_ENABLED;
  const path = '/api/copilot/feedback';
  assert.equal((await request(app).post(path).set(auth(2)).send({ responseId: 'invalid', rating: 'up' })).status, 404);
  process.env.COPILOT_FEEDBACK_ENABLED = 'true';
  try {
    const invalid = await request(app).post(path).set(auth(2)).send({ responseId: 'invalid', rating: 'up' });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, 'INVALID_FEEDBACK');
  } finally { delete process.env.COPILOT_FEEDBACK_ENABLED; }
});
test('feedback storage outage does not discard generated HTTP responses', async () => {
  db.copilotResponseRecord = { create: async () => { throw new Error('database unavailable'); } };
  process.env.COPILOT_FEEDBACK_ENABLED = 'true';
  const server = await startFakeOpenAI();
  try {
    const result = await request(app).post('/api/copilot/chat').set(auth(2)).send({ question: 'Explain trees', contextType: 'general', stream: false });
    assert.equal(result.status, 200);
    assert.equal(result.body.data.answer, 'Hello world');
    assert.equal(result.body.data.responseId, undefined);
  } finally { delete process.env.COPILOT_FEEDBACK_ENABLED; await new Promise(resolve => server.close(resolve)); }
});
