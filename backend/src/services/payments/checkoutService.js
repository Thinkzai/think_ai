// J12: database-backed checkout for Razorpay and Stripe.
//
//   createIntent  -> server prices the course, applies a discount, creates the
//                    provider order / PaymentIntent and stores a PaymentOrder.
//   markPaid      -> called by the verified webhook (and Razorpay's signed
//                    checkout verify). Claims the order once, records the
//                    payment, uses the discount and unlocks course access.
//   refund        -> admin refund, full or partial, never more than was paid.
//   handleWebhook -> one endpoint for both providers; each event id is
//                    processed once.
const crypto = require("crypto");
const prisma = require("../../../config/database");
const discountService = require("./discountService");
const { recordPayment } = require("./paymentLedgerService");
const { ProviderError, getProvider, providers } = require("./paymentProviders");
const enrollmentApi = require("../../../services/enrollmentApiService");
const notifications = require("../../../services/notificationApiService");

const CURRENCY = "INR";

class CheckoutError extends Error {
    constructor(status, code, message, extra = {}) {
        super(message);
        this.status = status;
        this.code = code;
        Object.assign(this, extra);
    }
}

const roleOf = (user) => String(user?.role || "").toLowerCase();
const isAdmin = (user) => ["admin", "superadmin"].includes(roleOf(user));
const toPaise = (rupees) => Math.round(Number(rupees || 0) * 100);
const isUniqueViolation = (error) => error?.code === "P2002";

// ---------------------------------------------------------------- discounts

/**
 * Same rules as the client discount table (cost center, expiry, department),
 * but usage is counted from DiscountRedemption rows, so maxUses holds across
 * restarts. Amounts are in paise.
 */
async function checkDiscount({ code, costCenter, department, baseAmount }) {
    const result = discountService.validateDiscount({ code, costCenter, department, amount: baseAmount / 100 });
    if (!result.valid) return result;
    const used = await prisma.discountRedemption.count({ where: { code: result.discount.code } });
    if (result.discount.maxUses > 0 && used >= result.discount.maxUses) {
        return { valid: false, status: "depleted", message: `Discount code ${result.discount.code} has reached its usage limit` };
    }
    const discountAmount = Math.min(baseAmount, Math.round(result.discountAmount * 100));
    return { ...result, discount: { ...result.discount, usage: used }, discountAmount };
}

async function loadCourse(courseId) {
    const course = await prisma.course.findUnique({ where: { id: courseId }, select: { id: true, title: true, price: true, status: true } });
    if (!course || course.status !== "ACTIVE") throw new CheckoutError(404, "COURSE_NOT_FOUND", "Course not found or not open for purchase.");
    return course;
}

/** POST /payments/validate-discount. With courseId the server price is used. */
async function validateDiscount({ code, costCenter, department, amount, courseId }) {
    let baseAmount;
    if (courseId) baseAmount = toPaise((await loadCourse(courseId)).price);
    else baseAmount = toPaise(amount);
    const result = await checkDiscount({ code, costCenter, department, baseAmount });
    if (!result.valid) return result;
    return {
        ...result,
        baseAmount,
        // Kept in rupees for the existing checkout screen; paise fields are exact.
        discountAmount: result.discountAmount / 100,
        discountAmountPaise: result.discountAmount,
        finalAmountPaise: baseAmount - result.discountAmount,
    };
}

// ---------------------------------------------------------------- intent

function orderView(order) {
    return {
        id: order.id,
        provider: order.provider,
        orderId: order.providerOrderId,
        paymentId: order.providerPaymentId ?? null,
        status: order.status,
        courseId: order.courseId,
        courseTitle: order.courseTitle ?? null,
        currency: order.currency,
        baseAmount: order.baseAmount,
        discountCode: order.discountCode ?? null,
        discountAmount: order.discountAmount,
        amount: order.amount,
        enrollmentId: order.enrollmentId ?? null,
        failureReason: order.failureReason ?? null,
        paidAt: order.paidAt ?? null,
        createdAt: order.createdAt,
    };
}

