const test = require('node:test');
const assert = require('node:assert/strict');

const prismaPath = require.resolve('./config/database');
let disabled = false;
let creates = 0;
let query = '';
const tx = {
    async $queryRaw(strings) { query = strings.join('?'); return [{ chatDisabled: disabled }]; },
    liveMessage: { async create({ data }) { creates++; return { id: 1, ...data }; } },
};
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { $transaction: fn => fn(tx) } };
const repository = require('./src/live/liveRepository');

test('chat writes lock the session and reject writes while disabled', async () => {
    disabled = true;
    await assert.rejects(() => repository.createMessage('s1', { userId: 'u', userName: 'User', text: 'Hi' }), error => error.code === 'FORBIDDEN');
    assert.equal(creates, 0);
    assert.match(query, /FOR UPDATE/);
    disabled = false;
    assert.equal((await repository.createMessage('s1', { userId: 'u', userName: 'User', text: 'Hi' })).text, 'Hi');
    assert.equal(creates, 1);
});
