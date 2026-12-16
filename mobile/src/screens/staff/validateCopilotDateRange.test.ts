import { validateCopilotDateRange } from './validateCopilotDateRange';

const now = new Date('2026-12-04T12:00:00Z');
test('accepts valid inclusive UTC ranges up to 90 days', () => {
  expect(validateCopilotDateRange('2026-09-06', '2026-12-04', now)).toBeNull();
});
test('rejects malformed, impossible, reversed, future and oversized ranges', () => {
  expect(validateCopilotDateRange('2026-02-30', '2026-03-01', now)).toMatch(/valid dates/);
  expect(validateCopilotDateRange('2026-12-04', '2026-12-03', now)).toMatch(/start date/);
  expect(validateCopilotDateRange('2026-12-04', '2026-12-05', now)).toMatch(/future/);
  expect(validateCopilotDateRange('2026-09-05', '2026-12-04', now)).toMatch(/90 days/);
});
