// J24: builds the OpenAPI document served at /api-docs and /api/openapi.json.
//
// Sources, merged in this order:
//   1. @swagger JSDoc blocks in routes/*.js and the payment routes under src/
//   2. docs/openapi/paths/*.yaml (endpoints whose route files have no JSDoc)
//   3. lms/openapi.json (the Patan LMS module)
//   4. docs/openapi/examples.js (response examples captured from a running server)
// Then every operation gets: a tag, a unique operationId, standard error
// responses, and `x-also-served-at` listing the other paths the app really
// answers for it (checked against the Express router, so it never lists a
// path that does not exist). The guides and error code registry become the
// page introduction.
const fs = require("node:fs");
const path = require("node:path");
const { version } = require("../../package.json");
const errorCodes = require("./errorCodes");

const ROOT = path.join(__dirname, "..", "..");
const METHODS = ["get", "post", "put", "patch", "delete"];

// Prefix pairs that are mounted on the same router. Each documented path is tried
// with the other prefix; only paths the app actually routes are listed.
const ALIAS_PREFIXES = [
    ["/api/v1/", "/api/"],
    ["/api/studio/", "/api/live-studio/"],
    ["/api/admin/", "/api/assessments/admin/"],
    ["/health", "/api/v1/health"],
    ["/api/lms/progress/sync", "/api/progress/sync"],
    ["/api/lms/certificates/generate", "/api/certificates/generate"],
    ["/api/code/execute", "/api/code/run"],
];

const TAGS = [
    ["Authentication", "Sign up, sign in, tokens, email verification and password reset (J7). See **Authentication flow** above."],
    ["Users", "User management for admins: list, search, create, import CSV, change role or status (J17)."],
    ["Admin Users", "Older admin user endpoints kept for the current admin pages."],
    ["RBAC", "Role and permission matrix with overrides."],
    ["Audit Logs", "Every Admin change, recorded automatically, plus user, RBAC, attendance and MFA events: list, search, CSV/JSON export (J16)."],
    ["Courses", "Course records (older endpoints)."],
    ["Course Catalog", "Catalog, modules, lessons, media upload and publishing (J9)."],
    ["Modules", "Modules (older endpoints)."],
    ["Lessons", "Lessons (older endpoints)."],
    ["Lesson Progress", "Per-lesson progress for an enrollment."],
    ["Batches", "Batches (cohorts) of a course and seat allocation."],
    ["Enrollments", "Enroll, list, change status or access, payment sync (J10)."],
    ["Learner", "Mobile learner app: my enrollments, self-enroll, progress, search."],
    ["Assessments", "Assessments, attempts and submissions (J11 and older endpoints)."],
    ["Assessment Questions & Results", "Question bank, results and analytics per assessment (J11)."],
    ["Admin Coding Questions", "Coding questions and test cases. Also served under /api/assessments/admin."],
    ["Code Execution", "Run code with Judge0: practice runs, graded submissions, callbacks."],
    ["TA", "Grading queue and grading for TAs."],
    ["Attendance", "Automatic attendance from live classes (J18), corrections, CSV reports and the TA register."],
    ["Certificates", "Certificate eligibility, verification and download."],
    ["Certificate Templates", "Certificate designs."],
    ["Sessions", "Scheduled live classes: create, start, end, join tokens, attendance, recordings (J8)."],
    ["Live Studio", "In-class tools: chat, polls and breakout rooms. Served at /api/studio and /api/live-studio."],
    ["Payments", "Payment intents, discounts, refunds and webhooks (J12); Razorpay checkout; checkout simulator."],
    ["Notifications", "In-app notifications and preferences (J13), push device tokens."],
    ["Forum", "Forum threads, replies, votes, bookmarks, flags and search (J14)."],
    ["Community", "Discussion board used by the current web app: discussions, comments, categories, bookmarks."],
    ["Moderation", "Moderator tools: report queue, hide content, ban, mute, warn, audit log."],
    ["Analytics", "Dashboard KPIs, course performance, enrollment trends, engagement, Copilot usage (J20)."],
    ["Dashboard", "Role dashboards."],
    ["Copilot", "AI study assistant."],
    ["Voice", "Speech to text for Copilot."],
    ["ThinkZai LMS", "Patan LMS module (/api/lms): learner course player, attempts, code runs, certificates."],
    ["Health", "Health and monitoring (J23)."],
    ["Docs", "This documentation and the error code registry."],
];

// ---------------------------------------------------------------- route matching

/** Does the Express app have a handler for this method + concrete path? */
function isRouted(app, method, urlPath) {
    const stack = (app && (app.router || app._router) || {}).stack;
    if (!stack) return false;
    const walk = (layers, p) => {
        for (const layer of layers) {
            let match = null;
            if (layer.slash) match = { path: "" };
            else for (const fn of layer.matchers || []) if ((match = fn(p))) break;
            if (!match) continue;
            if (layer.route) {
                if (layer.route._handlesMethod(method)) return true;
            } else if (layer.handle && Array.isArray(layer.handle.stack)) {
                if (walk(layer.handle.stack, p.slice(match.path.length) || "/")) return true;
            }
        }
        return false;
    };
    return walk(stack, urlPath);
}
const sample = (p) => p.replace(/\{[^}]+\}/g, "1");

