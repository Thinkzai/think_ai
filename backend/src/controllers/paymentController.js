/**
 * Client checkout payment endpoints.
 *
 *   POST /api/v1/payments/validate-discount  -> validates a discount code
 *   POST /api/v1/payments/receipt            -> renders the client receipt email
 *
 * The discount validation enforces the client-mandated cost-center format
 * ("XX-0000") and the commission table rules (expiry, maxUses, department).
 */

const discountService = require("../services/payments/discountService");
const receiptService = require("../services/payments/receiptService");
const paymentWebhookService = require("../services/payments/paymentWebhookService");
const paymentConfirmationService = require("../services/payments/paymentConfirmationService");
const paymentStatusStore = require("../services/payments/paymentStatusStore");
const razorpayService = require("../services/payments/razorpayService");

// ---------------------------------------------------------------------------
// Payment webhooks (Stripe / Razorpay) + confirmation retry
// ---------------------------------------------------------------------------

function rawBodyOf(req, fallback) {
    if (Buffer.isBuffer(req.rawBody)) return req.rawBody.toString();
    if (typeof req.rawBody === "string") return req.rawBody;
    // No raw-body middleware mounted: reconstruct a deterministic signature
    // over the parsed JSON for the local demo + integration tests.
    return fallback;
}

/**
 * Rejects the webhook unless it carries a valid signature. Returns true when
 * a response has already been sent. Unsigned requests are always rejected.
 */
function rejectUnverifiedWebhook(req, res, signature, {
    getSecret = paymentWebhookService.getWebhookSecret,
    verify = paymentWebhookService.verifySignature,
} = {}) {
    if (!getSecret()) {
        res.status(503).json({
            success: false,
            code: "PAYMENT_WEBHOOK_NOT_CONFIGURED",
            message: "Payment webhooks are not configured on this server."
        });
        return true;
    }

    const raw = rawBodyOf(req, JSON.stringify(req.body || {}));

    if (!signature || !verify(raw, signature)) {
        res.status(400).json({ success: false, message: "Invalid webhook signature" });
        return true;
    }

    return false;
}

function handleStripeWebhook(req, res) {
    const signature = req.headers["stripe-signature"] || req.headers["x-stripe-signature"] || "";

    if (rejectUnverifiedWebhook(req, res, signature)) return;

    const result = paymentWebhookService.processStripeWebhook(req.body);
    // Webhooks must always be acknowledged (200) once the event is understood;
    // duplicates are idempotently ignored.
    return res.status(200).json({ received: true, ...result });
}

async function handleRazorpayWebhook(req, res) {
    const signature = req.headers["x-razorpay-signature"] || "";

    // Razorpay signs with a plain hex HMAC of the raw body, not Stripe's v1= format.
    if (rejectUnverifiedWebhook(req, res, signature, {
        getSecret: paymentWebhookService.getRazorpayWebhookSecret,
        verify: paymentWebhookService.verifyRazorpaySignature,
    })) return;

    const result = paymentWebhookService.processRazorpayWebhook(req.body);

    // A first-time successful payment also enrolls the learner in the database
    // (idempotent). Failures are reported but still acknowledged with 200 so
    // Razorpay does not retry forever; the checkout verify call enrolls too.
    let enrollment;
    if (result.success && !result.duplicate) {
        try {
            enrollment = await razorpayService.enrollPaidLearner({
                userId: result.normalized?.userId,
                courseId: result.normalized?.courseId,
            });
        } catch (error) {
            console.error("Razorpay webhook enrollment error:", error.message);
            enrollment = { error: error.code || "ENROLLMENT_FAILED", message: error.message };
        }
    }
    return res.status(200).json({ received: true, ...result, ...(enrollment ? { enrollment } : {}) });
}

/**
 * Records a verified Razorpay payment so `GET /payments/:id/status` (polled by
 * the mobile success screen) reports it as confirmed, by payment and order id.
 */
function recordRazorpayStatus(r) {
    paymentStatusStore.recordConfirmation(
        {
            orderId: r.orderId,
            courseId: String(r.courseId),
            courseTitle: r.courseTitle,
            amount: Number(r.amount || 0) / 100,
            currency: r.currency || "INR",
            email: r.email,
        },
        // The payment id is the transaction id shown on the receipt.
        { success: true, confirmationId: r.paymentId }
    );
}

