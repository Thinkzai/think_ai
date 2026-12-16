const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const express = require('express');
const request = require('supertest');
const copilot = require('../../services/copilot/copilotService');
const { limiters } = require('../../services/copilot/rateLimiter');
const { createHttpConfigGate } = require('../../services/copilot/httpConfigGate');
const { createCopilotRouter } = require('../../routes/copilotRoutes');
let banned = false;
h.db.communityUser = { findUnique: async () => ({ banned }) };

test('managed HTTP routes enforce their shared feature policy after authentication', async () => {
  const checked = [];
  const policy = { check: async (_user, feature) => { checked.push(feature); return { allowed: false, code: 'COPILOT_FEATURE_DISABLED' }; } };
  const app = express(); app.use(express.json());
  app.use('/api/copilot', createCopilotRouter({ managed: { httpGate: feature => createHttpConfigGate(policy, feature) } }));
  Object.values(limiters).forEach(limiter => limiter.reset());
  const deniedAuth = await request(app).post('/api/copilot/chat').send({ question: 'Explain', contextType: 'general' });
  assert.equal(deniedAuth.status, 401); assert.deepEqual(checked, []);
  const badInput = await request(app).post('/api/copilot/chat').set(h.auth(2)).send({ question: '', contextType: 'general' });
  assert.equal(badInput.status, 400); assert.deepEqual(checked, []);
  banned = true;
  const bannedSummary = await request(app).post('/api/copilot/forum/thread/summary').set(h.auth(2)).send({});
  banned = false;
  assert.equal(bannedSummary.status, 403); assert.deepEqual(checked, []);
  const chat = await request(app).post('/api/copilot/chat').set(h.auth(2)).send({ question: 'Explain', contextType: 'general' });
  const hint = await request(app).post('/api/copilot/hint').set(h.auth(2)).send({ codeSnippet: 'x', language: 'python' });
  const draft = await request(app).post('/api/copilot/generate').set(h.auth(4)).send({ topic: 'Topic', contentType: 'outline' });
  const summary = await request(app).post('/api/copilot/forum/thread/summary').set(h.auth(2)).send({});
  assert.deepEqual([chat.status, hint.status, draft.status, summary.status], [403, 403, 403, 403]);
  assert.deepEqual(checked, ['chat', 'hint', 'generate', 'summarize']);
});

test('managed chat forwards trusted settings to the actual handler', async () => {
  const policy = { check: async () => ({ allowed: true, settings: { model: 'server-model' }, rateLimit: { limit: 10, remaining: 9 } }) };
  const app = express(); app.use(express.json());
  app.use('/api/copilot', createCopilotRouter({ managed: { httpGate: feature => createHttpConfigGate(policy, feature) } }));
  Object.values(limiters).forEach(limiter => limiter.reset());
  const original = copilot.streamAnswer; let model;
  copilot.streamAnswer = async input => { model = input.modelOverride; return { answer: 'ok', tokenCount: 1, latencyMs: 1 }; };
  try {
    const response = await request(app).post('/api/copilot/chat').set(h.auth(2)).set('Accept', 'application/json').send({ question: 'Explain', contextType: 'general', modelOverride: 'client-model' });
    assert.equal(response.status, 200); assert.equal(model, 'server-model');
  } finally { copilot.streamAnswer = original; }
});
