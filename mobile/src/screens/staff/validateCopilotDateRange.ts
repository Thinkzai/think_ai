const DAY = 86400000;

/** Match the analytics API's inclusive UTC date and 90-day limits. */
export function validateCopilotDateRange(from: string, to: string, now = new Date()): string | null {
  const parse = (value: string): Date | null => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
  };
  const start = parse(from); const end = parse(to);
  if (!start || !end) return 'Enter valid dates in YYYY-MM-DD format.';
  if (start > end) return 'The start date must be on or before the end date.';
  if (end > now) return 'The end date cannot be in the future.';
  if ((end.getTime() - start.getTime()) / DAY + 1 > 90) return 'Choose a date range of 90 days or less.';
  return null;
}
