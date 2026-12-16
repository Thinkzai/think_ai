const test = require('node:test');
const assert = require('node:assert/strict');
require('./harness');
const copilot = require('../../services/copilot/copilotService');
const initCopilotSocket = require('../../sockets/copilotSocket');

function makeSocket(policy) {
  let connect; let ask;
  const events = [];
  const nsp = { use() {}, on(event, handler) { if (event === 'connection') connect = handler; }, to() { return { emit: (...args) => events.push(args) }; } };
  initCopilotSocket({ of: () => nsp }, { policy });
  const socket = { data: { user: { id: 2, role: 'Learner' } }, on(event, handler) { if (event === 'copilot:ask') ask = handler; }, emit: (...args) => events.push(args), join() {} };
  connect(socket);
  return { ask: payload => new Promise(resolve => ask(payload, resolve)), events };
}
const payload = { question: 'Explain this', contextType: 'general', sessionId: 'policy-test' };

test('socket blocks disabled and rate-limited requests before streaming', async () => {
  for (const code of ['COPILOT_FEATURE_DISABLED', 'RATE_LIMITED', 'COPILOT_DAILY_BUDGET_EXCEEDED']) {
    const socket = makeSocket({ check: async () => ({ allowed: false, code, retryAfterMs: 1000 }) });
    const ack = await socket.ask(payload);
    assert.equal(ack.ok, false); assert.equal(ack.code, code);
    assert.equal(socket.events[0][0], 'copilot:error');
  }
});

test('socket fails closed when the policy is unavailable', async () => {
  const socket = makeSocket({ check: async () => { throw new Error('private database detail'); } });
  const ack = await socket.ask(payload);
  assert.equal(ack.ok, false); assert.equal(ack.code, 'POLICY_UNAVAILABLE');
  assert.doesNotMatch(ack.message, /database/);
});

test('socket passes the configured model to the streaming service', async () => {
  const original = copilot.streamAnswer; let received; let finish;
  const completed = new Promise(resolve => { finish = resolve; });
  copilot.streamAnswer = async input => { received = input; finish(); return { tokenCount: 0, latencyMs: 0, firstTokenLatencyMs: 0 }; };
  try {
    const socket = makeSocket({ check: async () => ({ allowed: true, settings: { model: 'test-model' } }) });
    const ack = await socket.ask(payload);
    assert.equal(ack.ok, true);
    await completed;
    assert.equal(received.modelOverride, 'test-model');
  } finally { copilot.streamAnswer = original; }
});
