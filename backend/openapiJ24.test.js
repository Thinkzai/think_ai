// J24: the OpenAPI document covers every route the app registers, is valid,
// and carries the guides, examples and error code registry. No database needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const request = require("supertest");

// Same setup as backendStartup.test.js: real routes, stubbed database.
const databasePath = require.resolve("./config/database");
require.cache[databasePath] = { id: databasePath, filename: databasePath, loaded: true, exports: {} };
process.env.ACCESS_TOKEN_SECRET ||= "j24-docs-test";
require("dotenv").config = () => ({ parsed: {} });

// Record the path each route / router was registered with, so the test can list them.
const Router = require("router");
const originalRoute = Router.prototype.route;
const originalUse = Router.prototype.use;
Router.prototype.route = function (p) {
    const route = originalRoute.apply(this, arguments);
    this.stack[this.stack.length - 1].__path = p;
    return route;
};
Router.prototype.use = function (p) {
    const before = this.stack.length;
    const result = originalUse.apply(this, arguments);
    const mount = typeof p === "string" || Array.isArray(p) ? p : "/";
    for (let i = before; i < this.stack.length; i++) this.stack[i].__path = mount;
    return result;
};

const app = require("./app");
const docs = require("./docs/openapi");
const { ERROR_CODES, BY_CODE, NOT_HTTP_ERRORS } = require("./docs/openapi/errorCodes");

const METHODS = docs.METHODS;
let spec;
test.before(async () => {
    spec = (await request(app).get("/api/openapi.json").expect(200)).body;
});

function registeredRoutes() {
    const out = new Map();
    const join = (a, b) => `${a}/${b}`.replace(/\/+/g, "/").replace(/(.)\/$/, "$1");
    const walk = (stack, prefix) => {
        for (const layer of stack) {
            for (const p of [].concat(layer.__path ?? "/")) {
                if (typeof p !== "string") continue;
                if (layer.route) {
                    for (const m of Object.keys(layer.route.methods)) if (METHODS.includes(m)) out.set(`${m} ${join(prefix, p)}`, true);
                } else if (layer.handle?.stack) walk(layer.handle.stack, join(prefix, p));
            }
        }
    };
    walk((app.router || app._router).stack, "");
    return [...out.keys()];
}
const toTemplate = (p) => p.replace(/:(\w+)\??/g, "{$1}");
const shape = (key) => key.replace(/\{[^}]+\}/g, "{}");
function* operations() {
    for (const [p, item] of Object.entries(spec.paths)) for (const m of METHODS) if (item[m]) yield [m, p, item[m]];
}

// ---------------- completeness ----------------

test("TC-J24-01: every route the app registers is documented (directly or as x-also-served-at)", () => {
    const documented = new Set();
    for (const [m, p, op] of operations()) {
        documented.add(shape(`${m} ${p}`));
        for (const alias of op["x-also-served-at"] || []) documented.add(shape(`${m} ${alias}`));
    }
    const routes = registeredRoutes();
    assert.ok(routes.length > 300, `found ${routes.length} routes`);
    const missing = routes.filter((r) => !documented.has(shape(toTemplate(r))));
    assert.deepEqual(missing, [], `Undocumented routes - add them to a route's @swagger block or docs/openapi/paths/*.yaml:\n${missing.join("\n")}`);
});

test("TC-J24-02: every x-also-served-at path really exists in the router", () => {
    let count = 0;
    for (const [m, , op] of operations()) {
        for (const alias of op["x-also-served-at"] || []) {
            count++;
            assert.ok(docs.isRouted(app, m, alias.replace(/\{[^}]+\}/g, "1")), `${m} ${alias}`);
        }
    }
    assert.ok(count > 30, `aliases listed: ${count}`);
    assert.equal(docs.isRouted(app, "get", "/api/v1/this/does/not/exist"), false);
});

// ---------------- validity and quality ----------------

test("TC-J24-03: the document is valid OpenAPI 3", async () => {
    const SwaggerParser = require("@apidevtools/swagger-parser");
    await SwaggerParser.validate(JSON.parse(JSON.stringify(spec)));
    assert.match(spec.openapi, /^3\./);
});

test("TC-J24-04: each operation has a summary, a known tag, a unique operationId and responses; secured ones document 401", () => {
    const ids = new Set();
    const tags = new Set(spec.tags.map((t) => t.name));
    let secured = 0;
    for (const [m, p, op] of operations()) {
        const where = `${m.toUpperCase()} ${p}`;
        assert.ok(op.summary && op.summary.length > 5, `summary: ${where}`);
        assert.ok(op.tags?.length && op.tags.every((t) => tags.has(t)), `tags: ${where}`);
        assert.ok(op.operationId && !ids.has(op.operationId), `operationId: ${where}`);
        ids.add(op.operationId);
        assert.ok(Object.keys(op.responses || {}).length, `responses: ${where}`);
        if (op.security?.length) {
            secured++;
            assert.ok(op.responses["401"], `401: ${where}`);
        }
    }
    assert.ok(secured > 150);
    assert.ok(spec.tags.every((t) => t.description), "every tag is described");
});

