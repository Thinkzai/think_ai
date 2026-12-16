const { validateCopilotConfig } = require('./configValidation');

// Persistence only: callers must enforce administrator access and must not
// claim that settings have taken effect until runtime integration is complete.
function createConfigStore(db) {
  return {
    async read() {
      const row = await db.copilotConfig.findUnique({ where: { id: 1 } });
      return row ? row.settings : null;
    },
    async save(actorId, input) {
      if (!Number.isSafeInteger(actorId) || actorId <= 0) throw new TypeError('A valid actor ID is required.');
      const checked = validateCopilotConfig(input);
      if (!checked.valid) {
        const error = new Error('Invalid Copilot configuration.');
        error.code = 'INVALID_CONFIG';
        error.fields = checked.errors;
        throw error;
      }
      return db.$transaction(async (tx) => {
        const previous = await tx.copilotConfig.findUnique({ where: { id: 1 } });
        const saved = await tx.copilotConfig.upsert({
          where: { id: 1 },
          create: { id: 1, settings: checked.value },
          update: { settings: checked.value },
        });
        await tx.copilotConfigAudit.create({ data: {
          actorId,
          ...(previous ? { before: previous.settings } : {}),
          after: saved.settings,
        } });
        return saved.settings;
      }, { isolationLevel: 'Serializable' });
    },
  };
}

module.exports = { createConfigStore };
