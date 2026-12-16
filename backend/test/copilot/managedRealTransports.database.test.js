const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const { readFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const h = require('./harness');
const express = require('express');
const request = require('supertest');
const { Server } = require('socket.io');
const { io: connect } = require('socket.io-client');
const { Client } = require('pg');
const { createManagedCopilotPolicy } = require('../../services/copilot/managedCopilotPolicy');
const { createManagedCopilotEndpoints } = require('../../services/copilot/managedCopilotEndpoints');

test('managed HTTP and Socket.IO share PostgreSQL policy and audited changes', { skip: !process.env.DATABASE_URL || !process.env.COPILOT_PRISMA_CLIENT, timeout: 60000 }, async () => {
  const url = new URL(process.env.DATABASE_URL);
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)) throw new Error('Test requires local PostgreSQL.');
  const schema = `copilot_transport_test_${crypto.randomBytes(8).toString('hex')}`;
  if (!/^copilot_transport_test_[0-9a-f]{16}$/.test(schema)) throw new Error('Invalid temporary schema name.');
  const pg = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
  await pg.connect(); let created = false; let prisma; let io; let socket;
  const oldProvider = process.env.COPILOT_PROVIDER; const oldFeedback = process.env.COPILOT_FEEDBACK_ENABLED;
  try {
    await pg.query(`CREATE SCHEMA "${schema}"`); created = true;
    await pg.query(`SET search_path TO "${schema}"`);
    for (const migration of ['20261204120000_copilot_admin_config', '20261206100000_copilot_rate_bucket', '20261206110000_copilot_daily_budget']) {
      await pg.query(readFileSync(join(__dirname, '../../prisma/migrations', migration, 'migration.sql'), 'utf8'));
    }
    url.searchParams.set('schema', schema);
    const { PrismaClient } = require(resolve(process.env.COPILOT_PRISMA_CLIENT));
    prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    process.env.COPILOT_PROVIDER = 'mock'; process.env.COPILOT_FEEDBACK_ENABLED = 'false';
    const defaults = { rateLimits: { free: 20, premium: 100 }, dailyTokenBudget: 1000, enabledContentTypes: ['chat'], model: 'test-model', cacheTtlSeconds: 3600 };
    const managed = createManagedCopilotPolicy({ db: prisma, defaults, reservationFor: (model, feature) => model === 'test-model' && feature === 'chat' ? 100 : undefined });
    const endpoints = createManagedCopilotEndpoints(managed);
    const app = express(); app.use(express.json());
    app.use('/api/admin/copilot-config', endpoints.adminConfigRouter);
    app.use('/api/copilot', endpoints.copilotRouter);
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code }));
    const server = http.createServer(app); io = new Server(server); endpoints.initSocket(io);
    await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
    const base = `http://127.0.0.1:${server.address().port}`;
    const admin = await request(base).get('/api/admin/copilot-config').set(h.auth(1));
    assert.equal(admin.status, 200); assert.equal(admin.body.active, true);
    const chat = await request(base).post('/api/copilot/chat').set(h.auth(2)).set('Accept', 'application/json').send({ question: 'Explain loops', contextType: 'general' });
    assert.equal(chat.status, 200); assert.ok(chat.body.data.answer);
    socket = connect(`${base}/copilot`, { auth: { token: h.tokenFor(2) }, transports: ['websocket'], reconnection: false, timeout: 10000 });
    await new Promise((done, fail) => { socket.once('connect', done); socket.once('connect_error', fail); });
    const done = new Promise((finish, fail) => { socket.on('copilot:stream', event => { if (event.isComplete) finish(event); }); socket.once('copilot:error', fail); });
    const ack = await new Promise((finish, fail) => socket.timeout(10000).emit('copilot:ask', { question: 'Explain loops', contextType: 'general', sessionId: 'db-transport-test' }, (error, value) => error ? fail(error) : finish(value)));
    assert.equal(ack.ok, true); assert.equal((await done).isComplete, true);
    assert.equal((await prisma.copilotDailyBudget.findFirst()).reservedTokens, 200n);
    const changed = await request(base).patch('/api/admin/copilot-config').set(h.auth(1)).send({ ...defaults, enabledContentTypes: [] });
    assert.equal(changed.status, 200); assert.equal(changed.body.active, true);
    const denied = await request(base).post('/api/copilot/chat').set(h.auth(2)).send({ question: 'Explain loops', contextType: 'general' });
    assert.equal(denied.status, 403); assert.equal(denied.body.code, 'COPILOT_FEATURE_DISABLED');
    const deniedSocket = await new Promise((finish, fail) => socket.timeout(10000).emit('copilot:ask', { question: 'Explain loops', contextType: 'general', sessionId: 'db-transport-denied' }, (error, value) => error ? fail(error) : finish(value)));
    assert.equal(deniedSocket.ok, false); assert.equal(deniedSocket.code, 'COPILOT_FEATURE_DISABLED');
    assert.equal((await prisma.copilotDailyBudget.findFirst()).reservedTokens, 200n);
    assert.equal(await prisma.copilotConfigAudit.count(), 1);
  } finally {
    if (socket) socket.disconnect();
    if (io) await new Promise(done => io.close(done));
    if (prisma) await prisma.$disconnect();
    if (created) await pg.query(`DROP SCHEMA "${schema}" CASCADE`);
    await pg.end();
    if (oldProvider === undefined) delete process.env.COPILOT_PROVIDER; else process.env.COPILOT_PROVIDER = oldProvider;
    if (oldFeedback === undefined) delete process.env.COPILOT_FEEDBACK_ENABLED; else process.env.COPILOT_FEEDBACK_ENABLED = oldFeedback;
  }
});
