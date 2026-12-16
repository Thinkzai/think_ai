const test = require('node:test');
const assert = require('node:assert/strict');
const { createConfigRuntime } = require('../../services/copilot/configRuntime');
const { createConfigHandlers } = require('../../services/copilot/configHandlers');
const { createRequestPolicy } = require('../../services/copilot/requestPolicy');
const { RateLimiter } = require('../../services/copilot/rateLimiter');

test('saved feature restrictions propagate to local and other process policies', async () => {
  let now = 0;
  let stored = { rateLimits: { free: 20, premium: 100 }, dailyTokenBudget: 100000, enabledContentTypes: ['chat', 'hint'], model: 'test-model', cacheTtlSeconds: 3600 };
  const store = { read: async () => structuredClone(stored), save: async (_actor, value) => { stored = structuredClone(value); return stored; } };
  const first = createConfigRuntime({ store, defaults: stored, now: () => now });
  const second = createConfigRuntime({ store, defaults: stored, now: () => now });
  const firstPolicy = createRequestPolicy({ runtime: first, limiter: new RateLimiter({ limit: 100, windowMs: 60000 }) });
  const secondPolicy = createRequestPolicy({ runtime: second, limiter: new RateLimiter({ limit: 100, windowMs: 60000 }) });
  const user = { id: 12, role: 'Learner' };
  assert.equal((await firstPolicy.check(user, 'hint')).allowed, true);
  assert.equal((await secondPolicy.check(user, 'hint')).allowed, true);
  let response;
  await createConfigHandlers(store, first).patch({ lmsUser: { id: 7 }, body: { ...stored, enabledContentTypes: ['chat'] } }, { json: value => { response = value; } }, assert.fail);
  assert.equal(response.active, false);
  assert.equal((await firstPolicy.check(user, 'hint')).code, 'COPILOT_FEATURE_DISABLED');
  assert.equal((await secondPolicy.check(user, 'hint')).allowed, true);
  now = 30000;
  assert.equal((await secondPolicy.check(user, 'hint')).code, 'COPILOT_FEATURE_DISABLED');
});
