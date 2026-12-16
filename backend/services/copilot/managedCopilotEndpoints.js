const { createCopilotRouter } = require('../../routes/copilotRoutes');
const { createAdminCopilotConfigRouter } = require('../../routes/adminCopilotConfigRoutes');
const initCopilotSocket = require('../../sockets/copilotSocket');

// The caller must explicitly install both HTTP routers and initialize the
// socket namespace with this same object. This function never enables them.
function createManagedCopilotEndpoints(managed) {
  if (typeof managed?.httpGate !== 'function' || typeof managed?.policy?.check !== 'function' ||
      typeof managed?.configHandlers?.get !== 'function' || typeof managed?.configHandlers?.patch !== 'function') {
    throw new TypeError('A complete managed Copilot policy is required.');
  }
  return {
    copilotRouter: createCopilotRouter({ managed }),
    adminConfigRouter: createAdminCopilotConfigRouter({ handlers: managed.configHandlers }),
    initSocket: io => {
      const namespace = initCopilotSocket(io, { policy: managed.policy });
      managed.markSocketReady?.();
      return namespace;
    },
  };
}
module.exports = { createManagedCopilotEndpoints };