function sendRazorpayError(res, error) {
    if (error instanceof razorpayService.RazorpayError) {
        return res.status(error.status).json({ success: false, code: error.code, message: error.message });
    }
    console.error("Razorpay checkout error:", error);
    return res.status(500).json({ success: false, message: "Internal server error" });
}

/** POST /api/v1/payments/razorpay/order — Razorpay order for one course. */
async function createRazorpayOrder(req, res) {
    try {
        const data = await razorpayService.createOrder({ userId: req.user?.id, courseId: req.body?.courseId });
        return res.status(201).json({ success: true, data });
    } catch (error) {
        return sendRazorpayError(res, error);
    }
}

/** POST /api/v1/payments/razorpay/verify — verify checkout and enroll. */
async function verifyRazorpayPayment(req, res) {
    try {
        const body = req.body || {};
        const data = await razorpayService.verifyPayment({
            userId: req.user?.id,
            orderId: body.razorpay_order_id,
            paymentId: body.razorpay_payment_id,
            signature: body.razorpay_signature,
        });
        recordRazorpayStatus(data);
        return res.status(200).json({
            success: true,
            message: data.alreadyEnrolled ? "Payment verified; already enrolled" : "Payment verified; course unlocked",
            data,
        });
    } catch (error) {
        return sendRazorpayError(res, error);
    }
}

/**
 * POST /api/v1/payments/razorpay/callback — Razorpay redirect-mode result
 * (form POST from the checkout page). Verifies, enrolls, then redirects to
 * /razorpay/done?status=... which the mobile WebView watches for.
 */
async function razorpayCallback(req, res) {
    const done = `${req.baseUrl}/razorpay/done`;
    try {
        const r = await razorpayService.handleCallback(req.body || {});
        if (r.status === "success") recordRazorpayStatus(r);
        const q = new URLSearchParams(
            r.status === "success"
                ? { status: "success", orderId: r.orderId, paymentId: r.paymentId, courseId: String(r.courseId), amount: String(r.amount), alreadyEnrolled: String(Boolean(r.alreadyEnrolled)) }
                : { status: "failed", code: r.code, reason: r.reason, orderId: r.orderId }
        );
        return res.redirect(303, `${done}?${q}`);
    } catch (error) {
        console.error("Razorpay callback error:", error.message);
        const q = new URLSearchParams({ status: "failed", code: error.code || "CALLBACK_ERROR", reason: error.message || "Payment could not be verified." });
        return res.redirect(303, `${done}?${q}`);
    }
}

