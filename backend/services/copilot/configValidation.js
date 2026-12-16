// Validate the complete admin configuration before it is stored or applied.
// This module deliberately does not persist or activate settings by itself.
const CONTENT_TYPES = Object.freeze(['chat', 'hint', 'generate', 'summarize']);
const CONFIG_KEYS = ['rateLimits', 'dailyTokenBudget', 'enabledContentTypes', 'model', 'cacheTtlSeconds'];

function validateCopilotConfig(input) {
  const errors = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { valid: false, errors: { config: 'Configuration must be an object.' } };
  }
  for (const key of Object.keys(input)) {
    if (!CONFIG_KEYS.includes(key)) Object.defineProperty(errors, key, { value: 'Unknown configuration field.', enumerable: true, configurable: true, writable: true });
  }
  const rates = input.rateLimits;
  if (!rates || typeof rates !== 'object' || Array.isArray(rates)) {
    errors.rateLimits = 'Free and premium rate limits are required.';
  } else {
    for (const key of Object.keys(rates)) if (!['free', 'premium'].includes(key)) errors[`rateLimits.${key}`] = 'Unknown rate limit.';
    for (const tier of ['free', 'premium']) {
      if (!Number.isSafeInteger(rates[tier]) || rates[tier] < 1 || rates[tier] > 10000) {
        errors[`rateLimits.${tier}`] = 'Rate limit must be an integer from 1 to 10000 requests per minute.';
      }
    }
  }
  if (!Number.isSafeInteger(input.dailyTokenBudget) || input.dailyTokenBudget < 1 || input.dailyTokenBudget > 1000000000) {
    errors.dailyTokenBudget = 'Daily token budget must be an integer from 1 to 1000000000.';
  }
  const types = input.enabledContentTypes;
  if (!Array.isArray(types) || types.some(type => !CONTENT_TYPES.includes(type)) || new Set(types).size !== types.length) {
    errors.enabledContentTypes = 'Use unique supported content types: chat, hint, generate, summarize.';
  }
  if (typeof input.model !== 'string' || input.model.trim().length < 1 || input.model.length > 200) {
    errors.model = 'Model must be a nonempty string of at most 200 characters.';
  }
  if (!Number.isSafeInteger(input.cacheTtlSeconds) || input.cacheTtlSeconds < 1 || input.cacheTtlSeconds > 604800) {
    errors.cacheTtlSeconds = 'Cache duration must be an integer from 1 to 604800 seconds.';
  }
  if (Object.keys(errors).length) return { valid: false, errors };
  return { valid: true, value: {
    rateLimits: { free: rates.free, premium: rates.premium },
    dailyTokenBudget: input.dailyTokenBudget,
    enabledContentTypes: [...types],
    model: input.model.trim(),
    cacheTtlSeconds: input.cacheTtlSeconds,
  } };
}

module.exports = { CONTENT_TYPES, validateCopilotConfig };