function clientPayload(order, user) {
    const provider = providers[order.provider];
    const pub = provider.publicConfig() || {};
    return order.provider === "razorpay"
        ? { orderId: order.providerOrderId, keyId: pub.keyId, mode: pub.mode, prefill: { name: user.name || "", email: order.email } }
        : { paymentIntentId: order.providerOrderId, publishableKey: pub.publishableKey, mode: pub.mode };
}

async function createIntent(user, { courseId, provider: providerName = "razorpay", discountCode, department, costCenter }, idempotencyKey) {
    const provider = getProvider(providerName);
    if (!provider.isConfigured()) {
        throw new CheckoutError(503, `${providerName.toUpperCase()}_NOT_CONFIGURED`, `${providerName === "stripe" ? "Stripe" : "Razorpay"} is not configured on this server.`);
    }

    // Same key from the same user: return the first intent instead of a second charge.
    if (idempotencyKey) {
        const previous = await prisma.paymentOrder.findUnique({ where: { userId_idempotencyKey: { userId: user.id, idempotencyKey } } });
        if (previous) {
            if (previous.courseId !== courseId || previous.provider !== providerName || (previous.discountCode || null) !== (discountCode ? String(discountCode).trim().toUpperCase() : null)) {
                throw new CheckoutError(409, "IDEMPOTENCY_KEY_REUSED", "This Idempotency-Key was already used for a different checkout.");
            }
            return { order: previous, replayed: true };
        }
    }

    const course = await loadCourse(courseId);
    const owned = await prisma.enrollment.findFirst({
        where: { studentEmail: { equals: user.email, mode: "insensitive" }, courseAccess: true, batch: { courseId }, enrollmentStatus: { in: ["ENROLLED", "ACTIVE", "COMPLETED"] } },
        select: { id: true },
    });
    if (owned) throw new CheckoutError(409, "ALREADY_ENROLLED", "You already have access to this course.", { details: { enrollmentId: owned.id } });

    const baseAmount = toPaise(course.price);
    let discountAmount = 0;
    let code = null;
    if (discountCode) {
        const discount = await checkDiscount({ code: discountCode, costCenter, department, baseAmount });
        if (!discount.valid) throw new CheckoutError(400, "INVALID_DISCOUNT", discount.message, { field: "discountCode", details: { status: discount.status } });
        discountAmount = discount.discountAmount;
        code = discount.discount.code;
    }
    const amount = baseAmount - discountAmount;
    if (!Number.isSafeInteger(amount) || amount < provider.minAmount) {
        throw new CheckoutError(400, "AMOUNT_TOO_LOW", `The amount to pay must be at least ₹${provider.minAmount / 100} for ${providerName}.`, { details: { baseAmount, discountAmount, amount } });
    }

    const notes = { userId: String(user.id), courseId: String(course.id), email: user.email, courseTitle: String(course.title).slice(0, 250), ...(code ? { discountCode: code } : {}) };
    const created = await provider.createCheckout({ amount, currency: CURRENCY, receipt: `c${course.id}-u${user.id}-${Date.now()}`.slice(0, 40), notes, idempotencyKey });

    try {
        const order = await prisma.paymentOrder.create({
            data: {
                provider: providerName,
                providerOrderId: created.providerOrderId,
                idempotencyKey: idempotencyKey || null,
                userId: user.id,
                courseId: course.id,
                courseTitle: course.title,
                email: String(user.email).toLowerCase(),
                currency: CURRENCY,
                baseAmount,
                discountCode: code,
                discountAmount,
                amount,
                costCenter: costCenter || null,
            },
        });
        return { order, replayed: false };
    } catch (error) {
        // Two requests with the same key raced: return the one that won.
        if (idempotencyKey && isUniqueViolation(error)) {
            return { order: await prisma.paymentOrder.findUnique({ where: { userId_idempotencyKey: { userId: user.id, idempotencyKey } } }), replayed: true };
        }
        throw error;
    }
}

// ---------------------------------------------------------------- paid / failed

