// J24: hand-written response examples for endpoints the capture script cannot call
// safely (they send emails, need Jitsi/Judge0 configured, or change real accounts).
// Shapes follow the controllers exactly; values are illustrative.
// Format: "METHOD /path": [status, body]. These win over docs/openapi/examples.json.
const user = { id: 13, email: "learner@example.com", name: "Demo Learner", role: "Learner", emailVerified: false };
const tokens = { token: "eyJhbGciOi…", refreshToken: "HEzVl-…", refreshTokenExpiresAt: "2027-01-21T05:47:46.861Z" };
const session = {
    id: "b8756f4b-713d-4c7d-980c-43681ba3077f",
    title: "Java OOP - Live Q&A",
    description: null,
    hostId: "2",
    status: "live",
    scheduledAt: "2026-12-24T10:00:00.000Z",
    durationMinutes: 60,
    startedAt: "2026-12-24T10:01:12.000Z",
    endedAt: null,
    room: "thinkz-b8756f4b-713d-4c7d-980c-43681ba3077f",
    hasRecording: false,
    attendeeCount: 0,
};
const joinToken = {
    sessionId: session.id,
    token: "eyJhbGciOi…",
    room: session.room,
    domain: "meet.thinkzai.com",
    url: `https://meet.thinkzai.com/${session.room}?jwt=eyJhbGciOi…`,
    moderator: false,
    expiresAt: "2026-12-24T12:01:12.000Z",
};
const preferences = {
    userId: 13,
    inAppEnabled: true,
    emailEnabled: true,
    pushEnabled: true,
    smsEnabled: false,
    categories: { courseUpdates: true, forumReplies: true, paymentAlerts: true, systemAnnouncements: false, liveSessions: true },
    isDefault: false,
    updatedAt: "2026-12-22T06:00:00.000Z",
};

const order = {
    id: 41,
    provider: "razorpay",
    orderId: "order_PxY12abCD34ef",
    paymentId: null,
    status: "CREATED",
    courseId: 2,
    courseTitle: "Razorpay Test Course",
    currency: "INR",
    baseAmount: 49900,
    discountCode: "WELCOME25",
    discountAmount: 12475,
    amount: 37425,
    enrollmentId: null,
    failureReason: null,
    paidAt: null,
    createdAt: "2026-12-22T06:10:00.000Z",
};
const refund = { id: 7, paymentId: 12, provider: "razorpay", providerRefundId: "rfnd_Px9aB7cD", amount: 37425, reason: "Requested by learner", status: "PROCESSED", createdAt: "2026-12-22T07:00:00.000Z" };
const upload = (kind, file, type) => ({
    success: true,
    data: {
        uploadUrl: `https://thinkz-media.s3.ap-south-1.amazonaws.com/courses/2/${kind}/1766300000000-ab12cd34-${file}?X-Amz-Signature=…`,
        method: "PUT",
        headers: { "Content-Type": type },
        key: `courses/2/${kind}/1766300000000-ab12cd34-${file}`,
        fileUrl: `https://cdn.thinkzai.com/courses/2/${kind}/1766300000000-ab12cd34-${file}`,
        expiresIn: 900,
    },
});

