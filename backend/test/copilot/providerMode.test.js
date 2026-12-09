const test = require('node:test');
const assert = require('node:assert/strict');
const { streamChat } = require('../../services/copilot/llmClient');
const original = { NODE_ENV: process.env.NODE_ENV, OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    COPILOT_SECRET_ID: process.env.COPILOT_SECRET_ID };
test.beforeEach(() => {
    delete process.env.COPILOT_SECRET_ID;
    process.env.OPENAI_API_KEY = 'mock-test-only';
});
test.afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
});
test('production rejects a mock provider before emitting any answer', async () => {
    process.env.NODE_ENV = 'production';
    const stream = streamChat({ messages: [{ role: 'user', content: 'Summarize this lesson' }] });
    await assert.rejects(stream.next(), error => error.status === 503 && error.code === 'COPILOT_NOT_CONFIGURED');
});
test('development retains the explicit mock provider for testing', async () => {
    process.env.NODE_ENV = 'development';
    const events = [];
    for await (const event of streamChat({ messages: [{ role: 'user', content: 'Test' }] })) events.push(event);
    assert.ok(events.some(event => event.type === 'token'));
    assert.equal(events.at(-1).type, 'usage');
});
