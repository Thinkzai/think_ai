const test = require('node:test');
const assert = require('node:assert/strict');
const { validateCopilotConfig } = require('../../services/copilot/configValidation');

const config = () => ({ rateLimits: { free: 20, premium: 100 }, dailyTokenBudget: 100000, enabledContentTypes: ['chat', 'hint', 'generate', 'summarize'], model: 'model-a', cacheTtlSeconds: 3600 });

test('valid configuration is accepted and copied', () => {
  const input = config(); const result = validateCopilotConfig(input);
  assert.equal(result.valid, true);
  input.enabledContentTypes.pop(); input.rateLimits.free = 1;
  assert.equal(result.value.enabledContentTypes.length, 4);
  assert.equal(result.value.rateLimits.free, 20);
});
test('rejects missing configuration', () => assert.equal(validateCopilotConfig(null).valid, false));
test('rejects unknown fields', () => assert.ok(validateCopilotConfig({ ...config(), unexpected: true }).errors.unexpected));
test('rejects a JSON prototype-named unknown field', () => {
  const input = { ...config(), ...JSON.parse('{"__proto__":{"unexpected":true}}') };
  const result = validateCopilotConfig(input);
  assert.equal(result.valid, false);
  assert.equal(Object.hasOwn(result.errors, '__proto__'), true);
  assert.equal(result.errors.__proto__, 'Unknown configuration field.');
});
test('rejects missing rates', () => assert.ok(validateCopilotConfig({ ...config(), rateLimits: {} }).errors['rateLimits.free']));
test('rejects unknown rate tiers', () => assert.ok(validateCopilotConfig({ ...config(), rateLimits: { ...config().rateLimits, trial: 5 } }).errors['rateLimits.trial']));
test('rejects zero and fractional rate limits', () => assert.equal(validateCopilotConfig({ ...config(), rateLimits: { free: 0, premium: 1.5 } }).valid, false));
test('rejects an invalid token budget', () => assert.ok(validateCopilotConfig({ ...config(), dailyTokenBudget: -1 }).errors.dailyTokenBudget));
test('rejects unsupported content types', () => assert.ok(validateCopilotConfig({ ...config(), enabledContentTypes: ['unknown'] }).errors.enabledContentTypes));
test('rejects duplicate content types', () => assert.ok(validateCopilotConfig({ ...config(), enabledContentTypes: ['chat', 'chat'] }).errors.enabledContentTypes));
test('rejects an empty model', () => assert.ok(validateCopilotConfig({ ...config(), model: '  ' }).errors.model));
test('rejects invalid cache durations', () => assert.ok(validateCopilotConfig({ ...config(), cacheTtlSeconds: 604801 }).errors.cacheTtlSeconds));
test('allows disabling every content type', () => assert.equal(validateCopilotConfig({ ...config(), enabledContentTypes: [] }).valid, true));
