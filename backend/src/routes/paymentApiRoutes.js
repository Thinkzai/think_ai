// J12: mounted at /api/payments and /api/v1/payments BEFORE the older payment
// router (src/routes/paymentRoutes.js keeps Razorpay order/verify/callback,
// /confirm, /receipt and the provider-specific webhooks).
const express = require("express");
const rateLimit = require("express-rate-limit");
const { authenticateToken, authorizeRoles } = require("../../middleware/lmsLegacyAccess");
const c = require("../controllers/checkoutController");

const router = express.Router();
const signedIn = [authenticateToken];
const adminOnly = [authenticateToken, authorizeRoles("Admin")];

// Discount codes are short; slow down guessing.
const discountLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: 20,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { success: false, code: "RATE_LIMITED", message: "Too many discount checks. Try again in a minute." },
});

/**
 * @swagger
 * tags:
 *   name: Payments
 *   description: |
 *     J12 checkout for Razorpay and Stripe. The server sets the price from the course and applies
 *     the discount; the client never sends an amount. Amounts are in paise.
 *     Flow: POST /api/payments/intent -> pay in the Razorpay / Stripe SDK -> the verified webhook
 *     (POST /api/webhooks/payment) enrolls the learner and unlocks the course -> poll
 *     GET /api/payments/{id}/status.
 * components:
 *   schemas:
 *     PaymentOrder:
 *       type: object
 *       properties:
 *         id: { type: integer }
 *         provider: { type: string, enum: [razorpay, stripe] }
 *         orderId: { type: string, description: "Razorpay order id or Stripe PaymentIntent id" }
 *         paymentId: { type: string, nullable: true }
 *         status: { type: string, enum: [CREATED, PAID, FAILED] }
 *         courseId: { type: integer }
 *         baseAmount: { type: integer, example: 499900 }
 *         discountCode: { type: string, nullable: true }
 *         discountAmount: { type: integer, example: 124975 }
 *         amount: { type: integer, example: 374925 }
 *         currency: { type: string, example: INR }
 *         enrollmentId: { type: integer, nullable: true }
 *         refundedAmount: { type: integer }
 *     PaymentError:
 *       type: object
 *       properties:
 *         success: { type: boolean, example: false }
 *         code: { type: string, example: INVALID_DISCOUNT }
 *         message: { type: string }
 *         field: { type: string, nullable: true }
 *         details: { type: object, nullable: true }
 */

/**
 * @swagger
 * /api/payments/intent:
 *   post:
 *     summary: Start a checkout (Razorpay order or Stripe PaymentIntent)
 *     description: Send an Idempotency-Key header; repeating the request with the same key returns the same checkout instead of creating a second one.
 *     tags: [Payments]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: header, name: Idempotency-Key, schema: { type: string, minLength: 8, maxLength: 100 } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [courseId]
 *             properties:
 *               courseId: { type: integer }
 *               provider: { type: string, enum: [razorpay, stripe], default: razorpay }
 *               discountCode: { type: string, example: WELCOME25 }
 *               department: { type: string }
 *               costCenter: { type: string, example: "EN-1234" }
 *     responses:
 *       201: { description: "Checkout created. data.checkout has orderId + keyId (Razorpay) or clientSecret + publishableKey (Stripe)" }
 *       200: { description: Same Idempotency-Key - the first checkout is returned (replayed true) }
 *       400: { description: "VALIDATION_ERROR, INVALID_DISCOUNT, AMOUNT_TOO_LOW", content: { application/json: { schema: { $ref: '#/components/schemas/PaymentError' } } } }
 *       404: { description: COURSE_NOT_FOUND }
 *       409: { description: "ALREADY_ENROLLED, IDEMPOTENCY_KEY_REUSED" }
 *       503: { description: "RAZORPAY_NOT_CONFIGURED / STRIPE_NOT_CONFIGURED" }
 */
router.post("/intent", ...signedIn, c.createIntent);

