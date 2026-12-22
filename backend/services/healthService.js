// J23: dependency health checks for GET /health.
//
// Every check runs in parallel with its own time limit, so the whole report
// comes back in under 500 ms even when a provider hangs. Third-party checks
// (SendGrid, Twilio, Judge0, S3, Redis) are cached for a short time so a load
// balancer polling every few seconds does not hammer those providers; the
// database is checked on every request because it is local and cheap.
//
// Status of one check:  up | down | not_configured
// Overall status:       healthy   - everything that is configured is up
//                       degraded  - an optional dependency is down
//                       unhealthy - the database (or a HEALTH_REQUIRED one) is down
const net = require("node:net");
const tls = require("node:tls");
const { monitorEventLoopDelay } = require("node:perf_hooks");
const prisma = require("../config/database");
const bootState = require("../config/bootState");
const { version } = require("../package.json");

const num = (name, fallback) => {
    const value = Number(process.env[name]);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
};
const TIMEOUT_MS = () => num("HEALTH_CHECK_TIMEOUT_MS", 400);
const CACHE_MS = () => num("HEALTH_CACHE_MS", 30000);
const env = (...names) => names.map((n) => String(process.env[n] || "").trim()).find(Boolean) || "";

/** Error raised by a check; the message is safe to show publicly (no hosts or keys). */
class CheckError extends Error {}

function withTimeout(promise, ms, controller) {
    let timer;
    return Promise.race([
        promise,
        new Promise((_, reject) => {
            timer = setTimeout(() => {
                controller?.abort();
                reject(new CheckError(`timed out after ${ms} ms`));
            }, ms);
        }),
    ]).finally(() => clearTimeout(timer));
}

async function httpCheck(url, { headers = {}, ok = (res) => res.ok, signal } = {}) {
    let res;
    try {
        res = await fetch(url, { headers, signal, redirect: "manual" });
    } catch (error) {
        if (error.name === "AbortError") throw new CheckError("timed out");
        throw new CheckError("could not connect");
    }
    if (res.status === 401 || res.status === 403) throw new CheckError(`credentials rejected (HTTP ${res.status})`);
    if (!(await ok(res))) throw new CheckError(`unexpected response (HTTP ${res.status})`);
}

// ---------------------------------------------------------------- the checks

