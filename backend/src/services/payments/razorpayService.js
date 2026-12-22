// ============================================================
// Razorpay checkout (Test Mode first, Live keys later)
// ============================================================
// Flow:
//   1. POST /api/v1/payments/razorpay/order   -> creates a Razorpay order for a
//      course at the course's price (INR, paise). The order's notes carry the
//      signed-in user id and course id.
//   2. The app opens Razorpay Checkout with the returned keyId + orderId.
//   3. POST /api/v1/payments/razorpay/verify  -> checks Razorpay's checkout
//      signature HMAC_SHA256(order_id|payment_id, key_secret), reads the order
//      back from Razorpay, and enrolls the learner in the course (database).
//   4. The payment.captured / order.paid webhook enrolls the same way, so the
//      course unlocks even if the app closes before step 3. Enrolling is
//      idempotent: an existing enrollment for that course is returned.
//
// Keys live only on the backend (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET in .env
// or Secrets Manager). Switching from Test (rzp_test_) to Live (rzp_live_)
// needs no code change, only the key values.
// ============================================================

const crypto = require("crypto");

const prisma = require("../../../config/database");
const enrollmentService = require("../../../services/enrollmentService");
const { recordPayment } = require("./paymentLedgerService");

const API_BASE = "https://api.razorpay.com/v1";

class RazorpayError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

/** Returns { keyId, keySecret, mode } or null when the keys are not set. */
function getConfig() {
    const keyId = (process.env.RAZORPAY_KEY_ID || "").trim();
    const keySecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
    if (!keyId || !keySecret) return null;
    return { keyId, keySecret, mode: keyId.startsWith("rzp_live_") ? "live" : "test" };
}

function requireConfig() {
    const config = getConfig();
    if (!config) {
        throw new RazorpayError(503, "RAZORPAY_NOT_CONFIGURED", "Razorpay keys are not configured on this server.");
    }
    return config;
}

/** Calls the Razorpay REST API with basic auth (key id : key secret). */
async function razorpayRequest(path, { method = "GET", body } = {}, config = requireConfig()) {
    const auth = Buffer.from(`${config.keyId}:${config.keySecret}`).toString("base64");
    let response;
    try {
        response = await fetch(`${API_BASE}${path}`, {
            method,
            headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
            body: body ? JSON.stringify(body) : undefined,
        });
    } catch {
        throw new RazorpayError(502, "RAZORPAY_UNREACHABLE", "Could not reach Razorpay. Check the internet connection.");
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const description = data?.error?.description || `Razorpay returned HTTP ${response.status}`;
        throw new RazorpayError(502, "RAZORPAY_API_ERROR", description);
    }
    return data;
}

