const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

process.env.ACCESS_TOKEN_SECRET ||= 'notification-socket-test-secret';
process.env.ALLOW_DB_OFFLINE = 'true';
process.env.DATABASE_URL ||= 'postgresql://test:test@127.0.0.1:1/test?connect_timeout=1';
const prisma = require('./config/database');
const { TOKEN_ALGORITHM, getTokenSecret } = require('./config/authConfig');
const { initNotificationSocket, pushNotification } = require('./sockets/notifications');

test('notification sockets authenticate the account and deliver only to its room', async () => {
  const oldFind = prisma.user.findUnique;
  prisma.user.findUnique = async ({ where }) => where.id === 7 ? { id: 7, status: 'ACTIVE' } : null;
  try {
    let middleware;
    let onConnection;
    const delivered = [];
    const ns = {
      use(fn) { middleware = fn; },
      on(event, fn) { if (event === 'connection') onConnection = fn; },
      to(room) { return { emit(event, payload) { delivered.push({ room, event, payload }); } }; },
    };
    initNotificationSocket({ of(name) { assert.equal(name, '/notifications'); return ns; } });
    const token = jwt.sign({ id: 7 }, getTokenSecret(), { algorithm: TOKEN_ALGORITHM });
    const joined = [];
    const socket = { handshake: { auth: { token } }, data: {}, join: (room) => joined.push(room) };
    const error = await new Promise((resolve) => middleware(socket, resolve));
    assert.equal(error, undefined);
    onConnection(socket);
    assert.deepEqual(joined, ['user:7']);
    pushNotification(7, { id: 42, message: 'New reply' });
    assert.deepEqual(delivered, [{ room: 'user:7', event: 'notification:new', payload: { id: 42, message: 'New reply' } }]);
    const invalid = { handshake: { auth: { token: 'invalid' } }, data: {} };
    const invalidError = await new Promise((resolve) => middleware(invalid, resolve));
    assert.ok(invalidError instanceof Error);
  } finally {
    prisma.user.findUnique = oldFind;
  }
});

test('an authenticated forum socket cannot switch into another user room', async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousStorage = process.env.COMMUNITY_STORAGE;
  process.env.NODE_ENV = 'test';
  process.env.COMMUNITY_STORAGE = 'memory';
  try {
    let middleware; let connected;
    const ns = { use(fn) { middleware = fn; }, on(event, fn) { if (event === 'connection') connected = fn; } };
    require('./src/websocket/forumSocket').initForumSocket({ of() { return ns; } });
    const handlers = {}; const joined = []; const left = [];
    const socket = {
      handshake: { auth: { token: jwt.sign({ id: 7, role: 'Learner' }, getTokenSecret(), { algorithm: TOKEN_ALGORITHM }) } },
      data: {}, rooms: new Set(['user:7']), join: (room) => joined.push(room), leave: (room) => left.push(room),
      emit() {}, on(event, handler) { handlers[event] = handler; },
    };
    const error = await new Promise((resolve) => middleware(socket, resolve));
    assert.equal(error, undefined);
    connected(socket);
    handlers['user:join']('8');
    assert.deepEqual(joined, ['user:7']);
    assert.deepEqual(left, []);
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = previousNodeEnv;
    if (previousStorage === undefined) delete process.env.COMMUNITY_STORAGE; else process.env.COMMUNITY_STORAGE = previousStorage;
  }
});

test('real Socket.IO connections receive only their own notifications', async () => {
  const http = require('node:http');
  const { once } = require('node:events');
  const { Server } = require('socket.io');
  const { io: connect } = require('socket.io-client');
  const oldFind = prisma.user.findUnique;
  const oldPreferences = prisma.userNotificationPreference.findUnique;
  const oldCreate = prisma.userNotification.create;
  prisma.user.findUnique = async ({ where }) => [7, 8].includes(where.id) ? { id: where.id, status: 'ACTIVE' } : null;
  prisma.userNotificationPreference.findUnique = async () => null;
  prisma.userNotification.create = async ({ data }) => ({ id: 42, ...data, createdAt: new Date(), readAt: null });
  const server = http.createServer();
  const io = new Server(server);
  let first; let second;
  try {
    initNotificationSocket(io);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}/notifications`;
    const token = (id) => jwt.sign({ id }, getTokenSecret(), { algorithm: TOKEN_ALGORITHM });
    first = connect(origin, { auth: { token: token(7) }, transports: ['websocket'] });
    second = connect(origin, { auth: { token: token(8) }, transports: ['websocket'] });
    await Promise.all([once(first, 'connect'), once(second, 'connect')]);
    let wrongRecipient = false;
    second.on('notification:new', () => { wrongRecipient = true; });
    const incoming = once(first, 'notification:new');
    const notifications = require('./services/notificationApiService');
    await notifications.notify(7, { title: 'Update', message: 'Private update' });
    const [payload] = await incoming;
    assert.equal(payload.message, 'Private update');
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(wrongRecipient, false);
  } finally {
    first?.disconnect(); second?.disconnect();
    await new Promise((resolve) => io.close(resolve));
    prisma.user.findUnique = oldFind;
    prisma.userNotificationPreference.findUnique = oldPreferences;
    prisma.userNotification.create = oldCreate;
  }
});
