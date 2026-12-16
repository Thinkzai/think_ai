const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { createRouter, errorHandler } = require('../router');

test('dashboard counts require a database administrator and count only live sessions', async () => {
  const secret = 'local-dashboard-test-secret';
  let queries = 0;
  const db = {
    user: {
      findUnique: async ({ where }) => ({ id: where.id, role: where.id === 1 ? 'Admin' : 'Learner' }),
      count: async () => { queries++; return 12; },
    },
    liveSession: { count: async ({ where }) => { queries++; assert.deepEqual(where, { status: 'live' }); return 3; } },
  };
  const app = express();
  app.use(createRouter({ db, service: {}, executor: {}, env: { JWT_SECRET: secret } }));
  app.use(errorHandler);
  const token = (id) => jwt.sign({ id, role: 'Admin' }, secret, { algorithm: 'HS256' });
  assert.equal((await request(app).get('/analytics/dashboard-counts')).status, 401);
  assert.equal((await request(app).get('/analytics/dashboard-counts').set('Authorization', `Bearer ${token(2)}`)).status, 403);
  assert.equal(queries, 0);
  const response = await request(app).get('/analytics/dashboard-counts').set('Authorization', `Bearer ${token(1)}`);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data, { totalUsers: 12, activeSessions: 3 });
});
