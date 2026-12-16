'use strict';
const { randomUUID } = require('node:crypto');
const { createForumSummaryService } = require('../services/copilot/forumSummaryService');
// Uses a random fixture key. The model and database are simulated.
async function verifySummaryCache(client, { wait = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const threadId = `redis-smoke-${randomUUID()}`; const keys = new Set();
  const cache = {
    get: async key => { const value = await client.get(key); return value === null ? null : JSON.parse(value); },
    set: async (key, value, ttl) => { keys.add(key); await client.set(key, JSON.stringify(value), { EX: ttl }); },
  };
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Redis smoke test', body: 'Fixture', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  let calls = 0;
  const streamChat = async function* () { calls += 1; yield { type: 'token', text: `Fixture summary ${calls}` }; };
  const summarize = createForumSummaryService({ db, cache, streamChat, cacheTimeoutMs: 3000 });
  const settings = { cacheTtlSeconds: 2 };
  try {
    const first = await summarize(threadId, undefined, settings); const second = await summarize(threadId, undefined, settings);
    if (first.cached || !second.cached || calls !== 1 || second.summary !== first.summary) throw new Error('Cache hit check failed');
    const ttl = await client.ttl([...keys][0]);
    if (ttl < 1 || ttl > 2) throw new Error('Cache TTL check failed');
    await wait(2500);
    const third = await summarize(threadId, undefined, settings);
    if (third.cached || calls !== 2) throw new Error('Cache expiry check failed');
    return { hit: true, ttl: true, expiry: true };
  } finally { for (const key of keys) await client.del(key); }
}
async function main() {
  if (!process.env.REDIS_URL) throw new Error('Missing Redis URL');
  const { createClient } = require('redis');
  const client = createClient({ url: process.env.REDIS_URL, disableOfflineQueue: true, socket: { connectTimeout: 5000, reconnectStrategy: false } });
  client.on('error', () => {});
  try { await client.connect(); await verifySummaryCache(client); console.log('PASS: forum summary cache miss, hit, TTL and expiry (fixture model).'); }
  finally { if (client.isOpen) await client.quit(); }
}
if (require.main === module) main().catch(() => { console.error('Redis summary cache verification failed. Check connectivity and configuration.'); process.exitCode = 1; });
module.exports = { verifySummaryCache };