const positiveId = (value) => {
    const id = Number(value);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** Creates a Razorpay order for one course at its price. */
async function createOrder({ userId, courseId }) {
    const config = requireConfig();
    const uid = positiveId(userId);
    const cid = positiveId(courseId);
    if (!uid) throw new RazorpayError(401, "AUTH_REQUIRED", "Please sign in to continue.");
    if (!cid) throw new RazorpayError(400, "VALIDATION_ERROR", "courseId must be a positive integer.");

    const [user, course] = await Promise.all([
        prisma.user.findUnique({ where: { id: uid }, select: { id: true, email: true, name: true } }),
        prisma.course.findUnique({ where: { id: cid }, select: { id: true, title: true, price: true, status: true } }),
    ]);
    if (!user) throw new RazorpayError(401, "AUTH_REQUIRED", "The signed-in account no longer exists.");
    if (!course || course.status !== "ACTIVE") {
        throw new RazorpayError(404, "COURSE_NOT_FOUND", "Course not found or unavailable.");
    }

    const amount = Math.round(Number(course.price || 0) * 100); // rupees -> paise
    if (!Number.isSafeInteger(amount) || amount < 100) {
        throw new RazorpayError(400, "COURSE_NOT_PAYABLE", "This course is free or has no valid price; enroll directly.");
    }

    const order = await razorpayRequest("/orders", {
        method: "POST",
        body: {
            amount,
            currency: "INR",
            receipt: `c${cid}-u${uid}-${Date.now()}`.slice(0, 40),
            notes: { userId: String(uid), courseId: String(cid), email: user.email, courseTitle: String(course.title).slice(0, 250) },
        },
    }, config);

    return {
        orderId: order.id,
        amount: order.amount,
        currency: order.currency,
        keyId: config.keyId, // public key id; the secret never leaves the server
        mode: config.mode,
        course: { id: course.id, title: course.title, price: course.price },
        prefill: { name: user.name || "", email: user.email },
    };
}

/** Razorpay checkout signature: hex HMAC_SHA256(`${orderId}|${paymentId}`, keySecret). */
function verifyCheckoutSignature(orderId, paymentId, signature, keySecret) {
    if (!orderId || !paymentId || !signature || !keySecret) return false;
    const expected = crypto.createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex");
    const provided = String(signature).trim().toLowerCase();
    return expected.length === provided.length &&
        crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
}

/**
 * Enrolls a learner in the course after a verified payment. Idempotent: an
 * existing enrollment for the same email + course is returned as-is.
 */
async function enrollPaidLearner({ userId, courseId }) {
    const uid = positiveId(userId);
    const cid = positiveId(courseId);
    if (!uid || !cid) throw new RazorpayError(400, "VALIDATION_ERROR", "Payment is missing the user or course.");

    const user = await prisma.user.findUnique({ where: { id: uid }, select: { id: true, email: true, name: true } });
    if (!user) throw new RazorpayError(404, "USER_NOT_FOUND", "The paying user no longer exists.");
    const email = user.email.trim().toLowerCase();

    const existing = await prisma.enrollment.findFirst({
        where: { studentEmail: { equals: email, mode: "insensitive" }, batch: { courseId: cid } },
        select: { id: true },
    });
    if (existing) return { enrollmentId: existing.id, alreadyEnrolled: true };

    const batches = await prisma.batch.findMany({
        where: { courseId: cid, status: "ACTIVE" },
        orderBy: [{ startDate: "asc" }, { id: "asc" }],
        include: { _count: { select: { enrollments: true } } },
    });
    const batch = batches.find((entry) => entry._count.enrollments < entry.capacity);
    if (!batch) throw new RazorpayError(409, "NO_SEAT", "Payment received, but no active batch has a free seat.");

    const enrollment = await enrollmentService.createEnrollment({
        studentName: user.name || email.split("@")[0],
        studentEmail: email,
        batchId: batch.id,
    });
    return { enrollmentId: enrollment.id, alreadyEnrolled: false };
}

/**
 * J12: orders created by POST /payments/intent are tracked in PaymentOrder.
 * A verified checkout completes them the same way the webhook does (records
 * the payment, uses the discount, unlocks course access). Returns null for
 * orders created by the older /razorpay/order endpoint.
 */
async function completeTrackedOrder(orderId, paymentId, order) {
    const checkout = require("./checkoutService");
    const result = await checkout.markPaid({ provider: "razorpay", providerOrderId: orderId, providerPaymentId: paymentId, amount: order.amount, currency: order.currency });
    if (!result.tracked) return null;
    if (result.ignored) throw new RazorpayError(409, result.ignored, "This payment does not match its checkout.");
    return {
        checkoutId: result.order.id,
        enrollmentId: result.order.enrollmentId,
        alreadyEnrolled: Boolean(result.alreadyPaid),
        courseAccess: Boolean(result.order.enrollmentId) && !result.order.failureReason,
        ...(result.order.failureReason ? { failureReason: result.order.failureReason } : {}),
    };
}

/** Verifies a completed checkout and enrolls the signed-in learner. */
async function verifyPayment({ userId, orderId, paymentId, signature }) {
    const config = requireConfig();
    if (![orderId, paymentId, signature].every((v) => typeof v === "string" && v.trim())) {
        throw new RazorpayError(400, "VALIDATION_ERROR", "razorpay_order_id, razorpay_payment_id and razorpay_signature are required.");
    }
    if (!verifyCheckoutSignature(orderId, paymentId, signature, config.keySecret)) {
        throw new RazorpayError(400, "INVALID_SIGNATURE", "Payment signature is invalid.");
    }

    // The order (not the request body) says which user and course were paid for.
    const order = await razorpayRequest(`/orders/${encodeURIComponent(orderId)}`, {}, config);
    if (String(order?.notes?.userId) !== String(userId)) {
        throw new RazorpayError(403, "ORDER_MISMATCH", "This payment belongs to a different account.");
    }

    const result = (await completeTrackedOrder(orderId, paymentId, order)) || (await enrollPaidLearner({ userId, courseId: order.notes.courseId }));
    await recordPayment({
        paymentId, orderId, userId, courseId: order.notes.courseId, courseTitle: order.notes.courseTitle,
        email: order.notes.email, amount: order.amount, currency: order.currency, mode: config.mode,
    });
    return {
        orderId,
        paymentId,
        courseId: Number(order.notes.courseId),
        courseTitle: order.notes.courseTitle,
        email: order.notes.email,
        amount: order.amount,
        currency: order.currency,
        mode: config.mode,
        ...result,
    };
}

/**
 * Redirect-mode callback (mobile WebView): Razorpay POSTs the checkout result
 * to callback_url instead of calling a JS handler. No user token is involved:
 * the signature proves the payment, and the order's notes name the learner and
 * course, so the same order can never unlock a course for anyone else.
 * Returns { status: "success" | "failed", ... } for the redirect page.
 */
async function handleCallback(body = {}) {
    const config = requireConfig();
    const orderId = body.razorpay_order_id;
    const paymentId = body.razorpay_payment_id;
    const signature = body.razorpay_signature;

    if (!signature) {
        const error = body.error || {};
        const meta = typeof error.metadata === "string" ? safeJson(error.metadata) : (error.metadata || {});
        return {
            status: "failed",
            code: String(error.code || body["error[code]"] || "PAYMENT_FAILED"),
            reason: String(error.description || body["error[description]"] || "Payment was not completed."),
            orderId: meta.order_id || orderId || "",
            paymentId: meta.payment_id || paymentId || "",
        };
    }

    if (!verifyCheckoutSignature(orderId, paymentId, signature, config.keySecret)) {
        throw new RazorpayError(400, "INVALID_SIGNATURE", "Payment signature is invalid.");
    }
    const order = await razorpayRequest(`/orders/${encodeURIComponent(orderId)}`, {}, config);
    const result = (await completeTrackedOrder(orderId, paymentId, order || {})) || (await enrollPaidLearner({ userId: order?.notes?.userId, courseId: order?.notes?.courseId }));
    await recordPayment({
        paymentId, orderId, userId: order.notes.userId, courseId: order.notes.courseId, courseTitle: order.notes.courseTitle,
        email: order.notes.email, amount: order.amount, currency: order.currency, mode: config.mode,
    });
    return {
        status: "success",
        orderId,
        paymentId,
        courseId: Number(order.notes.courseId),
        courseTitle: order.notes.courseTitle,
        email: order.notes.email,
        amount: order.amount,
        currency: order.currency,
        mode: config.mode,
        ...result,
    };
}

function safeJson(text) {
    try { return JSON.parse(text); } catch { return {}; }
}

module.exports = {
    RazorpayError,
    getConfig,
    razorpayRequest,
    createOrder,
    verifyCheckoutSignature,
    verifyPayment,
    enrollPaidLearner,
    handleCallback,
};
