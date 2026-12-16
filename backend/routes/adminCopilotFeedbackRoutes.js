// The endpoint stays unavailable until the feedback migration is deployed.
const express = require('express');
const db = require('../config/database');
const { authenticateToken, authorizeRoles } = require('../middleware/lmsLegacyAccess');
const { createFeedbackAnalytics } = require('../services/copilot/feedbackAnalytics');
const { createUsageAnalytics } = require('../services/copilot/usageAnalytics');
const { createUsageExport } = require('../services/copilot/usageExport');
const { parseAnalyticsRange } = require('../services/copilot/analyticsRange');
const router = express.Router();
const analytics = createFeedbackAnalytics(db);
const usage = createUsageAnalytics(db);
const exportUsage = createUsageExport(db);
router.get('/feedback-summary', authenticateToken, authorizeRoles('Admin'), async (_req, res, next) => {
  if (process.env.COPILOT_FEEDBACK_ENABLED !== 'true') return res.status(404).json({ success: false, code: 'FEEDBACK_UNAVAILABLE' });
  try { return res.json({ success: true, data: await analytics.summary() }); }
  catch (error) { return next(error); }
});
router.get('/usage-summary', authenticateToken, authorizeRoles('Admin'), async (req, res, next) => {
  if (process.env.COPILOT_FEEDBACK_ENABLED !== 'true') return res.status(404).json({ success: false, code: 'ANALYTICS_UNAVAILABLE' });
  const period = parseAnalyticsRange(req.query);
  if (!period) return res.status(400).json({ success: false, code: 'INVALID_RANGE', message: 'Choose a valid period of up to 90 days.' });
  try { return res.json({ success: true, data: await usage.summary(period.days, period.range) }); }
  catch (error) { return next(error); }
});
router.get('/usage-export.csv', authenticateToken, authorizeRoles('Admin'), async (req, res, next) => {
  if (process.env.COPILOT_FEEDBACK_ENABLED !== 'true') return res.status(404).json({ success: false, code: 'ANALYTICS_UNAVAILABLE' });
  const period = parseAnalyticsRange(req.query);
  if (!period) return res.status(400).json({ success: false, code: 'INVALID_RANGE', message: 'Choose a valid period of up to 90 days.' });
  try {
    const csv = await exportUsage(period.days, period.range);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="copilot-usage.csv"');
    res.set('Cache-Control', 'no-store');
    return res.send(csv);
  } catch (error) {
    if (error.code === 'EXPORT_TOO_LARGE') return res.status(413).json({ success: false, code: error.code, message: error.message });
    return next(error);
  }
});
module.exports = router;