/** Gives the buyer an enrollment with course access (or unlocks the one they have). */
async function grantAccess(order) {
    try {
        const { enrollment } = await enrollmentApi.enroll({ userId: order.userId, courseId: order.courseId }, { courseAccess: true });
        return { enrollmentId: enrollment.id };
    } catch (error) {
        if (error instanceof enrollmentApi.EnrollmentError && error.code === "ALREADY_ENROLLED") {
            const enrollmentId = error.details.enrollmentId;
            await prisma.enrollment.update({ where: { id: enrollmentId }, data: { courseAccess: true } });
            return { enrollmentId };
        }
        if (error instanceof enrollmentApi.EnrollmentError) return { enrollmentId: null, failureReason: `PAID_${error.code}` };
        throw error;
    }
}

/**
 * Marks a tracked order as paid exactly once. Returns { tracked: false } for
 * orders created outside J12 (the legacy Razorpay flow handles those).
 */
async function markPaid({ provider, providerOrderId, providerPaymentId, amount, currency }) {
    const order = await prisma.paymentOrder.findUnique({ where: { providerOrderId } });
    if (!order) return { tracked: false };
    if (order.provider !== provider) return { tracked: true, ignored: "PROVIDER_MISMATCH", order };
    if (amount !== undefined && Number(amount) !== order.amount) {
        await prisma.paymentOrder.updateMany({ where: { id: order.id, status: "CREATED" }, data: { status: "FAILED", failureReason: "AMOUNT_MISMATCH" } });
        return { tracked: true, ignored: "AMOUNT_MISMATCH", order };
    }

    const claim = await prisma.paymentOrder.updateMany({
        where: { id: order.id, status: { not: "PAID" } },
        data: { status: "PAID", providerPaymentId, paidAt: new Date(), failureReason: null },
    });
    if (claim.count === 0) return { tracked: true, alreadyPaid: true, order };

    await recordPayment({
        provider,
        paymentId: providerPaymentId,
        orderId: providerOrderId,
        userId: order.userId,
        courseId: order.courseId,
        courseTitle: order.courseTitle,
        email: order.email,
        amount: order.amount,
        currency: currency ? String(currency).toUpperCase() : order.currency,
        mode: providers[provider].publicConfig()?.mode,
    });
    if (order.discountCode) {
        await prisma.discountRedemption.create({ data: { code: order.discountCode, paymentOrderId: order.id, userId: order.userId } }).catch((error) => {
            if (!isUniqueViolation(error)) throw error;
        });
    }
    const access = await grantAccess(order);
    const updated = await prisma.paymentOrder.update({
        where: { id: order.id },
        data: { enrollmentId: access.enrollmentId, failureReason: access.failureReason || null },
    });
    // J13: best effort, never blocks the payment.
    await notifications.notify(order.userId, {
        category: "paymentAlerts",
        type: "payment.succeeded",
        title: "Payment received",
        message: access.enrollmentId
            ? `Your payment of ₹${(order.amount / 100).toFixed(2)} for "${order.courseTitle || "your course"}" was successful. You now have access.`
            : `Your payment of ₹${(order.amount / 100).toFixed(2)} for "${order.courseTitle || "your course"}" was received. Our team will confirm your seat shortly.`,
        link: order.courseId ? `/courses/${order.courseId}` : null,
        data: { paymentOrderId: order.id, courseId: order.courseId, amount: order.amount, currency: order.currency },
    });
    return { tracked: true, order: updated, enrollmentId: access.enrollmentId, failureReason: access.failureReason || null };
}

async function markFailed({ providerOrderId, reason }) {
    const result = await prisma.paymentOrder.updateMany({
        where: { providerOrderId, status: "CREATED" },
        data: { status: "FAILED", failureReason: String(reason || "PAYMENT_FAILED").slice(0, 300) },
    });
    return { tracked: result.count > 0 };
}

// ---------------------------------------------------------------- status