// ---------------------------------------------------------------- shared components

function errorResponse(description, code, message, extra = {}) {
    return {
        description,
        content: { "application/json": { schema: { $ref: "#/components/schemas/Error" }, example: { success: false, code, message, ...extra } } },
    };
}

const COMPONENTS = {
    schemas: {
        Error: {
            type: "object",
            required: ["success", "code", "message"],
            properties: {
                success: { type: "boolean", enum: [false] },
                code: { type: "string", description: "Stable error code; see the Error codes section", example: "VALIDATION_ERROR" },
                message: { type: "string", description: "Text for people; may change" },
                field: { type: "string", description: "Input that caused the error, when known" },
                details: { description: "Extra data for some errors" },
            },
        },
        Ok: { type: "object", properties: { success: { type: "boolean", example: true }, message: { type: "string" } } },
        PageMeta: {
            type: "object",
            properties: { page: { type: "integer", example: 1 }, limit: { type: "integer", example: 20 }, total: { type: "integer", example: 57 }, totalPages: { type: "integer", example: 3 } },
        },
        // Referenced by routes/adminUsers.js but never defined there.
        AdminUser: {
            type: "object",
            properties: {
                id: { type: "integer", example: 13 },
                name: { type: "string", example: "Demo Learner" },
                email: { type: "string", format: "email", example: "learner@example.com" },
                role: { type: "string", enum: ["Admin", "Instructor", "TA", "Learner"], example: "Learner" },
                status: { type: "string", enum: ["active", "inactive"], example: "active" },
                createdAt: { type: "string", format: "date-time" },
                updatedAt: { type: "string", format: "date-time" },
            },
        },
        ErrorCode: {
            type: "object",
            properties: { code: { type: "string" }, status: { type: "integer" }, group: { type: "string" }, meaning: { type: "string" }, action: { type: "string" } },
        },
    },
    responses: {
        Ok: { description: "Done", content: { "application/json": { schema: { $ref: "#/components/schemas/Ok" }, example: { success: true, message: "Done." } } } },
        BadRequest: errorResponse("Invalid input", "VALIDATION_ERROR", "email must be a valid email", { field: "email" }),
        Unauthorized: errorResponse("Missing, invalid or expired token", "AUTH_REQUIRED", "Please sign in to continue."),
        Forbidden: errorResponse("Signed in, but this role or account may not do this", "FORBIDDEN", "This operation requires an authorized role."),
        NotFound: errorResponse("Not found", "NOT_FOUND", "Not found."),
        Conflict: errorResponse("Conflicts with the current state", "DUPLICATE_RECORD", "A record with this value already exists."),
        RateLimited: errorResponse("Too many requests", "RATE_LIMITED", "Too many attempts. Please wait a few minutes and try again."),
        ServerError: errorResponse("Unexpected error (details are only in the server log)", "INTERNAL_ERROR", "Something went wrong. Please try again."),
        ServiceUnavailable: errorResponse("A required service is not configured or not reachable", "JITSI_NOT_CONFIGURED", "Video is not configured on this server."),
    },
    parameters: {
        IdPath: { in: "path", name: "id", required: true, schema: { type: "integer", minimum: 1 }, example: 1 },
        StringIdPath: { in: "path", name: "id", required: true, schema: { type: "string" } },
        Page: { in: "query", name: "page", schema: { type: "integer", minimum: 1, default: 1 } },
        Limit: { in: "query", name: "limit", schema: { type: "integer", minimum: 1, maximum: 100, default: 20 } },
    },
    requestBodies: {
        SessionInput: {
            required: true,
            content: {
                "application/json": {
                    schema: {
                        type: "object",
                        required: ["title"],
                        properties: {
                            title: { type: "string", minLength: 3, example: "Java OOP - Live Q&A" },
                            description: { type: "string" },
                            scheduledAt: { type: "string", format: "date-time", example: "2026-12-24T10:00:00Z" },
                            durationMinutes: { type: "integer", minimum: 5, maximum: 600, example: 60 },
                        },
                    },
                },
            },
        },
    },
};

// ---------------------------------------------------------------- build

function introduction() {
    const guides = fs.readFileSync(path.join(__dirname, "guides.md"), "utf8");
    return `${guides}\n${errorCodes.markdown()}\n`;
}

/** Captured examples (npm run docs:examples) overlaid with the hand-written ones. */
function loadExamples() {
    let captured = {};
    try {
        captured = JSON.parse(fs.readFileSync(path.join(__dirname, "examples.json"), "utf8"));
    } catch {
        // Not captured yet: hand-written examples still apply.
    }
    return { ...captured, ...require("./manualExamples") };
}

