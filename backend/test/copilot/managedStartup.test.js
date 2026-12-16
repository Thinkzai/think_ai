const test = require('node:test');
const assert = require('node:assert/strict');
// The startup unit test injects its own database; prevent eager Prisma
// connection side effects when merged routes import the default database.
const databasePath = require.resolve('../../config/database');
require.cache[databasePath] = { id: databasePath, filename: databasePath, loaded: true, exports: {} };
const { createManagedStartup } = require('../../services/copilot/managedStartup');
const defaults = { rateLimits: { free: 2, premium: 3 }, dailyTokenBudget: 1000, enabledContentTypes: ['chat', 'hint'], model: 'model-a', cacheTtlSeconds: 3600 };
const env = () => ({ COPILOT_MANAGED_ENABLED: 'true', COPILOT_MANAGED_DEFAULTS: JSON.stringify(defaults), COPILOT_MANAGED_BOUNDS: JSON.stringify({ 'model-a': { chat: 100, hint: 200 } }) });

test('managed configuration is disabled by default without creating dependencies', () => {
  assert.equal(createManagedStartup({ env: {}, build: () => { throw Error('should not run'); } }), null);
  assert.equal(createManagedStartup({ env: { COPILOT_MANAGED_ENABLED: 'false' } }), null);
  assert.throws(() => createManagedStartup({ env: { COPILOT_MANAGED_ENABLED: 'yes' } }), /true or false/);
});
test('explicit configuration forwards only approved model and feature bounds', () => {
  const db = {}; let supplied;
  const result = createManagedStartup({ env: env(), db, build: value => { supplied = value; return 'ready'; } });
  assert.equal(result, 'ready'); assert.equal(supplied.db, db);
  assert.deepEqual(supplied.defaults, defaults);
  assert.equal(supplied.reservationFor('model-a', 'chat'), 100);
  assert.equal(supplied.reservationFor('model-a', 'generate'), undefined);
  assert.equal(supplied.reservationFor('unknown', 'chat'), undefined);
  assert.equal(supplied.reservationFor('__proto__', 'chat'), undefined);
});
test('missing, invalid or incomplete configuration fails closed', () => {
  assert.throws(() => createManagedStartup({ env: { COPILOT_MANAGED_ENABLED: 'true' } }), /valid JSON/);
  assert.throws(() => createManagedStartup({ env: { ...env(), COPILOT_MANAGED_DEFAULTS: '{}' } }), /invalid/);
  assert.throws(() => createManagedStartup({ env: { ...env(), COPILOT_MANAGED_BOUNDS: '[]' } }), /invalid/);
  assert.throws(() => createManagedStartup({ env: { ...env(), COPILOT_MANAGED_BOUNDS: JSON.stringify({ 'model-a': { chat: 100 } }) } }), /every enabled/);
  assert.throws(() => createManagedStartup({ env: { ...env(), COPILOT_MANAGED_BOUNDS: JSON.stringify({ 'model-a': { chat: 0, hint: 100 } }) } }), /invalid/);
  assert.throws(() => createManagedStartup({ env: { ...env(), COPILOT_MANAGED_BOUNDS: JSON.stringify({ 'model-a': { chat: 100, hint: 100, unknown: 3 } }) } }), /invalid/);
});
test('explicit test configuration creates all three managed endpoints', () => {
  const endpoints = createManagedStartup({ env: env(), db: {} });
  assert.equal(typeof endpoints.copilotRouter, 'function');
  assert.equal(typeof endpoints.adminConfigRouter, 'function');
  assert.equal(typeof endpoints.initSocket, 'function');
});
