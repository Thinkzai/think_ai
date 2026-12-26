const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const express = require('express');
const request = require('supertest');
let banned = false;
class ForumError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
const servicePath = require.resolve('../../services/forumApiService');
require.cache[servicePath] = { id: servicePath, filename: servicePath, loaded: true, exports: { ForumError, memberFor: async () => { if (banned) throw new ForumError(403, 'COMMUNITY_BANNED', 'Account banned'); return {}; } } };
let visible = true;
h.db.forumDiscussion = { findFirst: async () => visible ? { title: 'A discussion', body: 'A question', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) } : null };
h.db.copilotInteraction = { create: async () => ({}) };
const app = express(); app.use(express.json()); app.use('/api/copilot', require('../../routes/copilotRoutes'));
test('summary endpoint enforces access and returns a cached result with a rateable response', async () => {
  const provider = await h.startFakeOpenAI();
  try {
    const path = '/api/copilot/forum/thread-1/summary';
    assert.equal((await request(app).post(path)).status, 401);
    banned = true; assert.equal((await request(app).post(path).set(h.auth(2))).status, 403);
    banned = false; visible = false; assert.equal((await request(app).post(path).set(h.auth(2))).status, 404);
    visible = true; const first = await request(app).post(path).set(h.auth(2));
    assert.equal(first.status, 200); assert.equal(first.body.data.summary, 'Hello world');
    assert.equal(first.body.data.aiGenerated, true); assert.ok(first.body.data.responseId);
    const next = await request(app).post(path).set(h.auth(2)); assert.equal(next.status, 200); assert.equal(next.body.data.cached, true);
  } finally { await new Promise(resolve => provider.close(resolve)); }
});
