const test = require('node:test');
const assert = require('node:assert/strict');
const { createDatabaseRateLimiter } = require('../../services/copilot/databaseRateLimiter');

test('validates user keys and limits before touching the database', async () => {
  let calls = 0;
  const limiter = createDatabaseRateLimiter({ $queryRaw: async () => { calls++; return []; } });
  for (const key of ['user:0', 'user:-1', 'user:1;DROP', 'user:2147483648']) await assert.rejects(limiter.hit(key, 1), /Invalid user/);
  for (const limit of [0, 10001, 1.5]) await assert.rejects(limiter.hit('user:1', limit), /Invalid rate/);
  assert.equal(calls, 0);
});

test('returns quota results and fails closed on database errors', async () => {
  let result = [{ count: 2 }];
  const limiter = createDatabaseRateLimiter({ $queryRaw: async () => result });
  assert.deepEqual(await limiter.hit('user:1', 3), { allowed: true, remaining: 1, retryAfterMs: 0, limit: 3 });
  result = [];
  assert.deepEqual(await limiter.hit('user:1', 3), { allowed: false, remaining: 0, retryAfterMs: 60000, limit: 3 });
  const unavailable = createDatabaseRateLimiter({ $queryRaw: async () => { throw new Error('offline'); } });
  await assert.rejects(unavailable.hit('user:1', 3), /offline/);
});
