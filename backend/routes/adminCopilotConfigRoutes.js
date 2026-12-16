// This router is intentionally not mounted until runtime propagation is
// implemented and the database migration has been verified.
const express = require('express');
const db = require('../config/database');
const { authenticateToken, authorizeRoles } = require('../middleware/lmsLegacyAccess');
const { createConfigStore } = require('../services/copilot/configStore');
const { createConfigHandlers } = require('../services/copilot/configHandlers');

function createAdminCopilotConfigRouter({ handlers = createConfigHandlers(createConfigStore(db)) } = {}) {
  const router = express.Router();
  router.use(authenticateToken, authorizeRoles('Admin'));
  router.get('/', handlers.get);
  router.patch('/', handlers.patch);
  return router;
}
module.exports = createAdminCopilotConfigRouter();
module.exports.createAdminCopilotConfigRouter = createAdminCopilotConfigRouter;
