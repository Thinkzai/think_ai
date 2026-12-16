const test = require('node:test');
const assert = require('node:assert/strict');
const { db, auth } = require('./harness');
const express = require('express');
const request = require('supertest');
const app = express(); app.use(express.json()); app.use('/api/copilot', require('../../routes/copilotRoutes'));
app.use((err, _req, res, _next) => res.status(err.status || 500).json({ message: err.message }));

test('merged endpoint preserves numeric interaction ratings with ownership checks', async () => {
  const id = '3cc4c6ca-e76d-4abe-95e2-3ff175343e1d'; let updated;
  db.copilotInteraction = { updateMany: async ({ where, data }) => { updated = { where, data }; return { count: where.userId === 2 ? 1 : 0 }; } };
  const ok = await request(app).post('/api/copilot/feedback').set(auth(2)).send({ responseId: id, rating: 1 });
  assert.equal(ok.status, 200); assert.deepEqual(updated, { where: { id, userId: 2 }, data: { feedbackRating: 1 } });
  assert.equal((await request(app).post('/api/copilot/feedback').set(auth(3)).send({ responseId: id, rating: -1 })).status, 404);
  assert.equal((await request(app).post('/api/copilot/feedback').set(auth(2)).send({ responseId: id, rating: 5 })).status, 400);
});
