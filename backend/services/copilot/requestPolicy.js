const { CONTENT_TYPES } = require('./configValidation');
const { tierOf } = require('./rateLimiter');

// Shared policy for HTTP and socket entry points. The caller must supply a
// shared limiter and additionally enforce any endpoint-specific caps.
// This component is not an activation switch for the admin configuration.
function createRequestPolicy({ runtime, limiter }) {
  return {
    async check(user, feature) {
      if (!Number.isSafeInteger(user?.id) || user.id <= 0 || !CONTENT_TYPES.includes(feature)) {
        throw new TypeError('A valid user and Copilot feature are required.');
      }
      // Fail closed when settings cannot be read rather than using old limits.
      const settings = await runtime.read();
      if (!settings.enabledContentTypes.includes(feature)) {
        return { allowed: false, code: 'COPILOT_FEATURE_DISABLED' };
      }
      const tier = tierOf(user);
      const result = await limiter.hit(`user:${user.id}`, settings.rateLimits[tier]);
      if (!result.allowed) return { allowed: false, code: 'RATE_LIMITED', ...result };
      return { allowed: true, tier, rateLimit: result, settings };
    },
  };
}

module.exports = { createRequestPolicy };
