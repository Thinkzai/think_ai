const { validateCopilotConfig, CONTENT_TYPES } = require('./configValidation');

// Bounds must be supplied by the deployment operator after provider/model
// verification. No model names or token limits are inferred here.
function createManagedStartup({ env, db, build } = {}) {
  const flag = env?.COPILOT_MANAGED_ENABLED;
  if (flag === undefined || flag === '' || flag === 'false') return null;
  if (flag !== 'true') throw new Error('COPILOT_MANAGED_ENABLED must be true or false.');
  let defaults; let bounds;
  try {
    defaults = JSON.parse(env.COPILOT_MANAGED_DEFAULTS || '');
    bounds = JSON.parse(env.COPILOT_MANAGED_BOUNDS || '');
  } catch { throw new Error('Managed Copilot defaults and verified bounds must be valid JSON.'); }
  const checked = validateCopilotConfig(defaults);
  if (!checked.valid || !bounds || typeof bounds !== 'object' || Array.isArray(bounds)) {
    throw new Error('Managed Copilot defaults or verified bounds are invalid.');
  }
  for (const [model, features] of Object.entries(bounds)) {
    if (!model.trim() || !features || typeof features !== 'object' || Array.isArray(features)) throw new Error('Managed Copilot bounds are invalid.');
    for (const [feature, tokens] of Object.entries(features)) {
      if (!CONTENT_TYPES.includes(feature) || !Number.isSafeInteger(tokens) || tokens < 1 || tokens > 1000000000) throw new Error('Managed Copilot bounds are invalid.');
    }
  }
  const reservationFor = (model, feature) => Object.hasOwn(bounds, model) && Object.hasOwn(bounds[model], feature) ? bounds[model][feature] : undefined;
  if (checked.value.enabledContentTypes.some(feature => reservationFor(checked.value.model, feature) === undefined)) {
    throw new Error('Verified bounds are required for every enabled Copilot feature.');
  }
  if (build) return build({ db, defaults: checked.value, reservationFor });
  const { createManagedCopilotPolicy } = require('./managedCopilotPolicy');
  const { createManagedCopilotEndpoints } = require('./managedCopilotEndpoints');
  return createManagedCopilotEndpoints(createManagedCopilotPolicy({ db, defaults: checked.value, reservationFor }));
}
module.exports = { createManagedStartup };
