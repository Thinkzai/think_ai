const MAX_ROWS = 10000;
function csvCell(value) {
  let text = String(value ?? '');
  // Prevent spreadsheet applications from evaluating cell contents as formulas.
  if (/^[\s\x00-\x1f]*[=+\-@]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
function createUsageExport(db, now = () => new Date()) {
  return async function exportCsv(days, range = null) {
    if (!Number.isSafeInteger(days) || days < 1 || days > 90) throw new RangeError('Invalid export range.');
    const end = range?.end ?? now(); const start = range?.start ?? new Date(end.getTime() - days * 86400000);
    const rows = await db.copilotResponseRecord.findMany({
      where: { createdAt: { gte: start, lte: end } },
      select: { createdAt: true, feature: true, latencyMs: true, promptTokens: true, completionTokens: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: MAX_ROWS + 1,
    });
    if (rows.length > MAX_ROWS) { const error = new Error('Export exceeds 10000 rows; choose a shorter period.'); error.code = 'EXPORT_TOO_LARGE'; throw error; }
    return ['created_at_utc,feature,latency_ms,prompt_tokens,completion_tokens', ...rows.map(row => [row.createdAt.toISOString(), row.feature, row.latencyMs, row.promptTokens, row.completionTokens].map(csvCell).join(','))].join('\r\n') + '\r\n';
  };
}
module.exports = { createUsageExport, csvCell, MAX_ROWS };
