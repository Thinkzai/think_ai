const test = require('node:test');
const assert = require('node:assert/strict');
const { createConfigRuntime } = require('../../services/copilot/configRuntime');
const defaults = () => ({ rateLimits: { free: 20, premium: 100 }, dailyTokenBudget: 100000, enabledContentTypes: ['chat'], model: 'model-a', cacheTtlSeconds: 3600 });

test('uses defaults when no stored settings exist', async () => {
  const runtime = createConfigRuntime({ store: { read: async () => null }, defaults: defaults() });
  assert.deepEqual(await runtime.read(), defaults());
});
test('refreshes changed settings at the configured interval', async () => {
  let clock = 0; let value = defaults(); let calls = 0;
  const runtime = createConfigRuntime({ store: { read: async () => { calls++; return value; } }, defaults: defaults(), now: () => clock, refreshMs: 30000 });
  assert.equal((await runtime.read()).model, 'model-a');
  value = { ...value, model: 'model-b' }; clock = 29999;
  assert.equal((await runtime.read()).model, 'model-a');
  clock = 30000; assert.equal((await runtime.read()).model, 'model-b'); assert.equal(calls, 2);
});
test('coalesces concurrent reads and returns independent copies', async () => {
  let calls = 0;
  const runtime = createConfigRuntime({ store: { read: async () => { calls++; await Promise.resolve(); return defaults(); } }, defaults: defaults() });
  const [a, b] = await Promise.all([runtime.read(), runtime.read()]);
  a.rateLimits.free = 1; assert.equal(b.rateLimits.free, 20); assert.equal(calls, 1);
});
test('invalid stored configuration is rejected rather than used', async () => {
  const runtime = createConfigRuntime({ store: { read: async () => ({}) }, defaults: defaults() });
  await assert.rejects(runtime.read(), /configuration is invalid/);
});
test('read failure after expiry does not serve stale restrictions and can retry', async () => {
  let clock = 0; let fail = false;
  const runtime = createConfigRuntime({ store: { read: async () => { if (fail) throw new Error('offline'); return defaults(); } }, defaults: defaults(), now: () => clock, refreshMs: 1000 });
  await runtime.read(); clock = 1000; fail = true;
  await assert.rejects(runtime.read(), /offline/); fail = false;
  assert.equal((await runtime.read()).model, 'model-a');
});
test('invalidation forces an immediate reload', async () => {
  let calls = 0;
  const runtime = createConfigRuntime({ store: { read: async () => { calls++; return defaults(); } }, defaults: defaults() });
  await runtime.read(); runtime.invalidate(); await runtime.read(); assert.equal(calls, 2);
});
test('invalidation during a read is not lost', async () => {
  let release; let calls = 0;
  const runtime = createConfigRuntime({ store: { read: async () => { calls++; if (calls === 1) await new Promise(resolve => { release = resolve; }); return defaults(); } }, defaults: defaults() });
  const pending = runtime.read(); runtime.invalidate(); release();
  await pending; await runtime.read(); assert.equal(calls, 2);
});
test('all callers receive updated settings when a read overlaps invalidation', async () => {
  let release; let calls = 0; let value = defaults();
  const store = { read: async () => {
    calls++;
    const snapshot = structuredClone(value);
    if (calls === 1) await new Promise(resolve => { release = resolve; });
    return snapshot;
  } };
  const runtime = createConfigRuntime({ store, defaults: defaults() });
  const beforeSave = runtime.read();
  value = { ...value, enabledContentTypes: [] };
  runtime.invalidate();
  const afterSave = runtime.read();
  release();
  const results = await Promise.all([beforeSave, afterSave]);
  assert.deepEqual(results.map(result => result.enabledContentTypes), [[], []]);
  assert.equal(calls, 2);
});
test('callers retry when an invalidated in-flight read fails', async () => {
  let rejectOld; let calls = 0;
  const runtime = createConfigRuntime({ defaults: defaults(), store: { read: async () => {
    calls++;
    if (calls === 1) return new Promise((_, reject) => { rejectOld = reject; });
    return { ...defaults(), enabledContentTypes: [] };
  } } });
  const beforeSave = runtime.read();
  runtime.invalidate();
  const afterSave = runtime.read();
  rejectOld(new Error('superseded read failed'));
  const results = await Promise.all([beforeSave, afterSave]);
  assert.deepEqual(results.map(result => result.enabledContentTypes), [[], []]);
  assert.equal(calls, 2);
});
test('invalid refresh periods and defaults are rejected', () => {
  assert.throws(() => createConfigRuntime({ store: {}, defaults: defaults(), refreshMs: 60001 }), /refresh/);
  assert.throws(() => createConfigRuntime({ store: {}, defaults: {} }), /default/);
});