async function getStatus(id, user) {
    const key = String(id).trim();
    const numeric = /^\d+$/.test(key) ? Number(key) : null;
    const order =
        (numeric && (await prisma.paymentOrder.findUnique({ where: { id: numeric } }))) ||
        (await prisma.paymentOrder.findFirst({ where: { OR: [{ providerOrderId: key }, { providerPaymentId: key }] } }));
    if (order) {
        if (order.userId !== Number(user.id) && !isAdmin(user)) throw new CheckoutError(404, "PAYMENT_NOT_FOUND", "Payment not found");
        const payment = order.providerPaymentId ? await prisma.payment.findUnique({ where: { providerPaymentId: order.providerPaymentId }, include: { refunds: { orderBy: { id: "asc" } } } }) : null;
        return { ...orderView(order), refundedAmount: payment?.refundedAmount ?? 0, paymentStatus: payment?.status ?? null, refunds: (payment?.refunds || []).map(refundView) };
    }
    // Payments made before J12 only exist in the ledger.
    const payment = await prisma.payment.findFirst({ where: { OR: [{ providerPaymentId: key }, { orderId: key }] }, include: { refunds: { orderBy: { id: "asc" } } } });
    if (!payment || (payment.userId !== Number(user.id) && !isAdmin(user))) return null;
    return {
        id: null,
        provider: payment.provider,
        orderId: payment.orderId,
        paymentId: payment.providerPaymentId,
        status: "PAID",
        paymentStatus: payment.status,
        courseId: payment.courseId,
        courseTitle: payment.courseTitle,
        currency: payment.currency,
        amount: payment.amount,
        refundedAmount: payment.refundedAmount,
        refunds: payment.refunds.map(refundView),
        paidAt: payment.createdAt,
    };
}

// ---------------------------------------------------------------- refunds

function refundView(r) {
    return { id: r.id, paymentId: r.paymentId, provider: r.provider, providerRefundId: r.providerRefundId, amount: r.amount, reason: r.reason, status: r.status, createdAt: r.createdAt };
}

async function findPayment(paymentRef) {
    const key = String(paymentRef).trim();
    const payment = /^\d+$/.test(key)
        ? await prisma.payment.findUnique({ where: { id: Number(key) } })
        : await prisma.payment.findUnique({ where: { providerPaymentId: key } });
    if (!payment) throw new CheckoutError(404, "PAYMENT_NOT_FOUND", "Payment not found");
    return payment;
}

/** Full refunds take course access away; partial refunds keep it. */
async function revokeAccess(payment) {
    const user = payment.userId ? await prisma.user.findUnique({ where: { id: payment.userId }, select: { email: true } }) : null;
    const email = user?.email || payment.email;
    if (!email || !payment.courseId) return 0;
    const result = await prisma.enrollment.updateMany({
        where: { studentEmail: { equals: email, mode: "insensitive" }, batch: { courseId: payment.courseId }, courseAccess: true },
        data: { courseAccess: false },
    });
    return result.count;
}

