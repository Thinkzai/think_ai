// Explicit opt-in prevents use before response recording and migrations exist.
const express = require('express');
const db = require('../config/database');
const { authenticateToken } = require('../middleware/lmsLegacyAccess');
const requirePermission = require('../middleware/requirePermission');
const { createFeedbackService } = require('../services/copilot/feedbackService');
const service = createFeedbackService(db);
const router = express.Router();
router.post('/feedback', authenticateToken, requirePermission('copilot:access'), async (req, res, next) => {
  if (process.env.COPILOT_FEEDBACK_ENABLED !== 'true') return res.status(404).json({ success: false, code: 'FEEDBACK_UNAVAILABLE' });
  try {
    const result = await service.submit(req.lmsUser.id, req.body);
    if (result.status !== 201) return res.status(result.status).json({ success: false, code: result.code });
    return res.status(201).json({ success: true });
  } catch (error) { return next(error); }
});
module.exports = router;
