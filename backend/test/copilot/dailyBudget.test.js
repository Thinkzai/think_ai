const test = require('node:test');
const assert = require('node:assert/strict');
const { createDailyBudget } = require('../../services/copilot/dailyBudget');

test('rejects invalid budgets and reservations without a database call', async () => {
  let calls = 0;
  const budget = createDailyBudget({ $queryRaw: async () => { calls++; return []; } });
  for (const amount of [0, -1, 1.5, 1000000001]) await assert.rejects(budget.reserve(amount, 100), /Invalid token/);
  for (const limit of [0, -1, 1.5, 1000000001]) await assert.rejects(budget.reserve(1, limit), /Invalid daily/);
  assert.equal(calls, 0);
});

test('reports reservations and rejects exhausted or unavailable budgets', async () => {
  let rows = [{ reservedTokens: 30n }];
  const budget = createDailyBudget({ $queryRaw: async () => rows });
  assert.deepEqual(await budget.reserve(10, 100), { allowed: true, remaining: 70 });
  rows = [];
  assert.deepEqual(await budget.reserve(80, 100), { allowed: false, remaining: 0 });
  await assert.rejects(createDailyBudget({ $queryRaw: async () => { throw Error('offline'); } }).reserve(1, 100), /offline/);
});
