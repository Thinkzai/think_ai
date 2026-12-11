/*
 * J-01: the boot preload worker warms the dependency tree off the main thread
 * and must never execute the backend's own files (no DB connections, queues or
 * timers may start from the worker).
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { preload } = require("./config/bootPreload");

function fixture() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "boot-preload-"));
    const marker = path.join(root, "executed.txt");
    fs.writeFileSync(path.join(root, "server.js"), "");
    fs.writeFileSync(path.join(root, "app.js"),
        `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nrequire("./routes/a");\nrequire("node:path");`);
    fs.mkdirSync(path.join(root, "routes"));
    fs.writeFileSync(path.join(root, "routes", "a.js"),
        `require("fs").writeFileSync(${JSON.stringify(marker)}, "ran");\nrequire("./b");\nrequire("./missing-optional");`);
    fs.writeFileSync(path.join(root, "routes", "b.js"), "module.exports = 1;");
    return { root, marker };
}

test("preload follows the require tree without executing own source files", async () => {
    const { root, marker } = fixture();
    const result = await preload(["./app"], { root, timeoutMs: 10000 });
    assert.equal(result.error, undefined);
    assert.equal(result.timedOut, undefined);
    assert.equal(result.files, 3, "app.js, routes/a.js and routes/b.js are read");
    assert.equal(fs.existsSync(marker), false, "own source must never run in the worker");
    fs.rmSync(root, { recursive: true, force: true });
});

test("preload keeps the main thread free while it works", async () => {
    const { root } = fixture();
    let ticks = 0;
    const timer = setInterval(() => { ticks += 1; }, 1);
    await preload(["./app"], { root, timeoutMs: 10000 });
    clearInterval(timer);
    assert.ok(ticks > 0, "event loop kept running during preload");
    fs.rmSync(root, { recursive: true, force: true });
});

test("preload never blocks startup: timeout, bad entries and opt-out all resolve", async () => {
    const { root } = fixture();
    const bad = await preload(["./does-not-exist", "no-such-package-xyz"], { root, timeoutMs: 10000 });
    assert.equal(bad.files, 0);
    const timedOut = await preload(["./app"], { root, timeoutMs: 1 });
    assert.equal(timedOut.timedOut, true);
    process.env.BOOT_PRELOAD = "false";
    try {
        assert.deepEqual(await preload(["./app"], { root }), { skipped: true });
    } finally {
        delete process.env.BOOT_PRELOAD;
    }
    fs.rmSync(root, { recursive: true, force: true });
});
