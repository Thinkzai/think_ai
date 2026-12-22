const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const path = require("path");

const swaggerUi = require("swagger-ui-express");
const bootState = require("./config/bootState");
// swagger-jsdoc is loaded lazily on the first /api-docs request (TC-001):
// importing it and scanning every route file cost ~1.5s+ of startup.

// ============================================================
// ROUTES
// ============================================================

const authRoutes = require("./routes/authRoutes");
const adminUsersRoutes = require("./routes/adminUsers");
const roleRoutes = require("./routes/roleMatrix");

const courseRoutes = require("./routes/courseRoutes");
const courseCatalogRoutes = require("./routes/courseCatalogRoutes");
const batchRoutes = require("./routes/batchRoutes");
const enrollmentRoutes = require("./routes/enrollmentRoutes");
const enrollmentApiRoutes = require("./routes/enrollmentApiRoutes");

const moduleRoutes = require("./routes/moduleRoutes");
const lessonRoutes = require("./routes/lessonRoutes");
const lessonProgressRoutes = require("./routes/lessonProgressRoutes");

const certificateRoutes = require("./routes/certificateRoutes");
const assessmentRoutes = require("./routes/assessmentRoutes");
const assessmentApiRoutes = require("./routes/assessmentApiRoutes");
const codeExecutionRoutes = require("./routes/codeExecutionRoutes");
const attendanceRoutes = require("./routes/attendanceRoutes");
const taRoutes = require("./routes/taRoutes");
const instructorControlRoutes = require("./routes/instructorControlRoutes");

const auditLogRoutes = require("./routes/auditLog");
const analyticsRoutes = require("./routes/analytics");

const notificationPreferenceRoutes =
    require("./routes/notificationPreferences");

const adminCodingQuestionRoutes =
    require("./routes/adminCodingQuestionRoutes");

const demoRoutes = require("./routes/demoRoutes");

// Optional broader project routes
const sessionRoutes = require("./routes/sessionRoutes");
// The Prisma Live Studio module supports chat, polls, attendees and breakout
// rooms. The older Mongo-only route only exposed join and polling.
const studioRoutes = require("./src/routes/studioRoutes");

// ============================================================
// SESSION / PASSPORT
// ============================================================

// Google OAuth via passport is opt-in: it is only loaded when its
// credentials and a real session secret are configured. Without them
// the strategy constructor throws, so it must not load unconditionally.
const googleOAuthEnabled = Boolean(
    process.env.GOOGLE_CLIENT_ID &&
    process.env.GOOGLE_CLIENT_SECRET &&
    process.env.SESSION_SECRET
);

// ============================================================
// DATABASE CONFIG
// ============================================================

require("./config/db");

// ============================================================
// APP
// ============================================================

const app = express();

// ============================================================
// GLOBAL MIDDLEWARE
// ============================================================

app.use(cors({origin: '*'}));

app.use(
    express.json({
        limit: "1mb",
        // Payment webhook signatures are computed over the exact raw bytes,
        // so keep them for webhook routes only.
        verify: (req, res, buf) => {
            if (req.originalUrl.includes("/payments/webhooks/") || req.originalUrl.startsWith("/api/webhooks/")) {
                req.rawBody = Buffer.from(buf);
            }
        }
    })
);

app.use(
    express.urlencoded({
        extended: true
    })
);

app.use(morgan("dev", {
    // Local signed PDF capabilities must not be recorded in URL logs.
    // J23: load balancer health polls (/health/live, /health/ready) would flood the log.
    skip: req => /^\/api\/lms\/certificates\/\d+\/pdf(?:\?|$)/.test(req.originalUrl) || /^\/health\/(?:live|ready)(?:\?|$)/.test(req.originalUrl)
}));

// ============================================================
// SESSION
// ============================================================

if (googleOAuthEnabled) {
    const session = require("express-session");
    const passport = require("passport");
    require("./config/passport");

    app.use(
        session({
            secret: process.env.SESSION_SECRET,
            resave: false,
            saveUninitialized: false
        })
    );

    app.use(passport.initialize());
    app.use(passport.session());
}

// ============================================================
// SWAGGER
// ============================================================

