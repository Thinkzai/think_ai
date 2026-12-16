const { createConfigStore } = require('./configStore');
const { createConfigRuntime } = require('./configRuntime');
const { createConfigHandlers } = require('./configHandlers');
const { createDatabaseRateLimiter } = require('./databaseRateLimiter');
const { createDailyBudget } = require('./dailyBudget');
const { createRequestPolicy } = require('./requestPolicy');
const { createBudgetedRequestPolicy } = require('./budgetedRequestPolicy');
const { createHttpConfigGate } = require('./httpConfigGate');
const { validateCopilotConfig } = require('./configValidation');

// Construct once per process and share policy between HTTP and socket entry
// points. This factory does not mount routes or enable runtime enforcement.
function createManagedCopilotPolicy({ db, defaults, reservationFor }) {
  let socketReady = false;
  const store = createConfigStore(db);
  const runtime = createConfigRuntime({ store, defaults });
  const basePolicy = createRequestPolicy({ runtime, limiter: createDatabaseRateLimiter(db) });
  const policy = createBudgetedRequestPolicy({ policy: basePolicy, budget: createDailyBudget(db), reservationFor });
  const validateSettings = async input => {
    const checked = validateCopilotConfig(input);
    if (!checked.valid) return; // The store reports the normal validation errors.
    for (const feature of checked.value.enabledContentTypes) {
      const bound = await reservationFor(checked.value.model, feature);
      if (!Number.isSafeInteger(bound) || bound < 1 || bound > 1000000000) {
        const error = new Error('Verified token bounds are unavailable.');
        error.code = 'INVALID_CONFIG';
        error.fields = { model: 'Verified token bounds are required for every enabled feature.' };
        throw error;
      }
    }
  };
  const isActive = async () => {
    if (!socketReady) return false;
    try { await validateSettings(await runtime.read()); return true; } catch { return false; }
  };
  return { policy, configHandlers: createConfigHandlers(store, runtime, validateSettings, isActive), httpGate: feature => createHttpConfigGate(policy, feature), markSocketReady: () => { socketReady = true; } };
}
module.exports = { createManagedCopilotPolicy };
