const crypto = require('node:crypto');
const FEATURES = Object.freeze(['chat', 'hint', 'summarize', 'generate', 'recommendation']);

function createFeedbackService(db) {
  return {
    async recordResponse(ownerId, feature, latencyMs, usage = {}) {
      if (!Number.isSafeInteger(ownerId) || ownerId <= 0 || !FEATURES.includes(feature)) throw new TypeError('Invalid response owner or feature.');
      if (latencyMs !== undefined && (!Number.isSafeInteger(latencyMs) || latencyMs < 0 || latencyMs > 2147483647)) throw new TypeError('Invalid response latency.');
      const tokenData = {};
      for (const field of ['promptTokens', 'completionTokens']) {
        const value = usage[field];
        if (value == null) continue;
        if (!Number.isSafeInteger(value) || value < 0 || value > 2147483647) throw new TypeError('Invalid token usage.');
        tokenData[field] = value;
      }
      const record = await db.copilotResponseRecord.create({ data: { id: crypto.randomUUID(), ownerId, feature, ...(latencyMs === undefined ? {} : { latencyMs }), ...tokenData }, select: { id: true } });
      return record.id;
    },
    async submit(userId, input) {
      if (!Number.isSafeInteger(userId) || userId <= 0) throw new TypeError('Invalid user ID.');
      if (!input || typeof input.responseId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.responseId) || !['up', 'down'].includes(input.rating) || (input.comment !== undefined && (typeof input.comment !== 'string' || input.comment.length > 1000))) {
        return { status: 400, code: 'INVALID_FEEDBACK' };
      }
      const response = await db.copilotResponseRecord.findFirst({ where: { id: input.responseId, ownerId: userId }, select: { id: true } });
      // The same response is used for missing and another user's IDs.
      if (!response) return { status: 404, code: 'RESPONSE_NOT_FOUND' };
      const comment = input.rating === 'down' && input.comment ? input.comment.trim() || null : null;
      try {
        await db.copilotFeedback.create({ data: { responseId: response.id, userId, rating: input.rating, comment } });
        return { status: 201 };
      } catch (error) {
        if (error.code === 'P2002') return { status: 409, code: 'FEEDBACK_ALREADY_SUBMITTED' };
        throw error;
      }
    },
  };
}

// Feedback is optional. A storage failure must not discard an AI response
// that has already been generated (including a stream already sent to users).
async function tryRecordResponse(service, ownerId, feature, latencyMs, usage) {
  try { return await service.recordResponse(ownerId, feature, latencyMs, usage); }
  catch {
    console.warn('[copilot] Feedback response recording is temporarily unavailable.');
    return null;
  }
}
module.exports = { createFeedbackService, tryRecordResponse, FEATURES };
