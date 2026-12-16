'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifySummaryCache } = require('../../scripts/verify-forum-summary-redis');
test('checks cache behavior and removes only its own key', async () => {
  const values = new Map([['unrelated', 'keep']]); let ttl; let written;
  const client = { get: async key => values.get(key) ?? null, set: async (key, value, options) => { written = key; ttl = options.EX; values.set(key, value); }, ttl: async () => ttl, del: async key => values.delete(key) };
  assert.deepEqual(await verifySummaryCache(client, { wait: async () => values.delete(written) }), { hit: true, ttl: true, expiry: true });
  assert.deepEqual([...values], [['unrelated', 'keep']]);
});
test('fails if the entry does not expire and still cleans up', async () => {
  const values = new Map();
  const client = { get: async key => values.get(key) ?? null, set: async (key, value) => values.set(key, value), ttl: async () => 2, del: async key => values.delete(key) };
  await assert.rejects(verifySummaryCache(client, { wait: async () => {} }), /expiry check failed/);
  assert.equal(values.size, 0);
});