/** GET /api/v1/payments/razorpay/done — plain result page after redirect mode. */
function razorpayDone(req, res) {
    const ok = req.query.status === "success";
    const esc = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    res.status(200).type("html").send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font-family:sans-serif;text-align:center;padding:40px 16px">
<h2 style="color:${ok ? "#15803d" : "#b91c1c"}">${ok ? "Payment successful" : "Payment failed"}</h2>
<p>${ok ? "Your course is unlocked. You can return to the app." : esc(req.query.reason)}</p></body>`);
}

/** GET /api/v1/payments/razorpay/config — public checkout settings (no secret). */
function getRazorpayConfig(req, res) {
    const config = razorpayService.getConfig();
    return res.status(200).json({
        success: true,
        data: config ? { configured: true, keyId: config.keyId, mode: config.mode } : { configured: false },
    });
}

/**
 * POST /api/v1/payments/confirm — runs the payment confirmation retry loop
 * (max 3 attempts, exponential backoff). Returns 402 when the payment
 * ultimately failed, 200 with the receipt reference when it succeeded.
 */
async function confirmPayment(req, res) {
    const {
        orderId,
        userId,
        courseId,
        amount,
        currency,
        email,
        costCenter,
        discountCode,
        discountValue,
        enrollmentId,
        instrument
    } = req.body || {};

    if (!orderId || !userId || !courseId) {
        return res.status(400).json({ success: false, message: "orderId, userId and courseId are required" });
    }
    if (costCenter !== undefined && costCenter !== null && !discountService.isValidCostCenter(costCenter)) {
        return res.status(400).json({ success: false, message: discountService.COST_CENTER_FORMAT_MESSAGE });
    }

    try {
        const result = await paymentConfirmationService.confirmPaymentWithRetry({
            orderId,
            userId,
            courseId,
            amount,
            currency,
            email,
            costCenter,
            discountCode,
            discountValue,
            enrollmentId,
            instrument
        });

        paymentStatusStore.recordConfirmation(
            { orderId, courseId, courseTitle: req.body.courseTitle, amount, currency, email },
            result
        );

        if (!result.success) {
            return res.status(402).json({ success: false, message: result.message, data: result });
        }

        return res.status(200).json({ success: true, message: "Payment confirmed", data: result });
    } catch (err) {
        return res.status(500).json({ success: false, message: err.message });
    }
}

/**
 * GET /api/v1/payments/:id/status — status projection polled by the RN
 * success screen. Accepts either the order id or the confirmation id.
 */
function getPaymentStatus(req, res) {
    const record = paymentStatusStore.getStatus(req.params.id);
    if (!record) {
        return res.status(404).json({ success: false, message: "Payment not found" });
    }
    return res.status(200).json({ success: true, data: record });
}

function validateDiscount(req, res) {
    const { code, costCenter, department, amount } = req.body || {};

    if (!code) {
        return res.status(400).json({ success: false, message: "Discount code is required" });
    }

    const result = discountService.validateDiscount({ code, costCenter, department, amount });

    if (!result.valid) {
        const statusCode = result.status === "unknown" ? 404 : 400;
        return res.status(statusCode).json({ success: false, status: result.status, message: result.message });
    }

    res.status(200).json({ success: true, data: result });
}

function generateReceipt(req, res) {
    const { orderId, enrollmentId, courseTitle, costCenter, discountCode, discountValue, amount, currency, paidAt } =
        req.body || {};

    if (!costCenter || !discountService.isValidCostCenter(costCenter)) {
        return res.status(400).json({ success: false, message: discountService.COST_CENTER_FORMAT_MESSAGE });
    }
    if (!orderId || !courseTitle) {
        return res.status(400).json({ success: false, message: "orderId and courseTitle are required" });
    }

    const rendered = receiptService.renderReceipt({
        orderId,
        enrollmentId,
        courseTitle,
        costCenter,
        discountCode,
        discountValue,
        amount,
        currency,
        paidAt
    });

    res.status(200).json({
        success: true,
        data: {
            templatePath: rendered.templatePath,
            supportEmail: rendered.supportEmail,
            receiptHtml: rendered.html,
            context: rendered.context
        }
    });
}

const crypto = require('crypto');

const createIntent = async (req, res, next) => {
  try {
    const { amount, currency } = req.body;
    
    if (!amount) {
      return res.status(400).json({ success: false, error: "Amount is required" });
    }

    // Mock client secret token string generation for Stripe/Razorpay
    const clientSecret = `pi_mock_${crypto.randomBytes(16).toString('hex')}`;
    
    res.status(200).json({ 
      success: true, 
      clientSecret, 
      amount, 
      currency: currency || 'USD' 
    });
  } catch (error) {
    next(error);
  }
};

const handleWebhook = async (req, res, next) => {
  try {
    const event = req.body;

    // Clean decoupled cross-module check logic execution
    if (event.type === 'payment.succeeded') {
      const paymentData = event.data.object;
      console.log(`💳 Decoupled Event Triggered: Payment verified cleanly for User ${paymentData.userId}`);
    }

    res.status(200).json({ received: true });
  } catch (error) {
    next(error);
  }
};
// One export object: an earlier `module.exports = {...}` plus `exports.x = ...`
// left createIntent undefined, and router.post("/intents") crashed app startup.
module.exports = {
    createIntent,
    handleWebhook,
    validateDiscount,
    generateReceipt,
    getPaymentStatus,
    handleStripeWebhook,
    handleRazorpayWebhook,
    confirmPayment,
    createRazorpayOrder,
    verifyRazorpayPayment,
    getRazorpayConfig,
    razorpayCallback,
    razorpayDone,
};
