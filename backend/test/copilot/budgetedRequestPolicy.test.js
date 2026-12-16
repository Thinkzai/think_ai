const test = require('node:test');
const assert = require('node:assert/strict');
const { createBudgetedRequestPolicy } = require('../../services/copilot/budgetedRequestPolicy');
const user = { id: 1 };
const allowed = { allowed: true, settings: { model: 'test-model', dailyTokenBudget: 1000 } };

test('reserves the verified bound with the configured budget', async () => {
  let args;
  const policy = createBudgetedRequestPolicy({ policy: { check: async () => allowed }, budget: { reserve: async (...value) => { args = value; return { allowed: true }; } }, reservationFor: (model, feature) => { assert.equal(model, 'test-model'); assert.equal(feature, 'chat'); return 200; } });
  assert.equal((await policy.check(user, 'chat')).reservedTokens, 200);
  assert.deepEqual(args, [200, 1000]);
});
test('does not reserve for disabled or rate-limited requests', async () => {
  let reservations = 0;
  const denied = { allowed: false, code: 'RATE_LIMITED' };
  const policy = createBudgetedRequestPolicy({ policy: { check: async () => denied }, budget: { reserve: async () => { reservations++; } }, reservationFor: () => 200 });
  assert.equal(await policy.check(user, 'chat'), denied); assert.equal(reservations, 0);
});
test('denies an exhausted budget and fails closed on missing bounds or database errors', async () => {
  const make = (reservationFor, reserve) => createBudgetedRequestPolicy({ policy: { check: async () => allowed }, budget: { reserve }, reservationFor });
  assert.equal((await make(() => 200, async () => ({ allowed: false })).check(user, 'chat')).code, 'COPILOT_DAILY_BUDGET_EXCEEDED');
  let calls = 0;
  await assert.rejects(make(() => undefined, async () => { calls++; }).check(user, 'chat'), /reservation is unavailable/);
  assert.equal(calls, 0);
  await assert.rejects(make(() => 200, async () => { throw new Error('offline'); }).check(user, 'chat'), /offline/);
});
test('requires explicit policy, budget and bounds provider', () => {
  assert.throws(() => createBudgetedRequestPolicy({}), /required/);
});
