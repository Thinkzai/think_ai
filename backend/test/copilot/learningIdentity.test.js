const h = require('./harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const express = require('express');
const swagger = require('swagger-jsdoc');
const path = require('node:path');
for (const [file, exports] of [
  ['../../services/copilot/recommendationService', { recommendations: async user => [{ learnerId: user.id }] }],
  ['../../services/copilot/studyPlanService', { studyPlan: async user => [{ learnerId: user.id }] }],
]) {
  const id = require.resolve(file);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
const app = express();
app.use(express.json());
app.use('/api/copilot', require('../../routes/copilotRoutes'));
app.use(require('../../lms/router').errorHandler);
let unrelatedAccountLookups = 0;
// Reproduce the deployed fallback: unrelated /api middleware must never decide
// the identity of an unmatched Copilot request.
app.use('/api', (_req, res) => {
  unrelatedAccountLookups += 1;
  res.status(403).json({ success: false, message: 'The signed-in account no longer exists' });
});
for (const claim of ['id', 'userId', 'sub']) {
  test(`learning routes accept login identity claim ${claim} and resolve the database account`, async () => {
    const token = jwt.sign({ [claim]: 2 }, process.env.ACCESS_TOKEN_SECRET, { algorithm: 'HS256' });
    for (const route of ['/recommendations', '/study-plan/2']) {
      const res = await request(app).get('/api/copilot' + route).set('Authorization', 'Bearer ' + token);
      assert.equal(res.status, 200);
      assert.equal(res.body.data[0].learnerId, 2);
    }
  });
}
test('learning routes reject deleted accounts without trusting token role/email', async () => {
  const token = jwt.sign({ id: 99999, role: 'Admin', email: h.users[1].email }, process.env.ACCESS_TOKEN_SECRET);
  const res = await request(app).get('/api/copilot/recommendations').set('Authorization', 'Bearer ' + token);
  assert.equal(res.status, 401);
  assert.equal(res.body.code, 'USER_NOT_FOUND');
});
test('study plans stay private even with a valid learner token', async () => {
  const res = await request(app).get('/api/copilot/study-plan/3').set(h.auth(2));
  assert.equal(res.status, 403);
});
test('both learning APIs are discoverable in generated Swagger', () => {
  const doc = swagger({ definition: { openapi: '3.0.3', info: { title: 'test', version: '1' } }, apis: [path.join(__dirname, '../../routes/copilotRoutes.js')] });
  assert.ok(doc.paths['/api/copilot/recommendations'].get);
  assert.ok(doc.paths['/api/copilot/study-plan/{userId}'].get);
});

test('unknown Copilot routes do not fall through to another module account lookup', async () => {
  const before = unrelatedAccountLookups;
  for (const headers of [{}, h.auth(2)]) {
    const res = await request(app).get('/api/copilot/not-a-route').set(headers);
    assert.equal(res.status, 404);
    assert.equal(res.body.code, 'COPILOT_ROUTE_NOT_FOUND');
  }
  assert.equal(unrelatedAccountLookups, before);
});

test('unsupported learning methods report a missing route instead of a missing account', async () => {
  const before = unrelatedAccountLookups;
  const res = await request(app).post('/api/copilot/recommendations').set(h.auth(2));
  assert.equal(res.status, 404);
  assert.equal(res.body.code, 'COPILOT_ROUTE_NOT_FOUND');
  assert.equal(unrelatedAccountLookups, before);
});
