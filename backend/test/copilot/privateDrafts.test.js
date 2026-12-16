const test = require('node:test');
const assert = require('node:assert/strict');
const { db, auth } = require('./harness');
const express = require('express');
const request = require('supertest');

const rows = [];
db.copilotPrivateDraft = {
  create: async ({ data }) => { const row = { id: rows.length + 1, ...data }; rows.push(row); return row; },
  findMany: async ({ where }) => rows.filter((row) => row.ownerId === where.ownerId),
};
const app = express();
app.use(express.json());
app.use('/api/copilot', require('../../routes/copilotRoutes'));
app.use((err, _req, res, _next) => res.status(err.status || 500).json({ message: err.message }));

test('private drafts require instructor access and stay scoped to their owner', async () => {
  const body = { topic: 'Binary search trees', contentType: 'mcq', content: 'Edited draft' };
  assert.equal((await request(app).post('/api/copilot/drafts').send(body)).status, 401);
  assert.equal((await request(app).post('/api/copilot/drafts').set(auth(2)).send(body)).status, 403);
  const created = await request(app).post('/api/copilot/drafts').set(auth(4)).send(body);
  assert.equal(created.status, 201);
  assert.equal(created.body.data.aiDrafted, true);
  assert.equal(created.body.data.content, body.content);
  const own = await request(app).get('/api/copilot/drafts').set(auth(4));
  assert.equal(own.body.data.length, 1);
  const other = await request(app).get('/api/copilot/drafts').set(auth(1));
  assert.deepEqual(other.body.data, []);
  assert.equal((await request(app).post('/api/copilot/drafts').set(auth(4)).send({ ...body, content: '' })).status, 400);
});
