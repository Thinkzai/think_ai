const test = require('node:test');
const assert = require('node:assert/strict');
const { RateLimiter } = require('../../services/copilot/rateLimiter');
const { createRequestPolicy } = require('../../services/copilot/requestPolicy');
const { createHttpConfigGate } = require('../../services/copilot/httpConfigGate');
function gateFor(runtime) {
  const policy = createRequestPolicy({ runtime, limiter: new RateLimiter({ limit: 10, windowMs: 60000 }) });
  return createHttpConfigGate(policy, 'chat');
}
async function invoke(gate) {
  const req = { lmsUser: { id: 12, role: 'Learner' } };
  const res = { headers: {}, statusCode: 200, setHeader(key, value) { this.headers[key] = value; }, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  let nextCalled = false; let error;
  await gate(req, res, value => { nextCalled = true; error = value; });
  return { req, res, nextCalled, error };
}
const settings = () => ({ rateLimits: { free: 1, premium: 2 }, enabledContentTypes: ['chat'], model: 'test-model' });
test('allows enabled requests and applies quota before the handler', async () => {
  const gate = gateFor({ read: async () => settings() });
  const first = await invoke(gate);
  assert.equal(first.nextCalled, true); assert.equal(first.error, undefined);
  assert.equal(first.req.copilotSettings.model, 'test-model');
  assert.equal(first.res.headers['RateLimit-Limit'], '1'); assert.equal(first.res.headers['RateLimit-Remaining'], '0');
  const second = await invoke(gate);
  assert.equal(second.nextCalled, false); assert.equal(second.res.statusCode, 429);
  assert.equal(second.res.body.code, 'RATE_LIMITED'); assert.ok(Number(second.res.headers['Retry-After']) > 0);
});
test('blocks disabled features and forwards settings errors without proceeding', async () => {
  const disabled = await invoke(gateFor({ read: async () => ({ ...settings(), enabledContentTypes: [] }) }));
  assert.equal(disabled.res.statusCode, 403); assert.equal(disabled.res.body.code, 'COPILOT_FEATURE_DISABLED');
  assert.equal(disabled.nextCalled, false);
  const unavailable = await invoke(gateFor({ read: async () => { throw new Error('database unavailable'); } }));
  assert.equal(unavailable.nextCalled, true); assert.match(unavailable.error.message, /database unavailable/);
});
test('rejects invalid adapter configuration', () => {
  assert.throws(() => createHttpConfigGate({}, 'chat'), /policy/);
  assert.throws(() => createHttpConfigGate({ check() {} }, 'unknown'), /feature/);
});
test('returns a daily-budget denial without proceeding', async () => {
  const gate = createHttpConfigGate({ check: async () => ({ allowed: false, code: 'COPILOT_DAILY_BUDGET_EXCEEDED' }) }, 'chat');
  const result = await invoke(gate);
  assert.equal(result.nextCalled, false); assert.equal(result.res.statusCode, 429);
  assert.equal(result.res.body.code, 'COPILOT_DAILY_BUDGET_EXCEEDED');
});
