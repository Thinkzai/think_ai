const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const express = require('express');
const request = require('supertest');
const copilot = require('../../services/copilot/copilotService');
const { createManagedCopilotPolicy } = require('../../services/copilot/managedCopilotPolicy');
const { createManagedCopilotEndpoints } = require('../../services/copilot/managedCopilotEndpoints');

test('admin changes reach a shared HTTP and socket policy with budget reservations', async () => {
  const defaults = { rateLimits: { free: 20, premium: 100 }, dailyTokenBudget: 1000, enabledContentTypes: ['chat'], model: 'test-model', cacheTtlSeconds: 3600 };
  let saved = null; let requests = 0; let tokens = 0; const audits = [];
  const config = { findUnique: async () => saved, upsert: async ({ create, update }) => (saved = { id: 1, settings: saved ? update.settings : create.settings }) };
  h.db.copilotConfig = config;
  h.db.$transaction = async fn => fn({ copilotConfig: config, copilotConfigAudit: { create: async ({ data }) => audits.push(data) } });
  h.db.$queryRaw = async (parts, ...values) => {
    const sql = parts.join('?');
    if (sql.includes('CopilotRateBucket')) return [{ count: ++requests }];
    if (sql.includes('CopilotDailyBudget')) { tokens += values[0]; return [{ reservedTokens: BigInt(tokens) }]; }
    throw new Error('Unexpected query');
  };
  const managed = createManagedCopilotPolicy({ db: h.db, defaults, reservationFor: (model, feature) => model === 'test-model' && feature === 'chat' ? 100 : undefined });
  const endpoints = createManagedCopilotEndpoints(managed);
  const app = express(); app.use(express.json());
  app.use('/api/admin/copilot-config', endpoints.adminConfigRouter);
  app.use('/api/copilot', endpoints.copilotRouter);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ code: err.code }));
  const original = copilot.streamAnswer; const seenModels = []; let finishSocket;
  const socketFinished = new Promise(resolve => { finishSocket = resolve; });
  copilot.streamAnswer = async input => { seenModels.push(input.modelOverride); if (seenModels.length === 2) finishSocket(); return { answer: 'ok', tokenCount: 1, latencyMs: 1, firstTokenLatencyMs: 1 }; };
  try {
    const beforeSocket = await request(app).get('/api/admin/copilot-config').set(h.auth(1));
    assert.equal(beforeSocket.body.active, false);
    const first = await request(app).post('/api/copilot/chat').set(h.auth(2)).set('Accept', 'application/json').send({ question: 'Explain', contextType: 'general' });
    assert.equal(first.status, 200);
    let connect; let ask;
    const nsp = { use() {}, on(event, callback) { if (event === 'connection') connect = callback; }, to() { return { emit() {} }; } };
    endpoints.initSocket({ of: () => nsp });
    const afterSocket = await request(app).get('/api/admin/copilot-config').set(h.auth(1));
    assert.equal(afterSocket.body.active, true);
    connect({ data: { user: { id: 2, role: 'Learner' } }, on(event, callback) { if (event === 'copilot:ask') ask = callback; }, emit() {}, join() {} });
    const ack = await new Promise(resolve => ask({ question: 'Explain', contextType: 'general', sessionId: 'workflow-test' }, resolve));
    assert.equal(ack.ok, true); await socketFinished;
    assert.deepEqual(seenModels, ['test-model', 'test-model']); assert.equal(tokens, 200);
    const update = await request(app).patch('/api/admin/copilot-config').set(h.auth(1)).send({ ...defaults, enabledContentTypes: [] });
    assert.equal(update.status, 200); assert.equal(update.body.active, true); assert.equal(audits.length, 1);
    const denied = await request(app).post('/api/copilot/chat').set(h.auth(2)).send({ question: 'Explain', contextType: 'general' });
    assert.equal(denied.status, 403); assert.equal(denied.body.code, 'COPILOT_FEATURE_DISABLED');
    assert.equal(tokens, 200);
  } finally { copilot.streamAnswer = original; }
});