const swaggerOptions = {
    definition: {
        openapi: "3.0.0",

        info: {
            title: "Thinkz LMS API",
            version: "1.0.0",
            description:
                "Course, Batch, Enrollment, Assessment, Code Execution, Certificate and Live Studio APIs"
        },

        // Relative URL so Swagger "Try it out" calls the server that served
        // /api-docs, on any host or port (J-09).
        servers: [
            {
                url: "/",
                description: "This server"
            }
        ],

        // ====================================================
        // JWT AUTHENTICATION
        // ====================================================

        components: {
            securitySchemes: {
                bearerAuth: {
                    type: "http",
                    scheme: "bearer",
                    bearerFormat: "JWT"
                }
            }
        }
    },

    apis: [
        "./routes/*.js",
        // Payment routes live under src/ (Razorpay checkout + webhooks).
        "./src/routes/paymentRoutes.js",
        "./src/routes/paymentApiRoutes.js"
    ]
};

let swaggerSpecCache = null;

/** Builds (once) the merged OpenAPI spec: JSDoc from routes/*.js + LMS spec. */
function buildSwaggerSpec() {
    if (swaggerSpecCache) return swaggerSpecCache;
    const swaggerJsdoc = require("swagger-jsdoc");
    const spec = swaggerJsdoc(swaggerOptions);
    const patanSpec = require('./lms/openapi.json');
    Object.assign(spec.paths, patanSpec.paths);
    spec.components.schemas = {...spec.components.schemas, ...patanSpec.components.schemas};
    spec.servers = [{url:'/'}];
    swaggerSpecCache = spec;
    return spec;
}

let swaggerUiHandler = null;
app.use(
    "/api-docs",
    swaggerUi.serve,
    (req, res, next) => {
        if (!swaggerUiHandler) swaggerUiHandler = swaggerUi.setup(buildSwaggerSpec());
        return swaggerUiHandler(req, res, next);
    }
);

// Raw OpenAPI JSON (used by tooling and the TC-018 documentation check).
app.get("/api/openapi.json", (req, res) => res.json(buildSwaggerSpec()));

// ============================================================
// HEALTH CHECK
// ============================================================

app.get("/", (req, res) => {
    return res.status(200).json({
        success: true,
        message: "Thinkz LMS Backend Running Successfully"
    });
});

// J23: /health (dependency report), /health/live and /health/ready (ALB).
app.use(require("./routes/healthRoutes"));

// Same payload server.js serves while starting; "healthy" once the app is up.
// When the app is used without server.js (tests), the boot steps never run,
// so the app itself counts as ready.
app.get("/api/health", (req, res) => {
    const body = bootState.health();
    if (body.services.http === "pending") {
        body.status = "healthy";
        body.ready = true;
    }
    return res.status(body.status === "error" ? 503 : 200).json(body);
});

// ============================================================
// API ROUTES
// ============================================================

// Patan LMS routes must be mounted before legacy resource routes.
require("./lms").installLms(app);

app.use("/api/auth", authRoutes);
// J8: session routes declare "/sessions/..." paths, so mount at /api/v1 and /api
// (served as /api/v1/sessions/... and /api/sessions/...). Previously this was
// mounted at /api/sessions, which produced /api/sessions/sessions/... URLs.
app.use("/api/v1", sessionRoutes);
app.use("/api", sessionRoutes);
// RBAC matrix admin API (J-04). Mounted before the other /api/admin routers.
app.use("/api/admin/rbac", require("./routes/adminRbacRoutes"));
app.use("/api/admin", adminUsersRoutes);

app.use("/api/admin", adminCodingQuestionRoutes);

app.use("/api/roles", roleRoutes);

// J9 catalog routes first, so /api/courses/search is not read as /:id.
app.use("/api/courses", courseCatalogRoutes);
app.use("/api/courses", courseRoutes);

// Authenticated, account-scoped learner endpoints for the Android client.
// J12 checkout (intent, status, discount, refund) before the older payment router.
const paymentApi = require("./src/routes/paymentApiRoutes");
app.use("/api/payments", paymentApi.router);
app.use("/api/v1/payments", paymentApi.router);
app.use("/api/webhooks", paymentApi.webhookRouter);

app.use("/api/learner", require("./src/routes/learnerRoutes"));
app.use("/api/search", require("./src/routes/searchRoutes"));

app.use("/api/batches", batchRoutes);

// J10 enrollment API first; the legacy router keeps PUT /:id and its aliases.
app.use("/api/enrollments", enrollmentApiRoutes);
app.use("/api/enrollments", enrollmentRoutes);

