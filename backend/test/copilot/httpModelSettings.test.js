const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const express = require('express');
const request = require('supertest');
const copilot = require('../../services/copilot/copilotService');
const { limiters } = require('../../services/copilot/rateLimiter');
const app = express();
app.use(express.json());
// Simulates trusted server middleware, not data provided by the client.
app.use((req, _res, next) => { req.copilotSettings = { model: 'server-model' }; next(); });
app.use('/api/copilot', require('../../routes/copilotRoutes'));

test('chat, hint and generation use server-selected model rather than client input', async () => {
  const original = { streamAnswer: copilot.streamAnswer, generateHint: copilot.generateHint, generateDraft: copilot.generateDraft };
  const seen = [];
  copilot.streamAnswer = async input => { seen.push(input.modelOverride); return { answer: 'ok', tokenCount: 1, latencyMs: 1 }; };
  copilot.generateHint = async input => { seen.push(input.modelOverride); return { language: 'python', redacted: false, tokenCount: 1, latencyMs: 1 }; };
  copilot.generateDraft = async input => { seen.push(input.modelOverride); return { metadata: { latencyMs: 1, tokenUsage: { completionTokens: 1 } } }; };
  Object.values(limiters).forEach(limiter => limiter.reset());
  try {
    const chat = await request(app).post('/api/copilot/chat').set(h.auth(2)).set('Accept', 'application/json').send({ question: 'Explain', contextType: 'general', modelOverride: 'client-model' });
    const hint = await request(app).post('/api/copilot/hint').set(h.auth(2)).send({ codeSnippet: 'x', language: 'python', modelOverride: 'client-model' });
    const draft = await request(app).post('/api/copilot/generate').set(h.auth(4)).send({ topic: 'Topic', contentType: 'outline', modelOverride: 'client-model' });
    assert.deepEqual([chat.status, hint.status, draft.status], [200, 200, 200]);
    assert.deepEqual(seen, ['server-model', 'server-model', 'server-model']);
  } finally { Object.assign(copilot, original); }
});