module.exports = {
    "POST /api/auth/login": [200, { success: true, message: "Login successful!", ...tokens, user }],
    // J5 two-factor sign-in
    "POST /api/auth/mfa/verify": [200, { success: true, message: "Login successful!", mfaMethod: "totp", backupCodesRemaining: 10, ...tokens, user: { ...user, id: 1, email: "admin@thinkzai.com", name: "Demo Admin", role: "Admin", emailVerified: true } }],
    "POST /api/auth/mfa/setup": [200, { success: true, message: "Scan the QR code with your authenticator app, then send the 6-digit code to /api/auth/mfa/enable.", data: { secret: "JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP", otpauthUrl: "otpauth://totp/Thinkz%20AI%3Aadmin%40thinkzai.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=Thinkz%20AI&algorithm=SHA1&digits=6&period=30", qrCode: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAA…", issuer: "Thinkz AI", account: "admin@thinkzai.com", digits: 6, period: 30 } }],
    "POST /api/auth/mfa/enable": [200, { success: true, message: "Two-factor sign-in is on. Save these backup codes somewhere safe; each works once and they will not be shown again.", backupCodes: ["k7mq-3vxa", "p2hd-9wtr", "…8 more"], ...tokens, user: { ...user, id: 1, email: "admin@thinkzai.com", name: "Demo Admin", role: "Admin", emailVerified: true } }],
    "GET /api/auth/mfa/status": [200, { success: true, data: { enabled: true, enabledAt: "2026-12-23T09:12:40.118Z", pendingSetup: false, required: true, backupCodesRemaining: 9 } }],
    "POST /api/auth/mfa/backup-codes": [200, { success: true, message: "New backup codes made. The old ones no longer work.", backupCodes: ["x4nb-8kcs", "q9fe-2mzu", "…8 more"] }],
    "POST /api/auth/mfa/disable": [200, { success: true, message: "Two-factor sign-in is off." }],
    "DELETE /api/v1/users/{id}/mfa": [200, { success: true, message: "Two-factor sign-in reset. The user must set it up again at their next sign-in.", data: { id: 7, removed: true, backupCodesRemoved: 9, sessionsEnded: true } }],

    // J15 roles and permissions
    "GET /api/admin/rbac/matrix": [200, {
        success: true,
        hierarchy: ["Admin", "Instructor", "TA", "Learner"],
        roles: ["Admin", "Instructor", "Moderator", "TA", "Learner"],
        permissions: ["view_courses", "edit_courses", "delete_courses", "assign_roles", "grade_assessments", "copilot:access", "…"],
        grants: { Admin: ["view_courses", "edit_courses", "delete_courses", "assign_roles", "…"], TA: ["view_courses", "view_users", "view_assessments", "grade_assessments", "edit_courses"], Learner: ["view_courses", "view_assessments", "manage_notifications", "copilot:access"] },
        overrides: { Learner: { "copilot:access": "deny" } },
        effective: { TA: ["view_courses", "edit_courses", "view_users", "view_assessments", "grade_assessments", "manage_notifications", "copilot:access"], Learner: ["view_courses", "view_assessments", "manage_notifications"] },
        inheritance: ["Admin", "Instructor", "TA", "Learner"],
        matrix: { Admin: { "copilot:access": { allowed: true, source: "inherited", from: "Learner" } }, TA: { edit_courses: { allowed: true, source: "direct" } }, Learner: { "copilot:access": { allowed: false, source: "override" } } },
        meta: { persisted: true, lastChangedAt: "2026-12-23T10:41:05.220Z", loadedAt: "2026-12-23T10:41:05.301Z" },
    }],
    "PATCH /api/admin/rbac/permissions": [200, {
        success: true, role: "TA", permission: "edit_courses", granted: true, changed: true,
        before: { granted: false, effect: null, allowed: false, source: "none" },
        after: { granted: true, effect: null, allowed: true, source: "direct" },
        effective: true, resolution: { allowed: true, source: "direct" },
        auditEntry: { id: 412, actorId: 1, action: "rbac.grant", targetUserId: null, createdAt: "2026-12-23T10:41:05.220Z" },
        auditEntries: [{ id: 412, actorId: 1, action: "rbac.grant" }],
    }],
    "POST /api/admin/rbac/override": [200, {
        success: true, role: "Learner", permission: "copilot:access", effect: "deny", changed: true,
        before: { granted: true, effect: null, allowed: true, source: "direct" },
        after: { granted: true, effect: "deny", allowed: false, source: "override" },
        effective: false, resolution: { allowed: false, source: "override" },
        auditEntry: { id: 413, actorId: 1, action: "rbac.override", targetUserId: null, createdAt: "2026-12-23T10:42:11.004Z" },
    }],
    "GET /api/admin/rbac/inheritance": [200, { success: true, data: {
        hierarchy: ["Admin", "Instructor", "TA", "Learner"],
        rule: "A role has its own direct grants plus every direct grant of the roles below it in the hierarchy. An override on a role always wins, and applies to that role only.",
        roles: [
            { role: "TA", level: 2, inheritsFrom: ["Learner"], inheritedBy: ["Admin", "Instructor"], direct: ["view_courses", "view_users", "view_assessments", "grade_assessments"], inherited: [{ permission: "manage_notifications", from: "Learner" }, { permission: "copilot:access", from: "Learner" }], overrides: [], effective: ["view_courses", "view_users", "view_assessments", "grade_assessments", "manage_notifications", "copilot:access"] },
            { role: "Learner", level: 3, inheritsFrom: [], inheritedBy: ["Admin", "Instructor", "TA"], direct: ["view_courses", "view_assessments", "manage_notifications", "copilot:access"], inherited: [], overrides: [{ permission: "copilot:access", effect: "deny" }], effective: ["view_courses", "view_assessments", "manage_notifications"] },
        ],
        outsideHierarchy: ["Moderator"],
    } }],
    "GET /api/admin/rbac/history": [200, { success: true, data: [
        { id: 413, action: "rbac.override", actorId: 1, role: "Learner", permission: "copilot:access", before: { allowed: true, source: "direct" }, after: { allowed: false, source: "override" }, reason: "Exam week", actorRole: "Admin", createdAt: "2026-12-23T10:42:11.004Z" },
        { id: 412, action: "rbac.grant", actorId: 1, role: "TA", permission: "edit_courses", before: { allowed: false, source: "none" }, after: { allowed: true, source: "direct" }, reason: "TAs maintain content", actorRole: "Admin", createdAt: "2026-12-23T10:41:05.220Z" },
    ], meta: { total: 2, limit: 50 } }],

    "POST /api/auth/register": [201, { success: true, message: "User registered successfully!", ...tokens, verificationEmailSent: true, user: { ...user, id: 31, email: "new.learner@example.com", name: "New Learner" } }],
    "POST /api/auth/verify-email": [200, { success: true, message: "Email verified.", user: { ...user, emailVerified: true } }],
    "GET /api/auth/verify-email": [200, { success: true, message: "Email verified.", user: { ...user, emailVerified: true } }],
    "POST /api/auth/resend-verification": [200, { success: true, message: "Verification email sent." }],
    "POST /api/auth/reset-password": [200, { success: true, message: "Password has been reset. Please sign in with your new password." }],
    "POST /api/auth/reset-password/{token}": [200, { success: true, message: "Password has been reset. Please sign in with your new password." }],

    "PATCH /api/users/{id}/notification-preferences": [200, { success: true, data: preferences }],
    "PATCH /api/v1/users/{id}/notification-preferences": [200, { success: true, data: preferences }],

    "POST /api/v1/sessions/{id}/start": [200, { success: true, message: "Session started.", data: session }],
    "POST /api/v1/sessions/{id}/join-token": [200, { success: true, data: joinToken }],
    "GET /api/v1/sessions/{id}/join-token": [200, { success: true, data: joinToken }],
    "POST /api/v1/sessions/broadcast": [200, { success: true, notifiedUsers: 14 }],
    "POST /api/v1/sessions/callback/recording": [200, { success: true, message: "Recording saved.", data: { sessionId: session.id, recordingUrl: "https://cdn.thinkzai.com/recordings/b8756f4b.mp4", readyAt: "2026-12-24T11:20:00.000Z" } }],

    // J12 payments (real calls would reach Razorpay with the server's keys)
    "POST /api/payments/intent": [201, { success: true, replayed: false, data: { ...order, checkout: { orderId: order.orderId, keyId: "rzp_test_…", mode: "test", prefill: { name: "Demo Learner", email: "learner@example.com" } } } }],
    "POST /api/payments/validate-discount": [200, { success: true, data: { valid: true, status: "valid", message: "Discount code WELCOME25 applied", discount: { code: "WELCOME25", type: "percent", value: 25, eligibleDepartments: [], usage: 3, maxUses: 100 }, currencyApplied: true, baseAmount: 49900, discountAmount: 124.75, discountAmountPaise: 12475, finalAmountPaise: 37425 } }],
    "POST /api/payments/refund": [201, { success: true, refund, replayed: false, fullyRefunded: true, accessRevoked: true, remaining: 0, data: refund }],
    "GET /api/payments/{id}/status": [200, { success: true, data: { ...order, status: "PAID", paymentId: "pay_PxZ98yxWV76u", paidAt: "2026-12-22T06:12:30.000Z", enrollmentId: 3, refundedAmount: 0, paymentStatus: "CAPTURED", refunds: [] } }],
    "POST /api/webhooks/payment": [200, { received: true, provider: "razorpay", eventId: "evt_Px0123abc", type: "payment.captured", duplicate: false, status: "PROCESSED", orderStatus: "PAID", enrollmentId: 3 }],

    // J9 media uploads (real calls create S3 upload URLs)
    "POST /api/courses/{id}/thumbnail": [201, upload("thumbnail", "cover.png", "image/png")],
    "POST /api/courses/{id}/video": [201, upload("video", "intro.mp4", "video/mp4")],

    // J10 payment sync (a real call can unlock real enrollments)
    "POST /api/enrollments/sync": [200, { success: true, data: { checked: 2, created: [], unlocked: [{ enrollmentId: 3, courseId: 2, email: "learner@example.com" }], alreadyOk: 1, skipped: [], failed: [] } }],

    "DELETE /api/v1/users/{id}": [200, { success: true, data: { id: 31, deleted: true } }],

    "GET /health": [
        200,
        {
            status: "healthy",
            service: "think-ai-backend",
            timestamp: "2026-12-22T05:41:54.257Z",
            responseTimeMs: 212,
            checks: {
                database: { status: "up", latencyMs: 1 },
                redis: { status: "up", latencyMs: 3, cached: true },
                s3: { status: "up", latencyMs: 88, cached: true },
                sendgrid: { status: "up", latencyMs: 140, cached: true },
                twilio: { status: "not_configured" },
                judge0: { status: "up", latencyMs: 35, cached: true },
            },
            summary: { up: 5, down: 0, notConfigured: 1, failingSinceStart: {} },
            boot: { http: "up", app: "ready", sockets: "ready", notificationWorker: "ready" },
            system: { version: "1.0.0", uptimeSeconds: 86400, memoryMb: { rss: 182.4, heapUsed: 71.2, heapTotal: 98.5 }, eventLoopDelayMs: { mean: 10.4, p99: 21.7 } },
        },
    ],
};