/**
 * @swagger
 * /api/payments/validate-discount:
 *   post:
 *     summary: Check a discount code
 *     description: Uses the client discount table (expiry, department, cost center "XX-0000"). Usage is counted from paid orders, so maxUses survives restarts. Rate limited to 20 per minute.
 *     tags: [Payments]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code]
 *             properties:
 *               code: { type: string, example: WELCOME25 }
 *               courseId: { type: integer, description: "Preferred: use the server price" }
 *               amount: { type: number, description: "Rupees, if no courseId" }
 *               department: { type: string }
 *               costCenter: { type: string }
 *     responses:
 *       200: { description: "Valid: discountAmount (rupees), discountAmountPaise, finalAmountPaise" }
 *       400: { description: "DISCOUNT_EXPIRED, DISCOUNT_DEPLETED, DISCOUNT_INELIGIBLE, DISCOUNT_INVALID_FORMAT" }
 *       404: { description: DISCOUNT_UNKNOWN }
 *       429: { description: RATE_LIMITED }
 */
router.post("/validate-discount", discountLimiter, c.validateDiscount);

/**
 * @swagger
 * /api/payments/refund:
 *   post:
 *     summary: Refund a payment (Admin)
 *     description: Full refund by default, or a partial amount in paise. Never more than was paid. A full refund removes course access. Requires an Idempotency-Key header.
 *     tags: [Payments]
 *     security: [{ bearerAuth: [] }]
 *     parameters:
 *       - { in: header, name: Idempotency-Key, required: true, schema: { type: string } }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [paymentId]
 *             properties:
 *               paymentId: { oneOf: [{ type: integer }, { type: string }], description: "Payment id or provider payment id (pay_...)" }
 *               amount: { type: integer, description: "Paise. Leave out for a full refund." }
 *               reason: { type: string }
 *     responses:
 *       201: { description: Refund created }
 *       200: { description: Same Idempotency-Key - the first refund is returned }
 *       400: { description: "VALIDATION_ERROR, REFUND_TOO_LARGE" }
 *       404: { description: PAYMENT_NOT_FOUND }
 *       409: { description: "ALREADY_REFUNDED, REFUND_CONFLICT" }
 *       502: { description: Provider error (nothing is refunded) }
 */
router.post("/refund", ...adminOnly, c.refund);

/**
 * @swagger
 * /api/payments/{id}/status:
 *   get:
 *     summary: Payment status
 *     description: id can be the checkout id, the provider order id or the payment id. Learners only see their own payments.
 *     tags: [Payments]
 *     security: [{ bearerAuth: [] }]
 *     parameters: [{ in: path, name: id, required: true, schema: { type: string } }]
 *     responses:
 *       200: { description: Status, content: { application/json: { schema: { $ref: '#/components/schemas/PaymentOrder' } } } }
 *       404: { description: PAYMENT_NOT_FOUND }
 */
router.get("/:id/status", ...signedIn, c.getStatus);

/**
 * @swagger
 * /api/webhooks/payment:
 *   post:
 *     summary: Payment webhook (Razorpay and Stripe)
 *     description: |
 *       Razorpay: X-Razorpay-Signature (HMAC of the raw body). Stripe: Stripe-Signature (t=..., v1=...;
 *       older than 5 minutes is rejected). Each event id is processed once; repeats return duplicate true.
 *       Handled: payment.captured, order.paid, payment.failed, refund.processed, refund.failed,
 *       payment_intent.succeeded, payment_intent.payment_failed, refund.updated.
 *     tags: [Payments]
 *     responses:
 *       200: { description: Received }
 *       400: { description: "SIGNATURE_MISSING, INVALID_SIGNATURE, INVALID_PAYLOAD" }
 *       503: { description: PAYMENT_WEBHOOK_NOT_CONFIGURED }
 */
const webhookRouter = express.Router();
webhookRouter.post("/payment", c.webhook);

module.exports = { router, webhookRouter };
