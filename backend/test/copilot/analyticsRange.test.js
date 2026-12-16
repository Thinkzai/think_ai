const test = require('node:test');
const assert = require('node:assert/strict');
const { parseAnalyticsRange } = require('../../services/copilot/analyticsRange');
const now = new Date('2026-12-04T12:30:00.000Z');
test('parses inclusive UTC dates and caps today at the current time', () => {
  const result = parseAnalyticsRange({ from: '2026-12-03', to: '2026-12-04' }, now);
  assert.equal(result.days, 2); assert.equal(result.range.start.toISOString(), '2026-12-03T00:00:00.000Z');
  assert.equal(result.range.end.toISOString(), now.toISOString());
});
test('rejects invalid, reversed, future, oversized and mixed ranges', () => {
  for (const query of [{ from: '2026-02-30', to: '2026-03-01' }, { from: '2026-12-04', to: '2026-12-03' }, { from: '2026-12-04', to: '2026-12-05' }, { from: '2026-01-01', to: '2026-12-01' }, { from: '2026-12-01', to: '2026-12-02', days: '7' }, { from: '2026-12-01' }]) assert.equal(parseAnalyticsRange(query, now), null);
});
test('supports bounded rolling-day periods', () => {
  assert.deepEqual(parseAnalyticsRange({}, now), { days: 30 });
  assert.deepEqual(parseAnalyticsRange({ days: '7' }, now), { days: 7 });
  assert.equal(parseAnalyticsRange({ days: '91' }, now), null);
});
