const test = require('node:test');
const assert = require('node:assert/strict');
const dbPath = require.resolve('../../config/database');
let create;
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { copilotInteraction: { create: (...args) => create(...args) } } };
process.env.COPILOT_ANALYTICS_HASH_KEY = 'rt12-local-test-key';
const { trackInteraction } = require('../../services/copilot/interactionAnalytics');

test('returns the response ID only after its interaction is saved', async () => {
  let finish;
  create = () => new Promise(resolve => { finish = resolve; });
  let settled = false;
  const pending = trackInteraction({ userId: 1, question: 'Explain', kind: 'chat' }).then(value => { settled = true; return value; });
  await Promise.resolve();
  assert.equal(settled, false);
  finish({});
  assert.match(await pending, /^[0-9a-f-]{36}$/);
});

test('does not expose a feedback ID when persistence fails', async () => {
  create = async () => { throw Object.assign(new Error('unavailable'), { code: 'DB_UNAVAILABLE' }); };
  assert.equal(await trackInteraction({ userId: 1, question: 'Explain', kind: 'chat' }), null);
});
