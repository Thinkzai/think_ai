const test = require('node:test');
const assert = require('node:assert/strict');
const { createManagedCopilotPolicy } = require('../../services/copilot/managedCopilotPolicy');

test('one shared policy applies saved settings to HTTP and socket callers', async () => {
  const defaults = { rateLimits: { free: 2, premium: 3 }, dailyTokenBudget: 1000, enabledContentTypes: ['chat'], model: 'test-model', cacheTtlSeconds: 3600 };
  let saved = null; let requests = 0; let tokens = 0; const audits = [];
  const config = { findUnique: async () => saved, upsert: async ({ create, update }) => (saved = { id: 1, settings: saved ? update.settings : create.settings }) };
  const db = {
    copilotConfig: config,
    $transaction: async fn => fn({ copilotConfig: config, copilotConfigAudit: { create: async ({ data }) => audits.push(data) } }),
    $queryRaw: async (parts, ...values) => {
      const sql = parts.join('?');
      if (sql.includes('CopilotRateBucket')) { requests++; return [{ count: requests }]; }
      if (sql.includes('CopilotDailyBudget')) { tokens += values[0]; return [{ reservedTokens: BigInt(tokens) }]; }
      throw new Error('Unexpected query');
    },
  };
  const managed = createManagedCopilotPolicy({ db, defaults, reservationFor: (model, feature) => model === 'test-model' && feature === 'chat' ? 100 : undefined });
  const req = { lmsUser: { id: 12, role: 'Learner' } };
  const res = { setHeader() {}, json(value) { this.body = value; return this; } };
  let proceeded = false;
  await managed.httpGate('chat')(req, res, error => { if (error) throw error; proceeded = true; });
  assert.equal(proceeded, true); assert.equal(req.copilotSettings.model, 'test-model');
  assert.equal((await managed.policy.check(req.lmsUser, 'chat')).allowed, true);
  assert.equal(tokens, 200);
  const updated = { ...defaults, enabledContentTypes: [] };
  await managed.configHandlers.patch({ lmsUser: { id: 7 }, body: updated }, res, assert.fail);
  assert.equal(res.body.active, false); assert.equal(audits.length, 1);
  assert.equal((await managed.policy.check(req.lmsUser, 'chat')).code, 'COPILOT_FEATURE_DISABLED');
  assert.equal(tokens, 200);
});

test('requires verified reservation bounds when constructing the policy', () => {
  const defaults = { rateLimits: { free: 2, premium: 3 }, dailyTokenBudget: 1000, enabledContentTypes: ['chat'], model: 'test-model', cacheTtlSeconds: 3600 };
  assert.throws(() => createManagedCopilotPolicy({ db: {}, defaults }), /bounds/);
});

test('does not save enabled features without verified model bounds', async () => {
  const defaults = { rateLimits: { free: 2, premium: 3 }, dailyTokenBudget: 1000, enabledContentTypes: ['chat'], model: 'test-model', cacheTtlSeconds: 3600 };
  let writes = 0;
  const db = { $transaction: async () => { writes++; } };
  const managed = createManagedCopilotPolicy({ db, defaults, reservationFor: (_model, feature) => feature === 'chat' ? 100 : undefined });
  const res = { statusCode: 200, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } };
  await managed.configHandlers.patch({ lmsUser: { id: 7 }, body: { ...defaults, enabledContentTypes: ['chat', 'hint'] } }, res, assert.fail);
  assert.equal(res.statusCode, 400); assert.equal(res.body.code, 'INVALID_CONFIG');
  assert.match(res.body.fields.model, /Verified token bounds/); assert.equal(writes, 0);
});

test('unreadable settings do not report activation after the socket is ready', async () => {
  const defaults = { rateLimits: { free: 2, premium: 3 }, dailyTokenBudget: 1000, enabledContentTypes: ['chat'], model: 'test-model', cacheTtlSeconds: 3600 };
  let reads = 0;
  const db = { copilotConfig: { findUnique: async () => { if (++reads > 1) throw new Error('database unavailable'); return null; } } };
  const managed = createManagedCopilotPolicy({ db, defaults, reservationFor: () => 100 });
  managed.markSocketReady();
  const res = { json(value) { this.body = value; return this; } };
  await managed.configHandlers.get({}, res, assert.fail);
  assert.equal(res.body.active, false);
});