test("TC-J24-05: every J-task endpoint (J7-J23) has a success example", () => {
    const nonJson = ["/api/v1/payments/razorpay/callback", "/api/v1/payments/razorpay/done"]; // form post / HTML redirect
    // The J-task route files; their own JSDoc lists exactly the J-task operations.
    const jTaskFiles = [
        "routes/authRoutes.js", "routes/sessionRoutes.js", "routes/courseCatalogRoutes.js",
        "routes/enrollmentApiRoutes.js", "routes/assessmentApiRoutes.js", "src/routes/paymentApiRoutes.js",
        "routes/notificationApiRoutes.js", "routes/forumApiRoutes.js", "routes/userManagementRoutes.js",
        "routes/analyticsApiRoutes.js", "routes/healthRoutes.js", "routes/mfaRoutes.js",
        "routes/adminRbacRoutes.js",
        "routes/certificateRoutes.js",
        "routes/attendanceRoutes.js",
        "routes/adminAuditLogRoutes.js",
    ].map((f) => path.join(__dirname, f));
    const jPaths = require("swagger-jsdoc")({ definition: { openapi: "3.0.3", info: { title: "j", version: "1" } }, apis: jTaskFiles }).paths || {};
    const jOps = [];
    for (const [p, item] of Object.entries(jPaths)) for (const m of METHODS) if (item[m]) jOps.push([m, p]);
    const missing = [];
    let checked = 0;
    for (const [m, p] of jOps) {
        if (nonJson.includes(p)) continue;
        const op = spec.paths[p] && spec.paths[p][m];
        if (!op) { missing.push(`${m.toUpperCase()} ${p} (not in spec)`); continue; }
        checked++;
        const ok = Object.entries(op.responses).some(([status, res]) => status.startsWith("2") && (res.$ref || /"examples?"/.test(JSON.stringify(res))));
        if (!ok) missing.push(`${m.toUpperCase()} ${p}`);
    }
    assert.ok(checked > 80, `J-task operations checked: ${checked}`);
    assert.deepEqual(missing, []);
});

test("TC-J24-06: the introduction has the auth flow, pagination, caching, rate limit and error code guides", () => {
    const d = spec.info.description;
    for (const heading of ["## Authentication flow", "## Pagination", "## Caching", "## Rate limits", "## Error codes", "## Versioning and paths"]) assert.ok(d.includes(heading), heading);
    for (const code of ["VALIDATION_ERROR", "REFRESH_TOKEN_REUSED", "RATE_LIMITED"]) assert.ok(d.includes(`\`${code}\``), code);
    assert.ok(spec.components.responses.Unauthorized.content["application/json"].example.code === "AUTH_REQUIRED");
});

// ---------------- error code registry ----------------

test("TC-J24-07: the error code registry is unique, uses error statuses, and is served as JSON", async () => {
    const codes = ERROR_CODES.map((e) => e.code);
    assert.equal(new Set(codes).size, codes.length, "no duplicates");
    for (const e of ERROR_CODES) {
        assert.ok(e.status >= 400 && e.status <= 599, `${e.code} status`);
        assert.ok(e.meaning && e.action && e.group, `${e.code} text`);
    }
    const r = await request(app).get("/api/docs/error-codes").expect(200);
    assert.equal(r.body.meta.total, ERROR_CODES.length);
    assert.deepEqual(r.body.data.find((e) => e.code === "AUTH_REQUIRED"), BY_CODE.AUTH_REQUIRED);
});

test("TC-J24-08: every error code the API returns is in the registry", () => {
    const dirs = ["routes", "controllers", "services", "middleware", "lms", "src/routes", "src/controllers", "src/services", "src/live", "src/middleware", "config"];
    const files = [];
    const walk = (dir) => {
        if (!fs.existsSync(dir)) return;
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
                if (!/^(tests?|scripts|fixtures|node_modules)$/.test(entry.name)) walk(full);
            } else if (entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) files.push(full);
        }
    };
    for (const d of dirs) walk(path.join(__dirname, d));
    const ignored = new Set(Object.values(NOT_HTTP_ERRORS).flat());
    const found = new Map();
    for (const file of files) {
        const text = fs.readFileSync(file, "utf8");
        for (const re of [/\bcode:\s*["'`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)["'`]/g, /,\s*[45]\d\d\s*,\s*["']([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)["']/g]) {
            for (const m of text.matchAll(re)) if (!found.has(m[1])) found.set(m[1], path.relative(__dirname, file));
        }
    }
    assert.ok(found.size > 60, `codes found: ${found.size}`);
    const missing = [...found].filter(([code]) => !BY_CODE[code] && !ignored.has(code)).map(([code, file]) => `${code} (${file})`);
    assert.deepEqual(missing, [], `Add these to docs/openapi/errorCodes.js:\n${missing.join("\n")}`);
});

// ---------------- examples and UI ----------------

test("TC-J24-09: captured examples contain no tokens, provider keys or private emails", () => {
    const file = path.join(__dirname, "docs/openapi/examples.json");
    const text = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(text, /eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/, "JWT");
    assert.doesNotMatch(text, /rzp_(test|live)_[A-Za-z0-9]{4,}|sk_(test|live)_[A-Za-z0-9]{4,}|SG\.[A-Za-z0-9_-]{10,}|AKIA[0-9A-Z]{12,}/, "provider key");
    const emails = text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) || [];
    const allowed = /@(example\.(com|org)|thinkzai\.com)$|^(instructordemo|tademo)@gmail\.com$/;
    assert.deepEqual(emails.filter((e) => !allowed.test(e)), []);
    const examples = JSON.parse(text);
    assert.ok(Object.keys(examples).length > 100, "captured examples present");
});

test("TC-J24-10: Swagger UI is served with the new title; the error code route and spec are public", async () => {
    const page = await request(app).get("/api-docs/").expect(200);
    assert.match(page.text, /Thinkz AI LMS API/);
    const init = await request(app).get("/api-docs/swagger-ui-init.js").expect(200);
    assert.match(init.text, /persistAuthorization/);
    assert.match(init.text, /\/api\/v1\/analytics\/dashboard/);
    assert.equal(spec.info.title, "Thinkz AI LMS API");
    assert.equal(spec.servers[0].url, "/");
});