const CHECKS = {
    database: {
        critical: true,
        cache: false,
        configured: () => true,
        run: async () => {
            try {
                await prisma.$queryRaw`SELECT 1`;
            } catch {
                throw new CheckError("query failed");
            }
        },
    },

    // Plain RESP over a socket: no Redis client package needed for a PING.
    redis: {
        configured: () => Boolean(env("REDIS_URL") || env("REDIS_HOST")),
        run: (signal) => {
            let host, port, secure, username, password;
            const url = env("REDIS_URL");
            if (url) {
                let parsed;
                try {
                    parsed = new URL(url);
                } catch {
                    throw new CheckError("REDIS_URL is not a valid URL");
                }
                host = parsed.hostname;
                port = Number(parsed.port || 6379);
                secure = parsed.protocol === "rediss:";
                username = decodeURIComponent(parsed.username || "");
                password = decodeURIComponent(parsed.password || "");
            } else {
                host = env("REDIS_HOST");
                port = Number(env("REDIS_PORT") || 6379);
                secure = env("REDIS_TLS") === "true";
                password = env("REDIS_PASSWORD");
            }
            const command = (...parts) => `*${parts.length}\r\n${parts.map((p) => `$${Buffer.byteLength(p)}\r\n${p}\r\n`).join("")}`;
            const auth = password ? (username ? command("AUTH", username, password) : command("AUTH", password)) : "";
            const expected = password ? 2 : 1;
            return new Promise((resolve, reject) => {
                const socket = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
                let buffer = "";
                const finish = (error) => {
                    socket.destroy();
                    error ? reject(error) : resolve();
                };
                signal.addEventListener("abort", () => finish(new CheckError("timed out")), { once: true });
                socket.once(secure ? "secureConnect" : "connect", () => socket.write(auth + command("PING")));
                socket.on("data", (chunk) => {
                    buffer += chunk.toString("utf8");
                    const lines = buffer.split("\r\n").filter(Boolean);
                    const failed = lines.find((l) => l.startsWith("-"));
                    if (failed) return finish(new CheckError(/auth|pass/i.test(failed) ? "authentication failed" : "Redis returned an error"));
                    if (lines.length >= expected) return lines.at(-1) === "+PONG" ? finish() : finish(new CheckError("unexpected reply to PING"));
                });
                socket.on("error", () => finish(new CheckError("could not connect")));
            });
        },
    },

    s3: {
        configured: () => Boolean(env("AWS_S3_BUCKET", "LMS_CERTIFICATE_BUCKET")),
        run: async (signal) => {
            const { S3Client, HeadBucketCommand } = require("@aws-sdk/client-s3");
            const client = new S3Client({ region: env("AWS_S3_REGION", "AWS_REGION") || "ap-south-1", maxAttempts: 1 });
            try {
                await client.send(new HeadBucketCommand({ Bucket: env("AWS_S3_BUCKET", "LMS_CERTIFICATE_BUCKET") }), { abortSignal: signal });
            } catch (error) {
                if (signal.aborted || error.name === "AbortError") throw new CheckError("timed out");
                const status = error.$metadata?.httpStatusCode;
                if (status === 403) throw new CheckError("access denied to the bucket");
                if (status === 404) throw new CheckError("bucket not found");
                if (error.name === "CredentialsProviderError") throw new CheckError("no AWS credentials");
                throw new CheckError(status ? `unexpected response (HTTP ${status})` : "could not connect");
            } finally {
                client.destroy();
            }
        },
    },

    sendgrid: {
        configured: () => Boolean(env("SENDGRID_API_KEY")),
        run: (signal) =>
            httpCheck("https://api.sendgrid.com/v3/scopes", { headers: { Authorization: `Bearer ${env("SENDGRID_API_KEY")}` }, signal }),
    },

    twilio: {
        configured: () => Boolean(env("TWILIO_ACCOUNT_SID") && env("TWILIO_AUTH_TOKEN")),
        run: (signal) => {
            const sid = env("TWILIO_ACCOUNT_SID");
            const basic = Buffer.from(`${sid}:${env("TWILIO_AUTH_TOKEN")}`).toString("base64");
            return httpCheck(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`, {
                headers: { Authorization: `Basic ${basic}` },
                signal,
                ok: async (res) => {
                    if (!res.ok) return false;
                    const body = await res.json().catch(() => ({}));
                    if (body.status && body.status !== "active") throw new CheckError(`account is ${body.status}`);
                    return true;
                },
            });
        },
    },

    judge0: {
        configured: () => Boolean(env("JUDGE0_URL", "JUDGE0_API_URL")),
        run: (signal) => {
            const base = env("JUDGE0_URL", "JUDGE0_API_URL").replace(/\/+$/, "");
            const token = env("JUDGE0_AUTH_TOKEN");
            return httpCheck(`${base}/about`, { headers: token ? { "X-Auth-Token": token } : {}, signal });
        },
    },
};

// ---------------------------------------------------------------- running, caching, logging

const failures = {}; // name -> failed checks since start
const cache = new Map(); // name -> { result, expires }
const inFlight = new Map(); // name -> Promise (concurrent requests share one check)
const lastStatus = new Map();

function logTransition(name, result) {
    const before = lastStatus.get(name);
    lastStatus.set(name, result.status);
    if (before === result.status || result.status === "not_configured") return;
    if (result.status === "down") console.warn(`[health] ${name} is DOWN: ${result.error}`);
    else if (before === "down") console.info(`[health] ${name} recovered (${result.latencyMs} ms)`);
}

async function runCheck(name, { fresh = false } = {}) {
    const check = CHECKS[name];
    if (!check.configured()) return { status: "not_configured" };
    const useCache = check.cache !== false && CACHE_MS() > 0;
    const hit = cache.get(name);
    if (useCache && !fresh && hit && hit.expires > Date.now()) return { ...hit.result, cached: true };
    if (inFlight.has(name)) return inFlight.get(name);

    const started = process.hrtime.bigint();
    const controller = new AbortController();
    const promise = withTimeout(Promise.resolve().then(() => check.run(controller.signal)), TIMEOUT_MS(), controller)
        .then(
            () => ({ status: "up" }),
            (error) => ({ status: "down", error: error instanceof CheckError ? error.message : "check failed" })
        )
        .then((result) => {
            result.latencyMs = Number((process.hrtime.bigint() - started) / 1000000n);
            if (result.status === "down") failures[name] = (failures[name] || 0) + 1;
            if (useCache) cache.set(name, { result, expires: Date.now() + (result.status === "up" ? CACHE_MS() : Math.min(CACHE_MS(), 5000)) });
            logTransition(name, result);
            return result;
        })
        .finally(() => inFlight.delete(name));
    inFlight.set(name, promise);
    return promise;
}

const loopDelay = monitorEventLoopDelay({ resolution: 20 });
loopDelay.enable();

function system() {
    const mem = process.memoryUsage();
    const mb = (bytes) => Math.round((bytes / 1048576) * 10) / 10;
    const ms = (ns) => Math.round((ns / 1e6) * 10) / 10;
    return {
        version,
        uptimeSeconds: Math.round(process.uptime()),
        memoryMb: { rss: mb(mem.rss), heapUsed: mb(mem.heapUsed), heapTotal: mb(mem.heapTotal) },
        eventLoopDelayMs: { mean: ms(loopDelay.mean || 0), p99: ms(loopDelay.percentile(99) || 0) },
    };
}

const required = () =>
    new Set(
        ["database", ...String(process.env.HEALTH_REQUIRED || "").split(",")]
            .map((s) => s.trim().toLowerCase())
            .filter((s) => s in CHECKS)
    );

/** Full report for GET /health. */
async function report({ fresh = false } = {}) {
    const started = Date.now();
    const names = Object.keys(CHECKS);
    const results = await Promise.all(names.map((n) => runCheck(n, { fresh })));
    const checks = Object.fromEntries(names.map((n, i) => [n, results[i]]));
    const must = required();
    // A required dependency that is not configured counts as down.
    for (const n of must) if (checks[n].status === "not_configured") checks[n] = { status: "down", error: "required but not configured" };

    const down = names.filter((n) => checks[n].status === "down");
    const status = down.some((n) => must.has(n)) ? "unhealthy" : down.length ? "degraded" : "healthy";
    return {
        status,
        service: "think-ai-backend",
        timestamp: new Date().toISOString(),
        responseTimeMs: Date.now() - started,
        checks,
        summary: {
            up: names.filter((n) => checks[n].status === "up").length,
            down: down.length,
            notConfigured: names.filter((n) => checks[n].status === "not_configured").length,
            failingSinceStart: { ...failures },
        },
        boot: bootState.health().services,
        system: system(),
    };
}

/** For a load balancer: is this instance able to serve traffic? Only the app and database matter. */
async function readiness() {
    const boot = bootState.health();
    const appLoaded = boot.services.app !== "error";
    const database = await runCheck("database");
    const ready = appLoaded && database.status === "up";
    return { status: ready ? "ready" : "not_ready", checks: { app: appLoaded ? "up" : "down", database: database.status }, timestamp: new Date().toISOString() };
}

function _reset() {
    cache.clear();
    inFlight.clear();
    lastStatus.clear();
    for (const key of Object.keys(failures)) delete failures[key];
}

module.exports = { report, readiness, runCheck, CHECKS, _reset };
