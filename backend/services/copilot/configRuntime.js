const { validateCopilotConfig } = require('./configValidation');

// A per-process cache that coalesces reads. Changes are checked within 30s
// while the service is receiving requests. Database errors propagate: stale
// settings must not silently bypass an administrator's updated restrictions.
function createConfigRuntime({ store, defaults, now = Date.now, refreshMs = 30000 }) {
  const initial = validateCopilotConfig(defaults);
  if (!initial.valid) throw new TypeError('Invalid default Copilot configuration.');
  if (!Number.isSafeInteger(refreshMs) || refreshMs < 1 || refreshMs > 60000) throw new TypeError('Invalid configuration refresh interval.');
  let cached; let expiresAt = 0; let inflight; let inflightRevision; let revision = 0;
  async function read() {
    while (true) {
      if (cached && now() < expiresAt) return structuredClone(cached);
      if (!inflight) {
        const startedAtRevision = revision;
        inflightRevision = startedAtRevision;
        inflight = (async () => {
          const stored = await store.read();
          const checked = stored === null ? initial : validateCopilotConfig(stored);
          if (!checked.valid) throw new Error('Stored Copilot configuration is invalid.');
          if (startedAtRevision === revision) {
            cached = checked.value;
            expiresAt = now() + refreshMs;
          }
          return { value: checked.value, revision: startedAtRevision };
        })().finally(() => { inflight = undefined; });
      }
      const pendingRevision = inflightRevision;
      let result;
      try {
        result = await inflight;
      } catch (error) {
        // A failed read superseded by an explicit invalidation is no longer
        // authoritative. Retry the new revision; current failures still fail closed.
        if (pendingRevision !== revision) continue;
        throw error;
      }
      // A save can invalidate an in-flight read. Never hand its old settings
      // to callers, including callers that arrived after the invalidation.
      if (result.revision === revision) return structuredClone(result.value);
    }
  }
  return { read, invalidate() { revision++; expiresAt = 0; } };
}
module.exports = { createConfigRuntime };
