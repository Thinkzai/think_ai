const { CONTENT_TYPES } = require('./configValidation');

// This adapter is deliberately not mounted until every Copilot transport and
// the daily budget are ready. Authentication must run before this middleware.
function createHttpConfigGate(policy, feature) {
  if (!policy || typeof policy.check !== 'function' || !CONTENT_TYPES.includes(feature)) {
    throw new TypeError('A policy and valid Copilot feature are required.');
  }
  return async (req, res, next) => {
    try {
      const result = await policy.check(req.lmsUser, feature);
      if (result.allowed) {
        res.setHeader('RateLimit-Limit', String(result.rateLimit.limit));
        res.setHeader('RateLimit-Remaining', String(result.rateLimit.remaining));
        req.copilotSettings = result.settings;
        return next();
      }
      if (result.code === 'COPILOT_FEATURE_DISABLED') {
        return res.status(403).json({ success: false, code: result.code, message: 'This Copilot feature is currently unavailable.' });
      }
      if (result.code === 'COPILOT_DAILY_BUDGET_EXCEEDED') {
        return res.status(429).json({ success: false, code: result.code, message: 'Copilot has reached its daily usage limit.' });
      }
      if (result.code === 'RATE_LIMITED') {
        const retryAfter = Math.max(1, Math.ceil(result.retryAfterMs / 1000));
        res.setHeader('RateLimit-Limit', String(result.limit));
        res.setHeader('RateLimit-Remaining', String(result.remaining));
        res.setHeader('Retry-After', String(retryAfter));
        return res.status(429).json({ success: false, code: result.code, message: 'Too many Copilot requests. Please wait and try again.', limit: result.limit, retryAfterSeconds: retryAfter });
      }
      return next(new Error('Unexpected Copilot policy result.'));
    } catch (error) { return next(error); }
  };
}

module.exports = { createHttpConfigGate };
