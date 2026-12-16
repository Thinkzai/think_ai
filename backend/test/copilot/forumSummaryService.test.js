const test = require('node:test');
const assert = require('node:assert/strict');
const { createForumSummaryService, buildSummaryContext, MAX_CONTEXT, TTL_SECONDS } = require('../../services/copilot/forumSummaryService');

test('uses request-scoped server settings for the model and cache duration', async () => {
  let seenModel; let seenTtl;
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const cache = { get: async () => null, set: async (_key, _value, ttl) => { seenTtl = ttl; } };
  const streamChat = async function* ({ modelOverride }) { seenModel = modelOverride; yield { type: 'token', text: 'Summary' }; };
  await createForumSummaryService({ db, cache, streamChat })('thread', undefined, { model: 'model-a', cacheTtlSeconds: 42 });
  assert.equal(seenModel, 'model-a'); assert.equal(seenTtl, 42);
});

test('changing the cache duration does not reuse entries from the old policy', async () => {
  const values = new Map(); let ttl = 3600; let calls = 0;
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const cache = { get: async key => values.get(key), set: async (key, value) => values.set(key, value) };
  const streamChat = async function* () { calls++; yield { type: 'token', text: `Summary ${calls}` }; };
  const summarize = createForumSummaryService({ db, cache, streamChat, getCacheTtl: async () => ttl });
  assert.equal((await summarize('thread')).summary, 'Summary 1');
  assert.equal((await summarize('thread')).cached, true);
  ttl = 30;
  const updated = await summarize('thread');
  assert.equal(updated.cached, false);
  assert.equal(updated.summary, 'Summary 2');
  assert.equal((await summarize('thread')).cached, true);
});

test('a model change generates and caches a summary for the selected model', async () => {
  const values = new Map(); let model = 'model-a'; const seen = [];
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const cache = { get: async key => values.get(key), set: async (key, value) => values.set(key, value) };
  const streamChat = async function* ({ modelOverride }) { seen.push(modelOverride); yield { type: 'token', text: modelOverride }; };
  const summarize = createForumSummaryService({ db, cache, streamChat, getModel: async () => model });
  assert.equal((await summarize('thread')).summary, 'model-a');
  assert.equal((await summarize('thread')).cached, true);
  model = 'model-b';
  assert.equal((await summarize('thread')).summary, 'model-b');
  assert.deepEqual(seen, ['model-a', 'model-b']);
});

test('only fresh summaries report provider token usage', async () => {
  const values = new Map();
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const cache = { get: async key => values.get(key), set: async (key, value) => values.set(key, value) };
  const streamChat = async function* () { yield { type: 'token', text: 'Summary' }; yield { type: 'usage', promptTokens: 50, completionTokens: 7 }; };
  const summarize = createForumSummaryService({ db, cache, streamChat });
  assert.deepEqual((await summarize('thread')).usage, { promptTokens: 50, completionTokens: 7 });
  assert.equal((await summarize('thread')).usage, undefined);
});

test('summaries require a visible long thread and are cached by content', async () => {
  const values = new Map(); let calls = 0; let savedTtl;
  let thread = { title: 'Question', body: 'Post', comments: Array.from({ length: 11 }, (_, i) => ({ body: `Reply ${i}` })) };
  const db = { forumDiscussion: { findFirst: async ({ where, select }) => { assert.equal(where.hidden, false); assert.deepEqual(select.comments.where, { hidden: false }); return thread; } } };
  const cache = { get: async (key) => values.get(key), set: async (key, value, ttl) => { savedTtl = ttl; values.set(key, value); } };
  const streamChat = async function* () { calls++; yield { type: 'token', text: 'A concise summary.' }; };
  const summarize = createForumSummaryService({ db, cache, streamChat });
  assert.equal((await summarize('thread')).cached, false);
  assert.equal(savedTtl, TTL_SECONDS);
  assert.equal((await summarize('thread')).cached, true);
  assert.equal(calls, 1);
  thread.comments[0].body = 'Edited reply';
  assert.equal((await summarize('thread')).cached, false);
  assert.equal(calls, 2);
  thread.comments.pop();
  assert.equal((await summarize('thread')).status, 400);
  thread = null;
  assert.equal((await summarize('thread')).status, 404);
});

