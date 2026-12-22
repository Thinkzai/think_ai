/**
 * Payment routes (client checkout module).
 * Mounted from the forum router at both `/v1/payments` and the unversioned
 * `/payments` alias used by the mobile contract, so the endpoints are:
 *   POST /api/v1/payments/validate-discount
 *   POST /api/v1/payments/receipt
 *   GET  /api/v1/payments/:id/status           (mobile polling projection)
 *   POST /api/v1/payments/confirm              (retry + backoff confirmation)
 *   POST /api/v1/payments/webhooks/stripe      (idempotent webhook ingestion)
 *   POST /api/v1/payments/webhooks/razorpay    (idempotent webhook ingestion)
 *   GET  /api/v1/payments/razorpay/config      (public key id + test/live mode)
 *   POST /api/v1/payments/razorpay/order       (signed-in learner: order for a course)
 *   POST /api/v1/payments/razorpay/verify      (signed-in learner: verify + enroll)
 *   POST /api/v1/payments/razorpay/callback    (Razorpay redirect mode, mobile WebView)
 *   GET  /api/v1/payments/razorpay/done        (result page the app watches for)
 *   GET  /api/payments/:id/status              (unversioned contract alias)
 */

const express = require("express");

const router = express.Router();

const paymentController = require("../controllers/paymentController");
const authenticateToken = require("../../middleware/authenticateToken");
const requireRole = require("../../middleware/requireRole");

const signedIn = [authenticateToken, requireRole(["Learner"])];

/**
 * @swagger
 * /api/v1/payments/razorpay/config:
 *   get:
 *     summary: Razorpay checkout settings
 *     description: Public key id and whether the server uses Test (rzp_test_) or Live keys. The key secret is never returned.
 *     tags: [Payments]
 *     responses:
 *       200:
 *         description: Settings
 *         content:
 *           application/json:
 *             example: { success: true, data: { configured: true, keyId: "rzp_test_XXXXXXXX", mode: "test" } }
 * /api/v1/payments/razorpay/order:
 *   post:
 *     summary: Create a Razorpay order for a course
 *     description: Creates an INR order at the course price for the signed-in learner. Use the returned keyId and orderId to open Razorpay Checkout.
 *     tags: [Payments]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [courseId]
 *             properties:
 *               courseId: { type: integer, example: 1 }
 *     responses:
 *       201:
 *         description: Order created
 *         content:
 *           application/json:
 *             example: { success: true, data: { orderId: "order_XXXXXXXX", amount: 49900, currency: "INR", keyId: "rzp_test_XXXXXXXX", mode: "test", course: { id: 1, title: "Demo course", price: 499 } } }
 *       400: { description: "Invalid courseId, or the course is free (COURSE_NOT_PAYABLE)" }
 *       401: { description: Not signed in }
 *       404: { description: Course not found }
 *       502: { description: Razorpay API error }
 *       503: { description: Razorpay keys not configured (RAZORPAY_NOT_CONFIGURED) }
 * /api/v1/payments/razorpay/verify:
 *   post:
 *     summary: Verify a Razorpay payment and unlock the course
 *     description: Checks the checkout signature HMAC_SHA256(order_id|payment_id, key_secret), confirms the order belongs to the signed-in learner, and enrolls them (idempotent).
 *     tags: [Payments]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [razorpay_order_id, razorpay_payment_id, razorpay_signature]
 *             properties:
 *               razorpay_order_id: { type: string, example: "order_XXXXXXXX" }
 *               razorpay_payment_id: { type: string, example: "pay_XXXXXXXX" }
 *               razorpay_signature: { type: string, example: "9f3c...hex" }
 *     responses:
 *       200:
 *         description: Payment verified and learner enrolled
 *         content:
 *           application/json:
 *             example: { success: true, message: "Payment verified; course unlocked", data: { orderId: "order_XXXXXXXX", paymentId: "pay_XXXXXXXX", courseId: 1, enrollmentId: 12, alreadyEnrolled: false, mode: "test" } }
 *       400: { description: "Missing fields or invalid signature (INVALID_SIGNATURE)" }
 *       403: { description: "Order belongs to another account (ORDER_MISMATCH)" }
 *       409: { description: "Paid but no batch seat (NO_SEAT)" }
 *       503: { description: Razorpay keys not configured }
 */
/**
 * @swagger
 * /api/v1/payments/razorpay/callback:
 *   post:
 *     summary: Razorpay redirect-mode callback (mobile app)
 *     description: Razorpay posts the checkout result here (form fields razorpay_payment_id, razorpay_order_id, razorpay_signature, or error[...] on failure). The signature is verified, the learner named in the order is enrolled, and the response redirects (303) to /razorpay/done?status=success|failed.
 *     tags: [Payments]
 *     requestBody:
 *       content:
 *         application/x-www-form-urlencoded:
 *           schema:
 *             type: object
 *             properties:
 *               razorpay_payment_id: { type: string }
 *               razorpay_order_id: { type: string }
 *               razorpay_signature: { type: string }
 *     responses:
 *       303: { description: "Redirect to /api/v1/payments/razorpay/done with status=success or status=failed" }
 * /api/v1/payments/razorpay/done:
 *   get:
 *     summary: Result page after the redirect-mode callback
 *     tags: [Payments]
 *     parameters:
 *       - in: query
 *         name: status
 *         schema: { type: string, enum: [success, failed] }
 *     responses:
 *       200: { description: Simple HTML result page (the mobile app reads the query string) }
 */
router.post("/razorpay/callback", express.urlencoded({ extended: true }), paymentController.razorpayCallback);
router.get("/razorpay/done", paymentController.razorpayDone);
router.get("/razorpay/config", paymentController.getRazorpayConfig);
router.post("/razorpay/order", ...signedIn, paymentController.createRazorpayOrder);
router.post("/razorpay/verify", ...signedIn, paymentController.verifyRazorpayPayment);

router.post("/intents", paymentController.createIntent);
router.post("/validate-discount", paymentController.validateDiscount);
router.post("/receipt", paymentController.generateReceipt);
router.get("/:id/status", paymentController.getPaymentStatus);
router.post("/confirm", paymentController.confirmPayment);
router.post("/webhooks/stripe", paymentController.handleStripeWebhook);
router.post("/webhooks/razorpay", paymentController.handleRazorpayWebhook);

module.exports = router;
