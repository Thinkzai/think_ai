/*
 * Copilot test gate (TC-014, J-05, J-06): runs the copilot integration tests
 * with Node's built-in coverage and fails unless every test passes AND each
 * copilot source file reaches its line-coverage minimum:
 *   HTTP chat / hint / generate / RBAC files  >= 90 %  (J-05)
 *   WebSocket namespace + session buffer       >= 85 %  (J-06)
 * COPILOT_MIN_COVERAGE overrides every minimum.
 *
 *   npm run test:copilot
 *
 * Works on Node 20 and 22 (no shell globs; parses both coverage layouts).
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const OVERRIDE = Number(process.env.COPILOT_MIN_COVERAGE) || null;
const root = path.join(__dirname, "..");
const testDir = path.join(root, "test", "copilot");

// Source files that make up the copilot feature, with their minimum line coverage.
const TARGETS = [
    ["config/secrets.js", 85],
    ["middleware/requirePermission.js", 90],
    ["routes/copilotRoutes.js", 90],
    ["routes/adminRbacRoutes.js", 90],
    ["services/permissionService.js", 90],
    ["services/copilot/aiAssistLog.js", 90],
    ["services/copilot/contextService.js", 85],
    ["services/copilot/copilotService.js", 90],
    ["services/copilot/llmClient.js", 90],
    ["services/copilot/mockLlm.js", 90],
    ["services/copilot/rateLimiter.js", 90],
    ["services/copilot/sessionStore.js", 85],
    ["sockets/copilotSocket.js", 85],
].map(([file, min]) => [file, OVERRIDE || min]);

const files = fs.readdirSync(testDir).filter((f) => f.endsWith(".test.js")).map((f) => path.join("test", "copilot", f));
// J15: the RBAC files above are also covered by the RBAC API tests.
files.push("rbacJ15.test.js");
const run = spawnSync(process.execPath, ["--test", "--experimental-test-coverage", "--test-concurrency=1", ...files], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
});
const output = `${run.stdout || ""}\n${run.stderr || ""}`;

const count = (name) => Number((output.match(new RegExp(`^# ${name} (\\d+)`, "m")) || [])[1] || 0);
const tests = count("tests");
const failed = count("fail");

let ok = run.status === 0 && failed === 0 && tests > 0;
console.log(`copilot tests: ${tests} run, ${tests - failed} passed, ${failed} failed`);

console.log("\nline coverage:");
const results = TARGETS.map(([target, min]) => {
    const base = path.basename(target).replace(/\./g, "\\.");
    // Matches "# services/copilot/llmClient.js | 100.00 | ..." (Node 20)
    // and the indented tree row "#   llmClient.js | 100.00 | ..." (Node 22).
    const row = output.match(new RegExp(`^#\\s+(?:[\\w./\\\\-]*[/\\\\])?${base}\\s*\\|\\s*([\\d.]+)\\s*\\|\\s*([\\d.]+)`, "m"));
    const line = row ? Number(row[1]) : null;
    const branch = row ? Number(row[2]) : null;
    const pass = line !== null && line >= min;
    if (!pass) ok = false;
    const pct = (v) => (v === null ? "   n/a" : v.toFixed(2).padStart(6));
    console.log(`  ${pass ? "PASS" : "FAIL"}  ${target.padEnd(38)} lines ${pct(line)}% (min ${min}%)  branches ${pct(branch)}%`);
    return line;
});

const measured = results.filter((v) => v !== null);
if (measured.length) {
    const avg = measured.reduce((a, b) => a + b, 0) / measured.length;
    console.log(`\n  average line coverage: ${avg.toFixed(2)}%`);
}

if (!ok) {
    if (failed > 0 || run.status !== 0) {
        console.log("\n--- failing test output ---");
        console.log(output.split("\n").filter((l) => /^not ok|error:|expected|actual/.test(l)).slice(0, 40).join("\n"));
    }
    console.log("\nCopilot gate (TC-014 / J-05 / J-06): FAILED");
    process.exit(1);
}
console.log("\nCopilot gate (TC-014 / J-05 / J-06): PASSED");