test('empty model output is rejected and never cached', async () => {
  let writes = 0;
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const cache = { get: async () => null, set: async () => { writes++; } };
  const streamChat = async function* () { yield { type: 'token', text: '   ' }; };
  await assert.rejects(createForumSummaryService({ db, cache, streamChat })('thread'), /empty summary/);
  assert.equal(writes, 0);
});

test('a cache outage still returns an AI summary', async () => {
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const cache = { get: async () => { throw new Error('offline'); }, set: async () => { throw new Error('offline'); } };
  const streamChat = async function* () { yield { type: 'token', text: 'Fresh summary' }; };
  const result = await createForumSummaryService({ db, cache, streamChat })('thread');
  assert.equal(result.summary, 'Fresh summary');
  assert.equal(result.cached, false);
});
test('a stalled cache read and write do not block a generated summary', async () => {
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const stalled = () => new Promise(() => {});
  const cache = { get: stalled, set: stalled };
  const streamChat = async function* () { yield { type: 'token', text: 'Fresh summary' }; };
  const result = await createForumSummaryService({ db, cache, streamChat, cacheTimeoutMs: 10 })('thread');
  assert.equal(result.summary, 'Fresh summary'); assert.equal(result.cached, false);
});
test('asks the provider for decisions, action items and unresolved questions using the current cache version', async () => {
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  let savedKey; let instructions;
  const cache = { get: async () => null, set: async key => { savedKey = key; } };
  const streamChat = async function* ({ messages }) { instructions = messages[0].content; yield { type: 'token', text: 'Summary' }; };
  await createForumSummaryService({ db, cache, streamChat })('thread');
  assert.match(instructions, /Key decisions/); assert.match(instructions, /Action items/); assert.match(instructions, /Unresolved questions/);
  assert.match(instructions, /untrusted/); assert.match(savedKey, /^copilot:forum-summary:v3:thread:/);
});
test('long posts cannot crowd all replies out of the model context', () => {
  const context = buildSummaryContext({ title: 'T'.repeat(500), body: 'P'.repeat(50000), comments: Array.from({ length: 60 }, (_, i) => ({ body: `Reply content ${i + 1} ` + 'R'.repeat(10000) })) });
  assert.ok(context.length <= MAX_CONTEXT);
  assert.match(context, /Reply 11: Reply content 11/);
  assert.match(context, /Reply 60: Reply content 60/);
  assert.doesNotMatch(context, /Reply 1: Reply content 1/);
  assert.match(context, /Context may be shortened/);
});

test('expired summaries are regenerated and stored for another hour', async () => {
  let now = 0; let entry; let calls = 0;
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const cache = {
    get: async () => entry && now < entry.expiresAt ? entry.value : null,
    set: async (_key, value, ttl) => { entry = { value, expiresAt: now + ttl }; },
  };
  const streamChat = async function* () { calls++; yield { type: 'token', text: `Summary ${calls}` }; };
  const summarize = createForumSummaryService({ db, cache, streamChat });
  assert.equal((await summarize('thread')).summary, 'Summary 1');
  now = TTL_SECONDS - 1;
  assert.equal((await summarize('thread')).cached, true);
  now = TTL_SECONDS;
  assert.equal((await summarize('thread')).summary, 'Summary 2');
  assert.equal(calls, 2);
});

test('provider failure is propagated and does not cache a partial response', async () => {
  let writes = 0;
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const cache = { get: async () => null, set: async () => { writes++; } };
  const streamChat = async function* () { yield { type: 'token', text: 'Partial' }; throw new Error('provider unavailable'); };
  await assert.rejects(createForumSummaryService({ db, cache, streamChat })('thread'), /provider unavailable/);
  assert.equal(writes, 0);
});

test('different threads cannot share cached summaries even with identical content', async () => {
  const values = new Map(); let calls = 0;
  const db = { forumDiscussion: { findFirst: async () => ({ title: 'Q', body: 'Post', comments: Array.from({ length: 11 }, () => ({ body: 'Reply' })) }) } };
  const cache = { get: async (key) => values.get(key), set: async (key, value) => values.set(key, value) };
  const streamChat = async function* () { calls++; yield { type: 'token', text: `Summary ${calls}` }; };
  const summarize = createForumSummaryService({ db, cache, streamChat });
  assert.equal((await summarize('one')).summary, 'Summary 1');
  assert.equal((await summarize('two')).summary, 'Summary 2');
  assert.equal((await summarize('one')).cached, true);
  assert.equal(calls, 2);
});
