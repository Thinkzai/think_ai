const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { db, auth } = require('./harness');

let current = null; const audits = [];
db.copilotConfig = { findUnique: async () => current };
db.$transaction = async (work) => work({
  copilotConfig: {
    findUnique: async () => current,
    upsert: async ({ create, update }) => (current = { id: 1, settings: current ? update.settings : create.settings }),
  },
  copilotConfigAudit: { create: async ({ data }) => { audits.push(data); } },
});
const app = express(); app.use(express.json());
app.use('/api/admin/copilot-config', require('../../routes/adminCopilotConfigRoutes'));
app.use((err, _req, res, _next) => res.status(err.status || 500).json({ code: err.code, message: err.message }));
const settings = { rateLimits: { free: 20, premium: 100 }, dailyTokenBudget: 100000, enabledContentTypes: ['chat'], model: 'model-a', cacheTtlSeconds: 3600 };

test('configuration requires authentication and an admin role', async () => {
  const path = '/api/admin/copilot-config';
  assert.equal((await request(app).get(path)).status, 401);
  for (const user of [2, 4, 5]) {
    assert.equal((await request(app).get(path).set(auth(user))).status, 403);
    assert.equal((await request(app).patch(path).set(auth(user)).send(settings)).status, 403);
  }
  assert.equal(audits.length, 0);
});
test('admin can save and read validated settings with an audit entry', async () => {
  const path = '/api/admin/copilot-config';
  const saved = await request(app).patch(path).set(auth(1)).send(settings);
  assert.equal(saved.status, 200); assert.equal(saved.body.active, false);
  assert.deepEqual(saved.body.settings, settings);
  assert.deepEqual(audits[0], { actorId: 1, after: settings });
  const loaded = await request(app).get(path).set(auth(1));
  assert.equal(loaded.status, 200); assert.deepEqual(loaded.body.settings, settings);
});
test('invalid admin update is rejected without an audit or write', async () => {
  const savedCount = audits.length; const previous = current;
  const res = await request(app).patch('/api/admin/copilot-config').set(auth(1)).send({ ...settings, dailyTokenBudget: 0 });
  assert.equal(res.status, 400); assert.equal(res.body.code, 'INVALID_CONFIG');
  assert.equal(audits.length, savedCount); assert.equal(current, previous);
});