app.use("/api/modules", moduleRoutes);

app.use("/api/lessons", lessonRoutes);

app.use("/api/lesson-progress", lessonProgressRoutes);

app.use("/api/certificates", certificateRoutes);

// NOTE: routes/certificateTemplateRoutes.js is intentionally NOT mounted: the
// Prisma schema has no CertificateTemplate model, so every call would 500.
// Mount it at /api/certificate-templates once that model + migration exist.

// J11 questions/results/analytics first; CRUD stays in assessmentRoutes.
app.use("/api/assessments", assessmentApiRoutes);
app.use("/api/assessments", assessmentRoutes);

app.use("/api/attendance", attendanceRoutes);

app.use("/api/ta", taRoutes);
app.use("/api/instructor-controls", instructorControlRoutes);

app.use("/api/code", codeExecutionRoutes);

app.use("/api/studio", studioRoutes);

app.use("/api/audit-logs", auditLogRoutes);

// J20 analytics first (dashboard, course-performance, enrollment-trends,
// student-engagement, copilot-usage); the older router keeps its own paths.
const analyticsApiRoutes = require("./routes/analyticsApiRoutes");
app.use("/api/v1/analytics", analyticsApiRoutes);
app.use("/api/analytics", analyticsApiRoutes);
app.use("/api/analytics", analyticsRoutes);

// J4: admin dashboard metrics (revenue, active learners, approvals, trend, activity).
app.use("/api/dashboard", require("./routes/dashboardRoutes"));

// J13 notification APIs. /api/v1 always needs a signed-in user; on /api the
// J13 router only takes signed-in LMS callers and numeric ids, everything else
// falls through to the older preference/forum routers unchanged.
const notificationApi = require("./routes/notificationApiRoutes");
app.use("/api/v1/notifications", notificationApi.v1Router);
app.use("/api/notifications", notificationApi.sharedRouter);
app.use("/api/v1/users", notificationApi.usersRouter);
app.use("/api/users", notificationApi.usersRouter);
// J17 user management (Admin; role from the database). On /api/users the older
// forum mention search still answers callers who are not admins.
const userManagementApi = require("./routes/userManagementRoutes");
app.use("/api/v1/users", userManagementApi.v1Router);
app.use("/api/users", userManagementApi.sharedRouter);
app.use("/api/notifications", notificationPreferenceRoutes);

// J14 forum APIs on the Postgres community tables. /api/forum is shared with the
// community router, which in local mock mode serves an in-memory demo forum, so
// J14 takes /api/forum only when the community itself runs on Postgres.
const forumApi = require("./routes/forumApiRoutes");
app.use("/api/v1/forum", forumApi.v1Router);
if (process.env.NODE_ENV === "production" || process.env.COMMUNITY_STORAGE === "postgres") {
    app.use("/api/forum", forumApi.sharedRouter);
}

app.use("/api/demo", demoRoutes);

// Voice (speech-to-text) proxy. Provider keys stay server-side.
app.use("/api/voice", require("./routes/voiceRoutes"));

// Thinkz Copilot (TC-003): chat (SSE), hint, generate. RBAC: copilot:access.
app.use("/api/copilot", require("./routes/copilotRoutes"));

// ============================================================
// STATIC CERTIFICATE FILES
// ============================================================

app.use(
    "/certificates",
    express.static(
        path.join(
            __dirname,
            "generated/certificates"
        )
    )
);

// ============================================================
// ADDITIONAL PROJECT ROUTES
// ============================================================

// Forum / Moderation / community routes:
// /api/discussions, /api/comments, /api/categories, /api/bookmarks,
// /api/notifications, /api/moderation, /api/tags, /api/live-studio.
// Content is seeded from the client-provided files under `data/`.
app.use("/api", require("./src/routes"));

// ============================================================
// 404 HANDLER
// ============================================================

app.use((req, res) => {
    return res.status(404).json({
        success: false,
        message:
            `Route not found: ${req.method} ${req.originalUrl}`
    });
});

// ============================================================
// GLOBAL ERROR HANDLER
// ============================================================

app.use((error, req, res, next) => {
    console.error("Global error:", error);

    if (res.headersSent) {
        return next(error);
    }

    return res.status(error.status || 500).json({
        success: false,
        message:
            error.message ||
            "Internal server error"
    });
});

// ============================================================
// EXPORT
// ============================================================

module.exports = app;
