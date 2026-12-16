// Authentication and administrator authorization must be applied by the
// router. Activation is reported only when the supplied local check succeeds.
function createConfigHandlers(store, runtime, validateSettings, isActive = async () => false) {
  const activeHere = async () => { try { return await isActive() === true; } catch { return false; } };
  return {
    async get(_req, res, next) {
      try {
        const settings = await store.read();
        return res.json({ success: true, settings, active: await activeHere() });
      } catch (error) { return next(error); }
    },
    async patch(req, res, next) {
      try {
        if (validateSettings) await validateSettings(req.body);
        const settings = await store.save(req.lmsUser.id, req.body);
        if (runtime) runtime.invalidate();
        const active = await activeHere();
        return res.json({ success: true, settings, active, message: active ? 'Settings are active on this server; other servers refresh within 30 seconds.' : 'Saved; runtime activation is not yet available.' });
      } catch (error) {
        if (error.code === 'INVALID_CONFIG') {
          return res.status(400).json({ success: false, code: error.code, fields: error.fields });
        }
        return next(error);
      }
    },
  };
}
module.exports = { createConfigHandlers };
