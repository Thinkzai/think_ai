const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const service = require('./src/live/liveService');
const initLiveSocket = require('./src/live/liveSocket');

test('poll socket uses authenticated role and ignores a forged client identity', async () => {
  const previousSecret = process.env.ACCESS_TOKEN_SECRET;
  const originalCreate = service.createPoll;
  process.env.ACCESS_TOKEN_SECRET = 'local-studio-socket-test-secret';
  let authenticate, connect, handler, createdBy;
  const emitted = [];
  const namespace = { use(fn) { authenticate = fn; }, on(_name, fn) { connect = fn; }, to() { return { emit() {} }; } };
  initLiveSocket({ of: () => namespace });
  service.createPoll = async (_id, user) => { createdBy = user; return { id: 1 }; };
  async function socketFor(role) {
    const token = jwt.sign({ id: 2, role }, process.env.ACCESS_TOKEN_SECRET, { algorithm: 'HS256' });
    const socket = { handshake: { auth: { token }, headers: {} }, on(name, fn) { if (name === 'poll:create') handler = fn; }, emit(name, payload) { emitted.push({ name, payload }); } };
    await new Promise((resolve, reject) => authenticate(socket, (error) => error ? reject(error) : resolve()));
    connect(socket);
    return handler;
  }
  try {
    const learner = await socketFor('Learner');
    await learner({ sessionId: 's1', user: { id: 'forged', role: 'Admin' }, poll: {} });
    assert.equal(createdBy, undefined);
    assert.equal(emitted[0].name, 'poll:error');
    const instructor = await socketFor('Instructor');
    await instructor({ sessionId: 's1', user: { id: 'forged', role: 'Admin' }, poll: {} });
    assert.equal(createdBy.id, '2');
    assert.equal(createdBy.role, 'Instructor');
  } finally {
    service.createPoll = originalCreate;
    if (previousSecret === undefined) delete process.env.ACCESS_TOKEN_SECRET;
    else process.env.ACCESS_TOKEN_SECRET = previousSecret;
  }
});
