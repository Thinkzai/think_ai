const test = require('node:test');
const assert = require('node:assert/strict');
const { createConfigStore } = require('../../services/copilot/configStore');

const valid = () => ({ rateLimits: { free: 20, premium: 100 }, dailyTokenBudget: 100000, enabledContentTypes: ['chat'], model: 'model-a', cacheTtlSeconds: 3600 });
function database() {
  let row = null; const audits = [];
  const db = {
    copilotConfig: { findUnique: async () => row },
    $transaction: async (fn, options) => {
      assert.equal(options.isolationLevel, 'Serializable');
      let pending = row; const pendingAudits = [];
      const result = await fn({
        copilotConfig: { findUnique: async () => pending, upsert: async ({ create, update }) => (pending = { id: 1, settings: row ? update.settings : create.settings }) },
        copilotConfigAudit: { create: async ({ data }) => { if (db.failAudit) throw new Error('audit failed'); pendingAudits.push(data); } },
      });
      row = pending; audits.push(...pendingAudits); return result;
    },
  };
  return { db, audits };
}
test('saves settings with actor and before/after audit in one transaction', async () => {
  const { db, audits } = database(); const store = createConfigStore(db);
  assert.equal(await store.read(), null);
  const first = valid(); await store.save(7, first);
  const second = { ...valid(), dailyTokenBudget: 42 }; await store.save(8, second);
  assert.deepEqual(await store.read(), second);
  assert.deepEqual(audits[0], { actorId: 7, after: first });
  assert.deepEqual(audits[1], { actorId: 8, before: first, after: second });
});
test('invalid settings and actor IDs cannot be saved', async () => {
  const { db, audits } = database(); const store = createConfigStore(db);
  await assert.rejects(store.save(0, valid()), /actor ID/);
  await assert.rejects(store.save(1, { ...valid(), cacheTtlSeconds: 0 }), error => error.code === 'INVALID_CONFIG');
  assert.equal(await store.read(), null); assert.equal(audits.length, 0);
});
test('audit failure prevents the settings update', async () => {
  const { db } = database(); const store = createConfigStore(db);
  const original = valid(); await store.save(1, original);
  db.failAudit = true;
  await assert.rejects(store.save(1, { ...valid(), dailyTokenBudget: 42 }), /audit failed/);
  assert.deepEqual(await store.read(), original);
});
