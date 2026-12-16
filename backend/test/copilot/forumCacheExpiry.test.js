const test = require('node:test');
const assert = require('node:assert/strict');
const { createForumCache } = require('../../src/services/forum/perf/forumRedisCache');

test('memory fallback honours per-entry seconds and expires at the boundary', async () => {
  const originalNow = Date.now; let clock = 1000; Date.now = () => clock;
  try {
    const cache = createForumCache({ ttlMs: 3600000 });
    assert.equal(cache.mode, 'memory');
    await cache.set('summary', 'result', 2);
    clock = 2999; assert.equal(await cache.get('summary'), 'result');
    clock = 3000; assert.equal(await cache.get('summary'), null);
  } finally { Date.now = originalNow; }
});
test('default memory cache duration remains in milliseconds', async () => {
  const originalNow = Date.now; let clock = 1000; Date.now = () => clock;
  try {
    const cache = createForumCache({ ttlMs: 5000 });
    assert.equal(cache.mode, 'memory');
    await cache.set('summary', 'result');
    clock = 5999; assert.equal(await cache.get('summary'), 'result');
    clock = 6000; assert.equal(await cache.get('summary'), null);
  } finally { Date.now = originalNow; }
});
