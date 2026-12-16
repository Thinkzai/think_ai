// Reserve a verified upper bound before a request reaches the provider.
// This wrapper is inactive until the application supplies provider-verified
// bounds for every supported model and feature and integrates all paths.
function createBudgetedRequestPolicy({ policy, budget, reservationFor }) {
  if (typeof policy?.check !== 'function' || typeof budget?.reserve !== 'function' || typeof reservationFor !== 'function') {
    throw new TypeError('Policy, budget and verified reservation bounds are required.');
  }
  return {
    async check(user, feature) {
      const decision = await policy.check(user, feature);
      if (!decision.allowed) return decision;
      const tokens = await reservationFor(decision.settings.model, feature);
      if (!Number.isSafeInteger(tokens) || tokens < 1 || tokens > 1000000000) {
        throw new Error('Verified token reservation is unavailable.');
      }
      const reservation = await budget.reserve(tokens, decision.settings.dailyTokenBudget);
      if (!reservation.allowed) return { allowed: false, code: 'COPILOT_DAILY_BUDGET_EXCEEDED' };
      return { ...decision, reservedTokens: tokens };
    },
  };
}
module.exports = { createBudgetedRequestPolicy };