/**
 * @param {object} [options]
 * @param {import("express").Express} [options.app] used to list the other paths each operation is served at
 */
function buildSpec({ app } = {}) {
    const swaggerJsdoc = require("swagger-jsdoc");
    const spec = swaggerJsdoc({
        definition: {
            openapi: "3.0.3",
            info: { title: "Thinkz AI LMS API", version, description: introduction() },
            servers: [{ url: "/", description: "This server" }],
            components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT", description: "Access token from POST /api/auth/login" } } },
        },
        apis: [
            path.join(ROOT, "routes/*.js"),
            path.join(ROOT, "src/routes/paymentRoutes.js"),
            path.join(ROOT, "src/routes/paymentApiRoutes.js"),
            path.join(__dirname, "paths/*.yaml"),
        ].map((p) => p.replace(/\\/g, "/")),
    });

    const lms = require("../../lms/openapi.json");
    for (const [p, item] of Object.entries(lms.paths)) spec.paths[p] = { ...(spec.paths[p] || {}), ...item };
    spec.components = spec.components || {};
    for (const key of Object.keys(COMPONENTS)) spec.components[key] = { ...(spec.components[key] || {}), ...COMPONENTS[key] };
    spec.components.schemas = { ...spec.components.schemas, ...lms.components.schemas, ...COMPONENTS.schemas };

    const examples = loadExamples();
    const usedIds = new Set();
    const documented = new Set(Object.entries(spec.paths).flatMap(([p, item]) => METHODS.filter((m) => item[m]).map((m) => `${m} ${p}`)));

    for (const [p, item] of Object.entries(spec.paths)) {
        for (const method of METHODS) {
            const op = item[method];
            if (!op) continue;
            if (!op.tags || !op.tags.length) op.tags = [p.startsWith("/api/lms") ? "ThinkZai LMS" : "Other"];
            if (!op.summary) op.summary = `${method.toUpperCase()} ${p}`;

            let id = op.operationId || `${method}${p.replace(/\{([^}]+)\}/g, "By_$1").replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : ""))}`;
            while (usedIds.has(id)) id += "_";
            usedIds.add(id);
            op.operationId = id;

            op.responses = op.responses || {};
            const secured = Array.isArray(op.security) && op.security.length > 0;
            if (secured && !op.responses["401"]) op.responses["401"] = { $ref: "#/components/responses/Unauthorized" };
            if (p.startsWith("/api") && !op.responses["500"]) op.responses["500"] = { $ref: "#/components/responses/ServerError" };

            const example = examples[`${method.toUpperCase()} ${p}`];
            if (example) {
                const [status, body] = Array.isArray(example) ? example : [200, example];
                const res = (op.responses[status] = op.responses[status] || { description: "Success" });
                if (!res.$ref) {
                    res.content = res.content || {};
                    const json = (res.content["application/json"] = res.content["application/json"] || {});
                    if (json.example === undefined && !json.examples) json.example = body;
                }
            }

            if (app) {
                const also = [];
                for (const [a, b] of ALIAS_PREFIXES) {
                    for (const [from, to] of [[a, b], [b, a]]) {
                        if (!(p === from || p.startsWith(from.endsWith("/") ? from : `${from}/`))) continue;
                        const candidate = to + p.slice(from.length);
                        if (candidate === p || documented.has(`${method} ${candidate}`) || also.includes(candidate)) continue;
                        if (isRouted(app, method, sample(candidate))) also.push(candidate);
                    }
                }
                if (also.length) {
                    op["x-also-served-at"] = also;
                    const note = `Also served at: ${also.map((a) => `\`${a}\``).join(", ")}`;
                    if (!String(op.description || "").includes("Also served at")) op.description = op.description ? `${op.description}\n\n${note}` : note;
                }
            }
        }
    }

    const used = new Set(Object.values(spec.paths).flatMap((item) => METHODS.flatMap((m) => (item[m] ? item[m].tags : []))));
    const known = TAGS.map(([name]) => name);
    spec.tags = [
        ...TAGS.filter(([name]) => used.has(name)).map(([name, description]) => ({ name, description })),
        ...[...used].filter((t) => !known.includes(t)).sort().map((name) => ({ name })),
    ];
    // Sort paths so related endpoints sit together.
    spec.paths = Object.fromEntries(Object.entries(spec.paths).sort(([a], [b]) => a.localeCompare(b)));
    return spec;
}

/** Swagger UI page options. */
const UI_OPTIONS = {
    customSiteTitle: "Thinkz AI LMS API",
    swaggerOptions: {
        persistAuthorization: true,
        displayRequestDuration: true,
        docExpansion: "none",
        filter: true,
        tryItOutEnabled: false,
        defaultModelsExpandDepth: 0,
    },
};

module.exports = { buildSpec, isRouted, ALIAS_PREFIXES, TAGS, UI_OPTIONS, METHODS };
