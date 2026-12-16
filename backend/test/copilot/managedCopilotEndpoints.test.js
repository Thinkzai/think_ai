const test = require('node:test');
const assert = require('node:assert/strict');
const h = require('./harness');
const express = require('express');
const request = require('supertest');
const { createHttpConfigGate } = require('../../services/copilot/httpConfigGate');
const { createManagedCopilotEndpoints } = require('../../services/copilot/managedCopilotEndpoints');

test('assembles admin, HTTP and socket endpoints with one policy and preserves admin authorization', async () => {
  const checked = [];
  const policy = { check: async (_user, feature) => { checked.push(feature); return { allowed: false, code: 'COPILOT_FEATURE_DISABLED' }; } };
  const managed = { policy, httpGate: feature => createHttpConfigGate(policy, feature), configHandlers: { get: (_req, res) => res.json({ active: false }), patch: (_req, res) => res.json({ active: false }) } };
  const endpoints = createManagedCopilotEndpoints(managed);
  const app = express(); app.use(express.json());
  app.use('/api/admin/copilot-config', endpoints.adminConfigRouter);
  app.use('/api/copilot', endpoints.copilotRouter);
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ code: err.code }));
  assert.equal((await request(app).get('/api/admin/copilot-config')).status, 401);
  assert.equal((await request(app).get('/api/admin/copilot-config').set(h.auth(2))).status, 403);
  const admin = await request(app).get('/api/admin/copilot-config').set(h.auth(1));
  assert.equal(admin.status, 200); assert.equal(admin.body.active, false);
  const http = await request(app).post('/api/copilot/chat').set(h.auth(2)).send({ question: 'Explain', contextType: 'general' });
  assert.equal(http.status, 403); assert.equal(http.body.code, 'COPILOT_FEATURE_DISABLED');
  let connect; let ask;
  const nsp = { use() {}, on(event, cb) { if (event === 'connection') connect = cb; } };
  endpoints.initSocket({ of: () => nsp });
  connect({ data: { user: { id: 2, role: 'Learner' } }, on(event, cb) { if (event === 'copilot:ask') ask = cb; }, emit() {} });
  const socket = await new Promise(resolve => ask({ question: 'Explain', contextType: 'general' }, resolve));
  assert.equal(socket.code, 'COPILOT_FEATURE_DISABLED');
  assert.deepEqual(checked, ['chat', 'chat']);
});

test('rejects incomplete managed dependencies', () => {
  assert.throws(() => createManagedCopilotEndpoints({}), /complete managed/);
});
