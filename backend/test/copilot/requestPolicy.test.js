const test = require('node:test');
const assert = require('node:assert/strict');
const { RateLimiter } = require('../../services/copilot/rateLimiter');
const { createRequestPolicy } = require('../../services/copilot/requestPolicy');

const settings = () => ({ rateLimits: { free: 2, premium: 3 }, enabledContentTypes: ['chat', 'hint'] });
const learner = { id: 12, role: 'Learner' };

test('shared quota applies across features and changes do not reset usage', async () => {
  const current = settings();
  const policy = createRequestPolicy({ runtime: { read: async () => current }, limiter: new RateLimiter({ limit: 100, windowMs: 60000 }) });
  assert.equal((await policy.check(learner, 'chat')).allowed, true);
  assert.equal((await policy.check(learner, 'hint')).allowed, true);
  assert.equal((await policy.check(learner, 'chat')).code, 'RATE_LIMITED');
  current.rateLimits.free = 3;
  assert.equal((await policy.check(learner, 'chat')).allowed, true);
  assert.equal((await policy.check(learner, 'chat')).code, 'RATE_LIMITED');
});

test('disabled features do not consume quota and enabled settings are returned', async () => {
  const current = settings();
  const policy = createRequestPolicy({ runtime: { read: async () => current }, limiter: new RateLimiter({ limit: 10, windowMs: 60000 }) });
  assert.equal((await policy.check(learner, 'generate')).code, 'COPILOT_FEATURE_DISABLED');
  const result = await policy.check(learner, 'chat');
  assert.equal(result.rateLimit.remaining, 1);
  assert.equal(result.settings, current);
});

test('premium users have their configured limit and independent quotas', async () => {
  const policy = createRequestPolicy({ runtime: { read: async () => settings() }, limiter: new RateLimiter({ limit: 10, windowMs: 60000 }) });
  const admin = { id: 5, role: 'Admin' };
  for (let i = 0; i < 3; i++) assert.equal((await policy.check(admin, 'chat')).allowed, true);
  assert.equal((await policy.check(admin, 'chat')).allowed, false);
  assert.equal((await policy.check(learner, 'chat')).allowed, true);
});

test('unavailable configuration and invalid requests fail before consuming quota', async () => {
  let hits = 0;
  const policy = createRequestPolicy({ runtime: { read: async () => { throw new Error('database unavailable'); } }, limiter: { hit: () => { hits++; } } });
  await assert.rejects(policy.check(learner, 'chat'), /database unavailable/);
  await assert.rejects(policy.check(learner, 'unknown'), /valid user/);
  await assert.rejects(policy.check({ id: 0 }, 'chat'), /valid user/);
  assert.equal(hits, 0);
});
