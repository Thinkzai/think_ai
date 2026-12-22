const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "config/database.js"), "utf8");
function load(context, reject = false) {
    const calls = { connects: 0, exits: [], logs: [] };
    const client = { $connect: async () => { calls.connects++; if (reject) throw Error("unavailable"); } };
    const module = { exports: {} };
    vm.runInNewContext(source, {
        require: name => {
            if (name === "dotenv") return { config() {} };
            if (name === "@prisma/client") return { PrismaClient: function () { return client; } };
            throw Error("Unexpected dependency " + name);
        },
        process: { env: context ? { NODE_TEST_CONTEXT: context } : {}, exit: code => calls.exits.push(code) },
        console: { log: (...a) => calls.logs.push(a), error() {}, warn() {} }, module,
    });
    return { calls, client, exported: module.exports };
}
test("test worker imports Prisma without connecting or exiting", async () => {
    const result = load("child-v8", true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(result.exported, result.client);
    assert.equal(result.calls.connects, 0);
    assert.deepEqual(result.calls.exits, []);
});
test("normal startup connects to Prisma", async () => {
    const result = load();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(result.calls.connects, 1);
    assert.equal(result.calls.logs.length, 1);
    assert.deepEqual(result.calls.exits, []);
});
test("normal startup still fails fast when PostgreSQL is unavailable", async () => {
    const result = load(undefined, true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(result.calls.connects, 1);
    assert.deepEqual(result.calls.exits, [1]);
});
