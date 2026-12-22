// J12: handlers for intent, webhook, status, discount validation and refunds.
const { z } = require("zod");
const checkout = require("../services/payments/checkoutService");
const paymentStatusStore = require("../services/payments/paymentStatusStore");

const positiveId = (name) => z.coerce.number({ invalid_type_error: `${name} must be a number` }).int().positive(`${name} must be a positive number`);
const idempotencyKeySchema = z
    .string()
    .trim()
    .min(8, "Idempotency-Key must be 8-100 characters")
    .max(100, "Idempotency-Key must be 8-100 characters")
    .regex(/^[A-Za-z0-9_.:-]+$/, "Idempotency-Key may only use letters, digits and _ . : -");

const intentSchema = z
    .object({
        courseId: positiveId("courseId"),
        provider: z.enum(["razorpay", "stripe"]).optional().default("razorpay"),
        discountCode: z.string().trim().min(1).max(50).optional(),
        department: z.string().trim().max(100).optional(),
        costCenter: z.string().trim().regex(/^[A-Z]{2}-\d{4}$/, "Format: XX-0000").optional(),
    })
    .strict();

const discountSchema = z
    .object({
        code: z.string({ required_error: "Discount code is required" }).trim().min(1, "Discount code is required").max(50),
        courseId: positiveId("courseId").optional(),
        amount: z.coerce.number().min(0).optional(),
        department: z.string().trim().max(100).optional(),
        costCenter: z.string().trim().max(20).optional(),
    })
    .refine((v) => v.courseId || v.amount !== undefined, { message: "Send courseId (or amount)", path: ["courseId"] });

const refundSchema = z
    .object({
        paymentId: z.union([positiveId("paymentId"), z.string().trim().min(3).max(100)]),
        amount: z.coerce.number().int("amount is in paise and must be a whole number").positive("amount must be more than 0").optional(),
        reason: z.string().trim().max(300).optional(),
        idempotencyKey: idempotencyKeySchema.optional(),
    })
    .strict();

class ValidationFailure extends Error {
    constructor(error) {
        super("validation");
        this.zodError = error;
    }
}
function parse(schema, value) {
    const result = schema.safeParse(value);
    if (!result.success) throw new ValidationFailure(result.error);
    return result.data;
}

function handle(label, fn) {
    return async (req, res) => {
        try {
            await fn(req, res);
        } catch (error) {
            if (error instanceof ValidationFailure) {
                const issue = error.zodError.issues[0];
                const field = issue.path.join(".") || undefined;
                return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: issue.message, ...(field ? { field } : {}) });
            }
            if (error instanceof checkout.CheckoutError || (error?.status && error?.code)) {
                return res.status(error.status).json({
                    success: false,
                    code: error.code,
                    message: error.message,
                    ...(error.field ? { field: error.field } : {}),
                    ...(error.details ? { details: error.details } : {}),
                });
            }
            console.error(`[payments] ${label} failed:`, error);
            return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." });
        }
    };
}

const currentUser = (req) => req.lmsUser || req.user;
const headerKey = (req) => {
    const raw = req.get("Idempotency-Key");
    return raw === undefined ? undefined : parse(idempotencyKeySchema, raw);
};

const createIntent = handle("intent", async (req, res) => {
    const body = parse(intentSchema, req.body || {});
    const user = currentUser(req);
    const { order, replayed } = await checkout.createIntent(user, body, headerKey(req));
    return res.status(replayed ? 200 : 201).json({
        success: true,
        replayed,
        data: { ...checkout.orderView(order), checkout: checkout.clientPayload(order, user) },
    });
});

const validateDiscount = handle("validate discount", async (req, res) => {
    const body = parse(discountSchema, req.body || {});
    const result = await checkout.validateDiscount(body);
    if (!result.valid) {
        return res.status(result.status === "unknown" ? 404 : 400).json({ success: false, code: `DISCOUNT_${String(result.status).toUpperCase().replace(/-/g, "_")}`, status: result.status, message: result.message });
    }
    return res.status(200).json({ success: true, data: result });
});

const getStatus = handle("status", async (req, res) => {
    const id = parse(z.string().trim().min(1).max(100), req.params.id);
    const data = await checkout.getStatus(id, currentUser(req));
    if (data) return res.status(200).json({ success: true, data });
    // Checkouts confirmed through the older /payments/confirm flow.
    const legacy = paymentStatusStore.getStatus(id);
    if (legacy) return res.status(200).json({ success: true, data: legacy });
    return res.status(404).json({ success: false, code: "PAYMENT_NOT_FOUND", message: "Payment not found" });
});

const refund = handle("refund", async (req, res) => {
    const body = parse(refundSchema, req.body || {});
    const key = headerKey(req) || body.idempotencyKey;
    if (!key) return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "Send an Idempotency-Key header so a retried refund is not paid twice.", field: "Idempotency-Key" });
    const result = await checkout.refund(currentUser(req), body, key);
    return res.status(result.replayed ? 200 : 201).json({ success: true, ...result, data: result.refund });
});

const webhook = handle("webhook", async (req, res) => {
    const raw = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString("utf8") : typeof req.rawBody === "string" ? req.rawBody : "";
    const result = await checkout.handleWebhook(raw, req.headers);
    return res.status(200).json({ received: true, ...result });
});

module.exports = { createIntent, validateDiscount, getStatus, refund, webhook };