async function refund(admin, { paymentId, amount, reason }, idempotencyKey) {
    const previous = await prisma.paymentRefund.findUnique({ where: { idempotencyKey } });
    if (previous) return { refund: refundView(previous), replayed: true };

    const payment = await findPayment(paymentId);
    if (!providers[payment.provider]) throw new CheckoutError(400, "UNSUPPORTED_PROVIDER", `Refunds are not supported for ${payment.provider} payments.`);
    const remaining = payment.amount - payment.refundedAmount;
    if (remaining <= 0) throw new CheckoutError(409, "ALREADY_REFUNDED", "This payment has already been fully refunded.");
    const refundAmount = amount ?? remaining;
    if (refundAmount > remaining) {
        throw new CheckoutError(400, "REFUND_TOO_LARGE", `You can refund at most ${remaining} (paise) on this payment.`, { field: "amount", details: { paid: payment.amount, refunded: payment.refundedAmount, remaining } });
    }

    // Reserve the amount first, so two refunds at once can never exceed what was paid.
    const reserved = await prisma.payment.updateMany({
        where: { id: payment.id, refundedAmount: { lte: payment.amount - refundAmount } },
        data: { refundedAmount: { increment: refundAmount } },
    });
    if (reserved.count === 0) throw new CheckoutError(409, "REFUND_CONFLICT", "Another refund changed this payment. Please check and try again.");

    let row;
    try {
        row = await prisma.paymentRefund.create({
            data: { paymentId: payment.id, provider: payment.provider, amount: refundAmount, reason: reason || null, requestedBy: Number(admin.id) || null, idempotencyKey },
        });
    } catch (error) {
        await prisma.payment.update({ where: { id: payment.id }, data: { refundedAmount: { decrement: refundAmount } } });
        if (isUniqueViolation(error)) return { refund: refundView(await prisma.paymentRefund.findUnique({ where: { idempotencyKey } })), replayed: true };
        throw error;
    }

    let result;
    try {
        result = await providers[payment.provider].refund({
            providerPaymentId: payment.providerPaymentId,
            providerOrderId: payment.orderId,
            amount: refundAmount,
            idempotencyKey,
            notes: { refundId: String(row.id), reason: String(reason || "").slice(0, 200) },
        });
    } catch (error) {
        await prisma.payment.update({ where: { id: payment.id }, data: { refundedAmount: { decrement: refundAmount } } });
        await prisma.paymentRefund.update({ where: { id: row.id }, data: { status: "FAILED", reason: `${reason || ""} [${error.code || "ERROR"}: ${error.message}]`.trim().slice(0, 500) } });
        throw error instanceof ProviderError ? new CheckoutError(error.status, error.code, error.message) : error;
    }

    const fullyRefunded = payment.refundedAmount + refundAmount >= payment.amount;
    const [updatedRefund] = await Promise.all([
        prisma.paymentRefund.update({ where: { id: row.id }, data: { providerRefundId: result.providerRefundId, status: result.status } }),
        prisma.payment.update({ where: { id: payment.id }, data: { status: fullyRefunded ? "REFUNDED" : "PARTIALLY_REFUNDED" } }),
    ]);
    const accessRevoked = fullyRefunded ? await revokeAccess(payment) : 0;
    if (payment.userId) {
        await notifications.notify(payment.userId, {
            category: "paymentAlerts",
            type: fullyRefunded ? "payment.refunded" : "payment.partially_refunded",
            title: fullyRefunded ? "Refund issued" : "Partial refund issued",
            message: `A refund of ₹${(refundAmount / 100).toFixed(2)} for "${payment.courseTitle || "your course"}" has been issued.${accessRevoked > 0 ? " Your access to this course has ended." : ""}`,
            link: null,
            data: { paymentId: payment.id, refundId: row.id, amount: refundAmount },
        });
    }
    return { refund: refundView(updatedRefund), replayed: false, fullyRefunded, accessRevoked: accessRevoked > 0, remaining: remaining - refundAmount };
}

async function markRefund({ providerRefundId, status }) {
    if (!providerRefundId) return { tracked: false };
    const result = await prisma.paymentRefund.updateMany({ where: { providerRefundId }, data: { status } });
    return { tracked: result.count > 0 };
}

// ---------------------------------------------------------------- webhook

/** Turns a provider event into { eventId, type, action, data }. */
function parseEvent(providerName, rawBody, headers) {
    const body = JSON.parse(rawBody);
    if (providerName === "razorpay") {
        const payment = body.payload?.payment?.entity || {};
        const refundEntity = body.payload?.refund?.entity || {};
        const eventId = String(headers["x-razorpay-event-id"] || "") || crypto.createHash("sha256").update(rawBody).digest("hex");
        const map = {
            "payment.captured": { action: "paid", data: { providerOrderId: payment.order_id, providerPaymentId: payment.id, amount: payment.amount, currency: payment.currency } },
            "order.paid": { action: "paid", data: { providerOrderId: payment.order_id || body.payload?.order?.entity?.id, providerPaymentId: payment.id, amount: payment.amount, currency: payment.currency } },
            "payment.failed": { action: "failed", data: { providerOrderId: payment.order_id, reason: payment.error_description || payment.error_code } },
            "refund.processed": { action: "refund", data: { providerRefundId: refundEntity.id, status: "PROCESSED" } },
            "refund.failed": { action: "refund", data: { providerRefundId: refundEntity.id, status: "FAILED" } },
        };
        return { eventId, type: body.event, ...(map[body.event] || { action: "ignore" }) };
    }
    const object = body.data?.object || {};
    const map = {
        "payment_intent.succeeded": { action: "paid", data: { providerOrderId: object.id, providerPaymentId: object.latest_charge || object.id, amount: object.amount_received ?? object.amount, currency: object.currency } },
        "payment_intent.payment_failed": { action: "failed", data: { providerOrderId: object.id, reason: object.last_payment_error?.message } },
        "refund.updated": { action: "refund", data: { providerRefundId: object.id, status: object.status === "succeeded" ? "PROCESSED" : object.status === "failed" ? "FAILED" : "PENDING" } },
    };
    return { eventId: body.id, type: body.type, ...(map[body.type] || { action: "ignore" }) };
}

