/*
 * Backend entry point (TC-001: non-blocking startup).
 *
 * The HTTP port opens FIRST, before the application or any background service
 * loads. Until the app is ready a tiny built-in handler answers:
 *   - GET /api/health (and /health): 200 JSON with status "starting"
 *   - everything else:               503 JSON { code: "SERVER_STARTING" }
 *
 * The app is then loaded progressively, yielding to the event loop between
 * modules so health checks keep being answered. Socket.IO, the LMS socket
 * namespace and the notification worker initialize only AFTER listen().
 */
require("dotenv").config({ quiet: true });

const http = require("http");
const fs = require("fs");
const path = require("path");
const bootState = require("./config/bootState");

const PORT = Number(process.env.PORT) || 5000;
const HOST = process.env.HOST || "0.0.0.0";

const since = () => `${Date.now() - bootState.startedAt}ms`;
const step = (message) => console.log(`[boot +${since()}] ${message}`);
const yieldToEventLoop = () => new Promise((resolve) => setImmediate(resolve));
// Warm-up steps that block the event loop longer than this are logged.
const SLOW_STEP_MS = Number(process.env.BOOT_SLOW_STEP_MS) || 250;

// ------------------------------------------------------------
// Boot handler: serves health checks while the app is loading.
// ------------------------------------------------------------
function sendJson(res, status, body, extraHeaders = {}) {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...extraHeaders });
    res.end(JSON.stringify(body));
}

function bootHandler(req, res) {
    const url = (req.url || "/").split("?")[0];
    if (req.method === "GET" && (url === "/api/health" || url === "/health")) {
        const body = bootState.health();
        return sendJson(res, body.status === "error" ? 503 : 200, body);
    }
    return sendJson(
        res,
        503,
        { success: false, code: "SERVER_STARTING", message: "Server is starting, please retry shortly." },
        { "Retry-After": "2" }
    );
}

let requestHandler = bootHandler;
const httpServer = http.createServer((req, res) => requestHandler(req, res));

// ------------------------------------------------------------
// Progressive warm-up list: heavy packages first, then exactly the
// local modules app.js requires (parsed from its source, so the list
// cannot drift; unused route files are never loaded). Requiring them
// one per event-loop tick keeps each blocking slice short, and
// require('./app') then finds them already cached.
// ------------------------------------------------------------
function warmupModules() {
    const packages = [
        "express", "cors", "morgan", "swagger-ui-express", "zod", "jsonwebtoken",
        "bcryptjs", "express-rate-limit", "@sendgrid/mail", "pg", "@prisma/client",
        "./config/database",
    ];
    // Required by app.js only under a condition (e.g. Google OAuth configured):
    // warming them unconditionally would load packages app.js deliberately skips.
    const conditional = new Set(["./config/passport"]);
    let local = [];
    try {
        const source = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
        local = [...source.matchAll(/require\(\s*["'](\.\/[^"']+)["']\s*\)/g)]
            .map((m) => m[1])
            .filter((id) => !conditional.has(id));
    } catch {
        // fall back to loading app.js directly
    }
    return [...new Set([...packages, ...local])];
}

async function loadApplication() {
    bootState.set("app", "loading");
    const modules = warmupModules();

    // Cold-disk reads happen on a worker thread first, so this thread keeps
    // answering /api/health instantly instead of freezing inside require().
    step("preloading dependencies on a worker thread");
    const preloadEntries = [...modules, "./app", "socket.io", "./lms", "./sockets/index",
        "./src/live/liveSocket", "./sockets/copilotSocket", "./services/notificationQueueService"];
    const pre = await require("./config/bootPreload").preload(preloadEntries);
    step(pre.skipped ? "preload skipped (BOOT_PRELOAD=false)"
        : `preload ${pre.timedOut ? "timed out" : pre.error ? `failed (${pre.error})` : `read ${pre.files} files`} in ${pre.ms}ms`);

    step(`warming ${modules.length} modules`);
    for (const id of modules) {
        const t0 = Date.now();
        try {
            require(id);
        } catch {
            // A broken module is reported by require('./app') below with its
            // real stack; warm-up itself must never abort startup.
        }
        const blockedMs = Date.now() - t0;
        if (blockedMs > SLOW_STEP_MS) step(`slow module ${id} blocked ${blockedMs}ms`);
        await yieldToEventLoop();
    }

    step("loading app.js");
    const t0 = Date.now();
    const app = require("./app");
    const appMs = Date.now() - t0;
    if (appMs > SLOW_STEP_MS) step(`app.js blocked ${appMs}ms`);
    // J15: the role permission matrix is stored in the database. Load it
    // before serving (at most 3 s; it keeps retrying in the background).
    step("loading the role permission matrix");
    const rbac = require("./services/permissionService");
    const rbacLoaded = await Promise.race([
        rbac.enablePersistence().catch(() => false),
        new Promise((resolve) => setTimeout(() => resolve("timeout"), 3000).unref()),
    ]);
    step(`role permission matrix ${rbacLoaded === true ? "loaded" : `not loaded yet (${rbacLoaded}); using defaults until it is`}`);

    requestHandler = app;
    bootState.set("app", "ready");
    step("app ready: all /api routes are now served");
    await yieldToEventLoop();
    return app;
}

function initSockets(app) {
    step("attaching Socket.IO");
    const { Server } = require("socket.io");
    const io = new Server(httpServer, {
        cors: { origin: "*", methods: ["GET", "POST", "PUT", "PATCH", "DELETE"] },
    });
    app.set("io", io);

    require("./lms").startLmsWorker(app, io);
    step("LMS socket namespace ready");

    require("./sockets/index")(io);
    step("live-session sockets ready");

    step("initializing src/live/liveSocket");
    require("./src/live/liveSocket")(io);
    step("src/live/liveSocket ready");

    require("./sockets/copilotSocket")(io);
    step("copilot socket namespace ready (/copilot)");

    bootState.set("sockets", "ready");
}

function startBackgroundWorkers() {
    step("starting notification queue worker");
    require("./services/notificationQueueService").startWorker();
    bootState.set("notificationWorker", "ready");
    step("notification queue worker started");
}

async function bootstrap() {
    let app;
    try {
        app = await loadApplication();
    } catch (error) {
        bootState.fail("app", error);
        console.error("[boot] Application failed to load:", error);
        return; // keep serving /api/health so the failure is visible
    }

    try {
        initSockets(app);
    } catch (error) {
        bootState.fail("sockets", error);
        console.error("[boot] Socket initialization failed:", error);
    }

    try {
        startBackgroundWorkers();
    } catch (error) {
        bootState.fail("notificationWorker", error);
        console.error("[boot] Notification worker failed to start:", error);
    }

    step("startup complete");
}

// ------------------------------------------------------------
// Listen immediately, then initialize everything else.
// ------------------------------------------------------------
httpServer.on("error", (error) => {
    console.error(`[boot] HTTP server error on port ${PORT}:`, error.message);
    process.exit(1);
});

httpServer.listen(PORT, HOST, () => {
    bootState.set("http", "up");
    console.log("==============================================");
    console.log(`Thinkz LMS Backend running on port ${PORT}`);
    console.log(`Health:  http://localhost:${PORT}/api/health`);
    console.log(`Swagger: http://localhost:${PORT}/api-docs`);
    console.log("==============================================");
    step("listening; loading application in the background");
    bootstrap();
});

module.exports = httpServer;
