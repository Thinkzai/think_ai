// J4: records each verified payment in the Payment table so the admin
// dashboard can report revenue. Recording is idempotent (providerPaymentId is
// unique) and never blocks the learner: if the write fails, the course is
// still unlocked and the error is only logged.
const prisma = require("../../../config/database");

/**
 * Saves one verified payment. Safe to call more than once for the same
 * payment: the second call leaves the existing row unchanged.
 * @param {object} payment
 * @param {string} payment.paymentId Provider payment id (e.g. pay_...)
 * @param {number} payment.amount Amount in the smallest unit (paise)
 * @returns {Promise<object|null>} The stored row, or null if it could not be saved.
 */
async function recordPayment({
    provider = "razorpay",
    paymentId,
    orderId,
    userId,
    courseId,
    courseTitle,
    email,
    amount,
    currency = "INR",
    mode,
    status = "CAPTURED",
} = {}) {
    if (typeof paymentId !== "string" || !paymentId.trim()) return null;
    const amountInt = Number.parseInt(amount, 10);
    if (!Number.isFinite(amountInt) || amountInt < 0) return null;

    const toId = (value) => {
        const n = Number.parseInt(value, 10);
        return Number.isInteger(n) && n > 0 ? n : null;
    };

    try {
        return await prisma.payment.upsert({
            where: { providerPaymentId: paymentId.trim() },
            update: {},
            create: {
                provider,
                providerPaymentId: paymentId.trim(),
                orderId: orderId || null,
                userId: toId(userId),
                courseId: toId(courseId),
                courseTitle: courseTitle || null,
                email: email ? String(email).trim().toLowerCase() : null,
                amount: amountInt,
                currency: currency || "INR",
                status,
                mode: mode || null,
            },
        });
    } catch (error) {
        console.warn(`[payments] could not record payment ${paymentId}: ${error.message}`);
        return null;
    }
}

module.exports = { recordPayment };