/**
 * POST /webhooks/payment. The provider comes from the signature header. A
 * repeated event id is acknowledged without running again; an event that
 * failed earlier is retried.
 */
async function handleWebhook(rawBody, headers) {
    const providerName = headers["stripe-signature"] ? "stripe" : headers["x-razorpay-signature"] ? "razorpay" : null;
    if (!providerName) throw new CheckoutError(400, "SIGNATURE_MISSING", "Webhook signature header is missing.");
    if (typeof rawBody !== "string" || !rawBody) throw new CheckoutError(400, "INVALID_PAYLOAD", "Webhook body is empty.");
    let valid;
    try {
        valid = providers[providerName].verifyWebhook(rawBody, headers);
    } catch (error) {
        throw error instanceof ProviderError ? new CheckoutError(error.status, error.code, error.message) : error;
    }
    if (!valid) throw new CheckoutError(400, "INVALID_SIGNATURE", "Webhook signature is invalid.");

    let event;
    try {
        event = parseEvent(providerName, rawBody, headers);
    } catch {
        throw new CheckoutError(400, "INVALID_PAYLOAD", "Webhook body is not valid JSON.");
    }
    if (!event.eventId) throw new CheckoutError(400, "INVALID_PAYLOAD", "Webhook event has no id.");

    let record;
    try {
        record = await prisma.paymentWebhookEvent.create({ data: { provider: providerName, eventId: event.eventId, type: String(event.type || "unknown") } });
    } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        const existing = await prisma.paymentWebhookEvent.findUnique({ where: { provider_eventId: { provider: providerName, eventId: event.eventId } } });
        if (existing.status !== "FAILED") return { provider: providerName, eventId: event.eventId, type: event.type, duplicate: true, status: existing.status };
        record = await prisma.paymentWebhookEvent.update({ where: { id: existing.id }, data: { status: "RECEIVED", error: null } });
    }

    try {
        let outcome;
        if (event.action === "paid") outcome = await markPaid({ provider: providerName, ...event.data });
        else if (event.action === "failed") outcome = await markFailed(event.data);
        else if (event.action === "refund") outcome = await markRefund(event.data);
        else outcome = { tracked: false };
        const status = event.action === "ignore" || outcome.tracked === false ? "IGNORED" : "PROCESSED";
        await prisma.paymentWebhookEvent.update({ where: { id: record.id }, data: { status, processedAt: new Date() } });
        return {
            provider: providerName,
            eventId: event.eventId,
            type: event.type,
            duplicate: false,
            status,
            ...(outcome.order ? { orderStatus: outcome.order.status } : {}),
            ...(outcome.enrollmentId ? { enrollmentId: outcome.enrollmentId } : {}),
            ...(outcome.ignored ? { ignored: outcome.ignored } : {}),
        };
    } catch (error) {
        await prisma.paymentWebhookEvent.update({ where: { id: record.id }, data: { status: "FAILED", error: String(error.message).slice(0, 500) } });
        throw error;
    }
}

module.exports = {
    CheckoutError,
    createIntent,
    clientPayload,
    orderView,
    validateDiscount,
    markPaid,
    markFailed,
    getStatus,
    refund,
    handleWebhook,
};
