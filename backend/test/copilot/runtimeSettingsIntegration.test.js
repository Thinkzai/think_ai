const test = require('node:test');
const assert = require('node:assert/strict');
const { RateLimiter } = require('../../services/copilot/rateLimiter');
const { createForumSummaryService } = require('../../services/copilot/forumSummaryService');

test('a revised rate limit applies to existing buckets without resetting usage', () => {
  const limiter = new RateLimiter({ limit: 3, windowMs: 60000 });
  assert.equal(limiter.hit('user').allowed, true);
  assert.equal(limiter.hit('user').allowed, true);
  const denied = limiter.hit('user', 2);
  assert.equal(denied.allowed, false); assert.equal(denied.limit, 2);
  assert.equal(limiter.hit('user', 4).remaining, 1);
});
test('invalid revised rate limits are rejected without consuming quota', () => {
  const limiter = new RateLimiter({ limit: 1, windowMs: 60000 });
  assert.throws(() => limiter.hit('user', 0), /positive integer/);
  assert.equal(limiter.hit('user').allowed, true);
});
test('summary cache uses the configured duration on new writes', async () => {
  let ttl; let configuredTtl = 42;
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const cache = { get: async () => null, set: async (_key, _value, duration) => { ttl = duration; } };
  const streamChat = async function* () { yield { type: 'token', text: 'Summary' }; };
  const summarize = createForumSummaryService({ db, cache, streamChat, getCacheTtl: () => configuredTtl });
  await summarize('thread'); assert.equal(ttl, 42);
  configuredTtl = 120; await summarize('thread'); assert.equal(ttl, 120);
});
test('invalid cache duration does not result in a cache write', async () => {
  let writes = 0;
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const cache = { get: async () => null, set: async () => { writes++; } };
  const streamChat = async function* () { yield { type: 'token', text: 'Summary' }; };
  const summarize = createForumSummaryService({ db, cache, streamChat, getCacheTtl: () => 0 });
  await assert.rejects(summarize('thread'), /cache duration/); assert.equal(writes, 0);
});
