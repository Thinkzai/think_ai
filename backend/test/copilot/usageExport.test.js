const test = require('node:test');
const assert = require('node:assert/strict');
const { createUsageExport, MAX_ROWS } = require('../../services/copilot/usageExport');
test('exports the requested time range without user IDs or question text', async () => {
  const end = new Date('2026-12-04T12:00:00Z'); let query;
  const db = { copilotResponseRecord: { findMany: async args => { query = args; return [{ createdAt: end, feature: '=cmd', latencyMs: 45 }]; } } };
  const csv = await createUsageExport(db, () => end)(7);
  assert.equal(end - query.where.createdAt.gte, 7 * 86400000);
  assert.deepEqual(query.select, { createdAt: true, feature: true, latencyMs: true, promptTokens: true, completionTokens: true });
  assert.match(csv, /"'=cmd"/); assert.match(csv, /"45"/); assert.doesNotMatch(csv, /ownerId|question/);
});
test('rejects oversized exports without silently truncating', async () => {
  const db = { copilotResponseRecord: { findMany: async () => Array(MAX_ROWS + 1).fill({}) } };
  await assert.rejects(createUsageExport(db)(30), error => error.code === 'EXPORT_TOO_LARGE');
});
test('rejects invalid date ranges', async () => {
  await assert.rejects(createUsageExport({})(0), /range/);
});
test('uses the same explicit date boundaries in CSV exports', async () => {
  let query; const start = new Date('2026-12-01T00:00:00Z'); const end = new Date('2026-12-02T23:59:59.999Z');
  const db = { copilotResponseRecord: { findMany: async args => { query = args; return []; } } };
  await createUsageExport(db)(2, { start, end });
  assert.equal(query.where.createdAt.gte, start); assert.equal(query.where.createdAt.lte, end);
});
