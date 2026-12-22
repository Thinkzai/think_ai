// J12: thin adapters for Razorpay and Stripe. Each provider can create a
// checkout, refund a payment and verify a webhook signature. Secret keys stay
// on the server; only public keys are ever returned to the client.
const crypto = require("crypto");
const razorpay = require("./razorpayService");

class ProviderError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

const timingSafeEqualHex = (a, b) => {
    const x = Buffer.from(String(a || ""), "utf8");
    const y = Buffer.from(String(b || ""), "utf8");
    return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

// ---------------------------------------------------------------- Razorpay

const razorpayProvider = {
    name: "razorpay",
    minAmount: 100, // ₹1
    isConfigured: () => Boolean(razorpay.getConfig()),
    publicConfig: () => {
        const c = razorpay.getConfig();
        return c ? { keyId: c.keyId, mode: c.mode } : null;
    },
    async createCheckout({ amount, currency, receipt, notes }) {
        const order = await wrapRazorpay(() => razorpay.razorpayRequest("/orders", { method: "POST", body: { amount, currency, receipt, notes } }));
        return { providerOrderId: order.id, client: { orderId: order.id, keyId: razorpay.getConfig().keyId } };
    },
    async refund({ providerPaymentId, amount, idempotencyKey, notes }) {
        const refund = await wrapRazorpay(() =>
            razorpay.razorpayRequest(`/payments/${encodeURIComponent(providerPaymentId)}/refund`, {
                method: "POST",
                body: { amount, speed: "normal", receipt: String(idempotencyKey).slice(0, 40), notes },
            })
        );
        return { providerRefundId: refund.id, status: refund.status === "processed" ? "PROCESSED" : "PENDING" };
    },
    webhookSecret: () => (process.env.RAZORPAY_WEBHOOK_SECRET || process.env.PAYMENT_WEBHOOK_SECRET || "").trim() || null,
    /** Razorpay: hex HMAC-SHA256 of the raw body in X-Razorpay-Signature. */
    verifyWebhook(rawBody, headers) {
        const secret = this.webhookSecret();
        if (!secret) throw new ProviderError(503, "PAYMENT_WEBHOOK_NOT_CONFIGURED", "Razorpay webhooks are not configured on this server.");
        const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
        return timingSafeEqualHex(expected, String(headers["x-razorpay-signature"] || "").trim().toLowerCase());
    },
};

async function wrapRazorpay(fn) {
    try {
        return await fn();
    } catch (error) {
        if (error instanceof razorpay.RazorpayError) throw new ProviderError(error.status, error.code, error.message);
        throw error;
    }
}

// ---------------------------------------------------------------- Stripe

const STRIPE_API = "https://api.stripe.com/v1";
const STRIPE_TOLERANCE_SECONDS = 300;

function stripeKey() {
    return (process.env.STRIPE_SECRET_KEY || "").trim() || null;
}

/** Stripe wants form-encoded bodies with bracketed keys (metadata[userId]=1). */
function formEncode(params, prefix = "", out = new URLSearchParams()) {
    for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null) continue;
        const name = prefix ? `${prefix}[${key}]` : key;
        if (typeof value === "object") formEncode(value, name, out);
        else out.append(name, String(value));
    }
    return out;
}

async function stripeRequest(path, params, idempotencyKey) {
    const key = stripeKey();
    if (!key) throw new ProviderError(503, "STRIPE_NOT_CONFIGURED", "Stripe keys are not configured on this server.");
    let response;
    try {
        response = await fetch(`${STRIPE_API}${path}`, {
            method: "POST",
            headers: {
                Authorization: `Bearer ${key}`,
                "Content-Type": "application/x-www-form-urlencoded",
                ...(idempotencyKey ? { "Idempotency-Key": String(idempotencyKey) } : {}),
            },
            body: formEncode(params).toString(),
        });
    } catch {
        throw new ProviderError(502, "STRIPE_UNREACHABLE", "Could not reach Stripe. Check the internet connection.");
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new ProviderError(502, "STRIPE_API_ERROR", data?.error?.message || `Stripe returned HTTP ${response.status}`);
    return data;
}

const stripeProvider = {
    name: "stripe",
    minAmount: 5000, // Stripe's minimum charge is about US$0.50, so ₹50
    isConfigured: () => Boolean(stripeKey()),
    publicConfig: () => {
        const key = stripeKey();
        return key ? { publishableKey: (process.env.STRIPE_PUBLISHABLE_KEY || "").trim() || null, mode: key.startsWith("sk_live_") ? "live" : "test" } : null;
    },
    async createCheckout({ amount, currency, notes, idempotencyKey }) {
        const intent = await stripeRequest(
            "/payment_intents",
            { amount, currency: currency.toLowerCase(), metadata: notes, "automatic_payment_methods[enabled]": "true" },
            idempotencyKey ? `intent-${idempotencyKey}` : undefined
        );
        return {
            providerOrderId: intent.id,
            client: { paymentIntentId: intent.id, clientSecret: intent.client_secret, publishableKey: (process.env.STRIPE_PUBLISHABLE_KEY || "").trim() || null },
        };
    },
    async refund({ providerPaymentId, providerOrderId, amount, idempotencyKey, notes }) {
        const refund = await stripeRequest(
            "/refunds",
            { ...(providerOrderId?.startsWith("pi_") ? { payment_intent: providerOrderId } : { charge: providerPaymentId }), amount, metadata: notes },
            `refund-${idempotencyKey}`
        );
        return { providerRefundId: refund.id, status: refund.status === "succeeded" ? "PROCESSED" : refund.status === "failed" ? "FAILED" : "PENDING" };
    },
    webhookSecret: () => (process.env.STRIPE_WEBHOOK_SECRET || "").trim() || null,
    /**
     * Stripe: header `t=<unix>,v1=<hex>[,v1=...]`; v1 = HMAC-SHA256(secret,
     * `${t}.${rawBody}`). Rejects timestamps older than 5 minutes (replays).
     */
    verifyWebhook(rawBody, headers, nowSeconds = Math.floor(Date.now() / 1000)) {
        const secret = this.webhookSecret();
        if (!secret) throw new ProviderError(503, "PAYMENT_WEBHOOK_NOT_CONFIGURED", "Stripe webhooks are not configured on this server.");
        const parts = String(headers["stripe-signature"] || "").split(",").map((p) => p.trim().split("="));
        const t = Number(parts.find(([k]) => k === "t")?.[1]);
        const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
        if (!Number.isFinite(t) || signatures.length === 0) return false;
        if (Math.abs(nowSeconds - t) > STRIPE_TOLERANCE_SECONDS) return false;
        const expected = crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
        return signatures.some((sig) => timingSafeEqualHex(expected, sig));
    },
};

const providers = { razorpay: razorpayProvider, stripe: stripeProvider };

function getProvider(name) {
    const provider = providers[name];
    if (!provider) throw new ProviderError(400, "VALIDATION_ERROR", "provider must be razorpay or stripe");
    return provider;
}

/** Test helper: builds a valid Stripe-Signature header. */
function signStripe(rawBody, secret, t = Math.floor(Date.now() / 1000)) {
    return `t=${t},v1=${crypto.createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex")}`;
}

module.exports = { ProviderError, providers, getProvider, signStripe, formEncode };
