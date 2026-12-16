const DAY = 86400000;
function dateOnly(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null;
}
function parseAnalyticsRange(query, now = new Date()) {
  if (query.from !== undefined || query.to !== undefined) {
    if (query.days !== undefined) return null;
    const start = dateOnly(query.from); const lastDay = dateOnly(query.to);
    if (!start || !lastDay) return null;
    const days = Math.floor((lastDay - start) / DAY) + 1;
    if (days < 1 || days > 90 || lastDay > now) return null;
    return { days, range: { start, end: new Date(Math.min(lastDay.getTime() + DAY - 1, now.getTime())), from: query.from, to: query.to } };
  }
  if (query.days === undefined) return { days: 30 };
  if (typeof query.days !== 'string' || !/^[0-9]+$/.test(query.days)) return null;
  const days = Number(query.days);
  return Number.isSafeInteger(days) && days >= 1 && days <= 90 ? { days } : null;
}
module.exports = { parseAnalyticsRange };
