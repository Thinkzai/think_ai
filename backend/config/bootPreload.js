/*
 * Boot preload (J-01).
 *
 * On a cold disk (OneDrive Files On-Demand, antivirus scan on first read) a
 * single synchronous require() such as require("express") can block the main
 * thread for several seconds, and no health check can be answered meanwhile.
 *
 * preload() walks the same dependency tree on a WORKER thread first, so the
 * slow file reads happen off the main thread and the OS file cache is warm
 * when server.js loads the app for real:
 *   - third-party packages are required normally (inside the worker's own,
 *     isolated module registry; nothing is shared with the main thread);
 *   - the backend's own files are only READ and scanned for require() calls,
 *     never executed, so no database connection, queue or timer starts here.
 *
 * The main thread stays idle (answering /api/health) until the worker is done
 * or the timeout passes; any failure just means a colder main-thread load.
 */
const path = require("path");
const { Worker, isMainThread, parentPort, workerData } = require("worker_threads");

const DEFAULT_TIMEOUT_MS = Number(process.env.BOOT_PRELOAD_TIMEOUT_MS) || 60000;

function preload(entries, { root = path.join(__dirname, ".."), timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    if (process.env.BOOT_PRELOAD === "false") return Promise.resolve({ skipped: true });
    return new Promise((resolve) => {
        const started = Date.now();
        let worker;
        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (worker) worker.terminate().catch(() => {});
            resolve({ ms: Date.now() - started, ...result });
        };
        const timer = setTimeout(() => finish({ timedOut: true }), timeoutMs);
        try {
            worker = new Worker(__filename, { workerData: { root, entries }, stdout: true, stderr: true });
        } catch (error) {
            return finish({ error: error.message });
        }
        worker.once("message", (msg) => finish(msg));
        worker.once("error", (error) => finish({ error: error.message }));
        worker.once("exit", () => finish({ error: "preload worker exited early" }));
    });
}

// ------------------------------------------------------------
// Worker side
// ------------------------------------------------------------
function runWorker() {
    const fs = require("fs");
    const Module = require("module");
    const { root, entries } = workerData;
    const nodeModules = `${path.sep}node_modules${path.sep}`;
    const isOwnSource = (file) => file.startsWith(root) && !file.includes(nodeModules);

    let files = 0;
    const realJs = Module._extensions[".js"];
    Module._extensions[".js"] = function scanOnly(module, filename) {
        files += 1;
        if (!isOwnSource(filename)) return realJs(module, filename);
        // Own source: read it (warms the cache) and follow its requires without running it.
        const source = fs.readFileSync(filename, "utf8");
        module.exports = {};
        for (const match of source.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)) {
            try {
                module.require(match[1]);
            } catch {
                // optional / platform-specific dependency: ignore
            }
        }
    };

    const requireFromRoot = Module.createRequire(path.join(root, "server.js"));
    for (const id of entries) {
        try {
            requireFromRoot(id);
        } catch {
            // the real load on the main thread reports genuine errors
        }
    }
    parentPort.postMessage({ files });
}

if (!isMainThread && workerData && Array.isArray(workerData.entries)) runWorker();

module.exports = { preload };
