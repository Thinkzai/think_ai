// J23: /health, /health/live and /health/ready over the real routes. Providers
// are faked: a local TCP server plays Redis, fetch is stubbed for SendGrid,
// Twilio and Judge0, and the S3 client module is replaced. No network needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const express = require("express");

// ---- fake S3 client (installed before the health service loads it)
let s3Behaviour = "ok";
let s3Calls = 0;
require.cache[require.resolve("@aws-sdk/client-s3")] = {
    id: "s3-fake",
    loaded: true,
    exports: {
        HeadBucketCommand: class { constructor(input) { this.input = input; } },
        S3Client: class {
            async send(command) {
                s3Calls++;
                if (s3Behaviour === "ok") return {};
                const error = new Error("S3 says no");
                error.$metadata = { httpStatusCode: s3Behaviour };
                throw error;
            }
            destroy() {}
        },
    },
};

const prisma = require("./config/database");
const health = require("./services/healthService");
const healthRoutes = require("./routes/healthRoutes");

const SERVICE_ENV = ["REDIS_URL", "REDIS_HOST", "AWS_S3_BUCKET", "LMS_CERTIFICATE_BUCKET", "SENDGRID_API_KEY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "JUDGE0_URL", "JUDGE0_API_URL", "JUDGE0_AUTH_TOKEN", "HEALTH_REQUIRED", "HEALTH_CACHE_MS"];
const savedEnv = Object.fromEntries(SERVICE_ENV.map((k) => [k, process.env[k]]));

let dbBehaviour;
prisma.$queryRaw = async () => {
    if (dbBehaviour === "down") throw new Error("Can't reach database server at db.internal:5432");
    return [{ "?column?": 1 }];
};

// ---- stubbed fetch for the HTTP providers; the test's own calls go to the real fetch
const realFetch = global.fetch;
let providers;
let providerCalls;
global.fetch = async (url, options = {}) => {
    const u = String(url);
    if (u.startsWith("http://127.0.0.1")) return realFetch(url, options);
    providerCalls.push({ url: u, headers: options.headers });
    const host = new URL(u).hostname;
    const answer = providers[host];
    if (answer === "hang") {
        return new Promise((_, reject) => options.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    }
    if (answer === "refused") throw new TypeError("fetch failed");
    const [status, body] = answer || [200, {}];
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
};

// ---- fake Redis: replies +PONG, checks AUTH when a password is set
function fakeRedis({ password, silent = false } = {}) {
    const server = net.createServer((socket) => {
        socket.on("data", (chunk) => {
            if (silent) return;
            const text = chunk.toString();
            let out = "";
            if (text.includes("AUTH")) out += password && text.includes(password) ? "+OK\r\n" : "-WRONGPASS invalid username-password pair\r\n";
            if (text.includes("PING") && !out.startsWith("-")) out += "+PONG\r\n";
            socket.write(out);
        });
    });
    return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

let base;
let server;
test.before(async () => {
    await prisma.$connect().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    const app = express();
    app.use(healthRoutes);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
    global.fetch = realFetch;
    for (const [k, v] of Object.entries(savedEnv)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    await new Promise((resolve) => server.close(resolve));
});
test.beforeEach(() => {
    for (const k of SERVICE_ENV) delete process.env[k];
    dbBehaviour = "up";
    s3Behaviour = "ok";
    s3Calls = 0;
    providers = {};
    providerCalls = [];
    health._reset();
});

async function get(path) {
    const started = Date.now();
    const res = await realFetch(`${base}${path}`);
    return { status: res.status, ms: Date.now() - started, cacheControl: res.headers.get("cache-control"), body: await res.json() };
}
function configureAll() {
    process.env.AWS_S3_BUCKET = "thinkz-media";
    process.env.SENDGRID_API_KEY = "SG.secret-sendgrid-key";
    process.env.TWILIO_ACCOUNT_SID = "AC123";
    process.env.TWILIO_AUTH_TOKEN = "secret-twilio-token";
    process.env.JUDGE0_URL = "https://judge0.example.test/";
    process.env.JUDGE0_AUTH_TOKEN = "secret-judge0-token";
    providers["api.twilio.com"] = [200, { sid: "AC123", status: "active" }];
}
const quiet = async (fn) => {
    const { warn, info } = console;
    const lines = [];
    console.warn = (...a) => lines.push(a.join(" "));
    console.info = (...a) => lines.push(a.join(" "));
    try {
        await fn();
    } finally {
        Object.assign(console, { warn, info });
    }
    return lines;
};

// ---------------- status codes ----------------

test("TC-J23-01: only the database configured -> healthy 200, others not_configured, not cached by proxies", async () => {
    const r = await get("/health");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, "healthy");
    assert.equal(r.body.checks.database.status, "up");
    for (const name of ["redis", "s3", "sendgrid", "twilio", "judge0"]) assert.equal(r.body.checks[name].status, "not_configured", name);
    assert.deepEqual({ up: r.body.summary.up, down: r.body.summary.down, notConfigured: r.body.summary.notConfigured }, { up: 1, down: 0, notConfigured: 5 });
    assert.equal(r.cacheControl, "no-store");
    assert.ok(r.body.system.uptimeSeconds >= 0 && r.body.system.memoryMb.rss > 0);
    assert.equal(typeof r.body.responseTimeMs, "number");
});

test("TC-J23-02: everything configured and up -> healthy, with the right credentials sent", async () => {
    configureAll();
    const redis = await fakeRedis();
    process.env.REDIS_URL = `redis://127.0.0.1:${redis.address().port}`;
    try {
        const r = await get("/health");
        assert.equal(r.status, 200, JSON.stringify(r.body.checks));
        assert.equal(r.body.summary.up, 6);
        const byHost = Object.fromEntries(providerCalls.map((c) => [new URL(c.url).hostname, c]));
        assert.equal(byHost["api.sendgrid.com"].headers.Authorization, "Bearer SG.secret-sendgrid-key");
        assert.equal(byHost["api.twilio.com"].headers.Authorization, `Basic ${Buffer.from("AC123:secret-twilio-token").toString("base64")}`);
        assert.equal(byHost["judge0.example.test"].url, "https://judge0.example.test/about", "no double slash");
        assert.equal(byHost["judge0.example.test"].headers["X-Auth-Token"], "secret-judge0-token");
        assert.equal(s3Calls, 1);
    } finally {
        redis.close();
    }
});

test("TC-J23-03: an optional dependency down -> 503 degraded, the reason is shown, secrets are not", async () => {
    configureAll();
    providers["api.sendgrid.com"] = [401, { errors: [{ message: "bad key" }] }];
    let r;
    const logs = await quiet(async () => (r = await get("/health")));
    assert.equal(r.status, 503);
    assert.equal(r.body.status, "degraded");
    assert.deepEqual({ status: r.body.checks.sendgrid.status, error: r.body.checks.sendgrid.error }, { status: "down", error: "credentials rejected (HTTP 401)" });
    assert.equal(r.body.checks.twilio.status, "up");
    const text = JSON.stringify(r.body);
    for (const secret of ["secret-sendgrid-key", "secret-twilio-token", "secret-judge0-token", "thinkz-media", "judge0.example.test"]) assert.ok(!text.includes(secret), secret);
    assert.ok(logs.some((l) => l.includes("[health] sendgrid is DOWN")), logs.join("\n"));
});

test("TC-J23-04: database down -> 503 unhealthy and not ready, without the DB host in the reply", async () => {
    dbBehaviour = "down";
    let r, ready;
    await quiet(async () => {
        r = await get("/health");
        ready = await get("/health/ready");
    });
    assert.equal(r.status, 503);
    assert.equal(r.body.status, "unhealthy");
    assert.equal(r.body.checks.database.error, "query failed");
    assert.ok(!JSON.stringify(r.body).includes("db.internal"));
    assert.equal(ready.status, 503);
    assert.deepEqual(ready.body.checks, { app: "up", database: "down" });
});

// ---------------- response time ----------------

test("TC-J23-05: a hanging provider is cut off, so the report still answers in under 500 ms", async () => {
    configureAll();
    providers["judge0.example.test"] = "hang";
    providers["api.sendgrid.com"] = "hang";
    const silent = await fakeRedis({ silent: true });
    process.env.REDIS_URL = `redis://127.0.0.1:${silent.address().port}`;
    try {
        let r;
        await quiet(async () => (r = await get("/health")));
        assert.ok(r.ms < 500, `took ${r.ms} ms`);
        assert.equal(r.status, 503);
        for (const name of ["judge0", "sendgrid", "redis"]) {
            assert.equal(r.body.checks[name].status, "down", name);
            assert.match(r.body.checks[name].error, /timed out/, name);
        }
        assert.equal(r.body.checks.database.status, "up");
    } finally {
        silent.close();
    }
});

test("TC-J23-06: unreachable providers fail fast with a plain reason", async () => {
    process.env.JUDGE0_URL = "https://judge0.example.test";
    providers["judge0.example.test"] = "refused";
    process.env.REDIS_URL = "redis://127.0.0.1:1"; // nothing listens on port 1
    let r;
    await quiet(async () => (r = await get("/health")));
    assert.equal(r.body.checks.judge0.error, "could not connect");
    assert.equal(r.body.checks.redis.error, "could not connect");
});

// ---------------- each provider ----------------

test("TC-J23-07: Redis with a password - right password is up, wrong one is 'authentication failed'", async () => {
    const redis = await fakeRedis({ password: "s3cret" });
    const port = redis.address().port;
    try {
        process.env.REDIS_URL = `redis://:s3cret@127.0.0.1:${port}`;
        assert.equal((await health.runCheck("redis", { fresh: true })).status, "up");
        process.env.REDIS_URL = `redis://:wrong@127.0.0.1:${port}`;
        let bad;
        await quiet(async () => (bad = await health.runCheck("redis", { fresh: true })));
        assert.deepEqual({ status: bad.status, error: bad.error }, { status: "down", error: "authentication failed" });
        delete process.env.REDIS_URL;
        process.env.REDIS_HOST = "127.0.0.1";
        process.env.REDIS_PORT = String(port);
        process.env.REDIS_PASSWORD = "s3cret";
        assert.equal((await health.runCheck("redis", { fresh: true })).status, "up", "REDIS_HOST/PORT/PASSWORD also work");
    } finally {
        delete process.env.REDIS_PORT;
        delete process.env.REDIS_PASSWORD;
        redis.close();
    }
});

test("TC-J23-08: S3 errors are explained; Twilio suspended accounts count as down", async () => {
    process.env.AWS_S3_BUCKET = "thinkz-media";
    await quiet(async () => {
        s3Behaviour = 404;
        assert.equal((await health.runCheck("s3", { fresh: true })).error, "bucket not found");
        s3Behaviour = 403;
        assert.equal((await health.runCheck("s3", { fresh: true })).error, "access denied to the bucket");
        process.env.TWILIO_ACCOUNT_SID = "AC1";
        process.env.TWILIO_AUTH_TOKEN = "t";
        providers["api.twilio.com"] = [200, { status: "suspended" }];
        assert.equal((await health.runCheck("twilio", { fresh: true })).error, "account is suspended");
    });
});

// ---------------- caching and load ----------------

test("TC-J23-09: third-party results are cached; the database is checked every time; parallel calls share one check", async () => {
    process.env.SENDGRID_API_KEY = "SG.x";
    let dbCalls = 0;
    const original = prisma.$queryRaw;
    prisma.$queryRaw = async (...a) => (dbCalls++, original(...a));
    try {
        await Promise.all([get("/health"), get("/health"), get("/health")]);
        assert.equal(providerCalls.length, 1, "three parallel requests -> one SendGrid call");
        const again = await get("/health");
        assert.equal(providerCalls.length, 1, "cached");
        assert.equal(again.body.checks.sendgrid.cached, true);
        assert.equal(dbCalls, 4, "database checked on each request");
    } finally {
        prisma.$queryRaw = original;
    }
});

test("TC-J23-10: a failure is cached only briefly, and recovery is logged once", async () => {
    process.env.SENDGRID_API_KEY = "SG.x";
    providers["api.sendgrid.com"] = [503, {}];
    const logs = await quiet(async () => {
        assert.equal((await health.runCheck("sendgrid")).status, "down");
        assert.equal((await health.runCheck("sendgrid")).cached, true);
        providers["api.sendgrid.com"] = [200, {}];
        assert.equal((await health.runCheck("sendgrid", { fresh: true })).status, "up");
        await health.runCheck("sendgrid", { fresh: true });
    });
    assert.deepEqual(logs.map((l) => l.replace(/\(\d+ ms\)/, "(n ms)")), ["[health] sendgrid is DOWN: unexpected response (HTTP 503)", "[health] sendgrid recovered (n ms)"]);
});

test("TC-J23-11: HEALTH_REQUIRED makes a dependency decide health, even when it is not configured", async () => {
    process.env.HEALTH_REQUIRED = "redis, unknownthing";
    const r = await get("/health");
    assert.equal(r.status, 503);
    assert.equal(r.body.status, "unhealthy");
    assert.deepEqual(r.body.checks.redis, { status: "down", error: "required but not configured" });
});

// ---------------- live / ready / aliases ----------------

test("TC-J23-12: live and ready answer 200; /api/v1 aliases work", async () => {
    configureAll();
    providers["api.sendgrid.com"] = [500, {}];
    let live, ready, v1;
    await quiet(async () => {
        live = await get("/health/live");
        ready = await get("/health/ready");
        v1 = await get("/api/v1/health");
    });
    assert.equal(live.status, 200);
    assert.equal(live.body.status, "alive");
    assert.equal(ready.status, 200, "a SendGrid outage does not take the instance out of the load balancer");
    assert.deepEqual(ready.body.checks, { app: "up", database: "up" });
    assert.equal(ready.cacheControl, "no-store");
    assert.equal(v1.status, 503);
    assert.equal(v1.body.status, "degraded");
    assert.equal((await get("/api/v1/health/ready")).status, 200);
});
