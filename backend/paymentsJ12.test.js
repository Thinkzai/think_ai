// J12: checkout, webhook, status, discount and refund APIs over the real
// routes. The database and the Razorpay / Stripe APIs are stubbed, so no keys,
// network or Postgres are needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.ACCESS_TOKEN_SECRET ||= "j12-payment-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";
const ENV = {
    RAZORPAY_KEY_ID: "rzp_test_J12KEY",
    RAZORPAY_KEY_SECRET: "j12-razorpay-secret",
    RAZORPAY_WEBHOOK_SECRET: "j12-razorpay-webhook-secret",
    STRIPE_SECRET_KEY: "sk_test_j12",
    STRIPE_PUBLISHABLE_KEY: "pk_test_j12",
    STRIPE_WEBHOOK_SECRET: "whsec_j12",
};
const savedEnv = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
Object.assign(process.env, ENV);

const prisma = require("./config/database");
const enrollmentApi = require("./services/enrollmentApiService");
const { signStripe } = require("./src/services/payments/paymentProviders");

// ---------------- in-memory tables ----------------
const users = {
    1: { id: 1, name: "Admin A", email: "admin@x.test", role: "Admin" },
    4: { id: 4, name: "Learner Lee", email: "lee@x.test", role: "Learner" },
    6: { id: 6, name: "Learner Two", email: "two@x.test", role: "Learner" },
};
const ADMIN = 1, LEE = 4, TWO = 6;
const courses = {
    1: { id: 1, title: "Java Full Stack", price: 4999, status: "ACTIVE" },
    2: { id: 2, title: "Cheap", price: 0.5, status: "ACTIVE" },
    3: { id: 3, title: "Draft", price: 999, status: "INACTIVE" },
    4: { id: 4, title: "Python", price: 999, status: "ACTIVE" },
};
let seq = 1;
const orders = [];
const payments = [];
const refunds = [];
const events = [];
const redemptions = [];
const enrollments = []; // { id, email, courseId, courseAccess }
let depletedCode = null;

const uniqueError = () => Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
const saved = {};
function stub(model, method, fn) {
    saved[`${model}.${method}`] = prisma[model][method];
    prisma[model][method] = fn;
}
const byWhere = (rows, where) => rows.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) || null;

stub("user", "findUnique", async ({ where }) => users[where.id] || null);
stub("course", "findUnique", async ({ where }) => courses[where.id] || null);
stub("enrollment", "findFirst", async ({ where }) =>
    enrollments.find((e) => e.email === where.studentEmail.equals.toLowerCase() && e.courseId === where.batch.courseId && e.courseAccess === true) || null);
stub("enrollment", "update", async ({ where, data }) => Object.assign(enrollments.find((e) => e.id === where.id), data));
stub("enrollment", "updateMany", async ({ where, data }) => {
    const rows = enrollments.filter((e) => e.email === where.studentEmail.equals.toLowerCase() && e.courseId === where.batch.courseId && e.courseAccess === where.courseAccess);
    rows.forEach((e) => Object.assign(e, data));
    return { count: rows.length };
});
stub("paymentOrder", "findUnique", async ({ where }) => {
    if (where.userId_idempotencyKey) return byWhere(orders, where.userId_idempotencyKey);
    return byWhere(orders, where);
});
stub("paymentOrder", "findFirst", async ({ where }) => orders.find((o) => where.OR.some((c) => Object.entries(c).every(([k, v]) => o[k] === v))) || null);
stub("paymentOrder", "create", async ({ data }) => {
    if (data.idempotencyKey && orders.some((o) => o.userId === data.userId && o.idempotencyKey === data.idempotencyKey)) throw uniqueError();
    const row = { id: seq++, status: "CREATED", providerPaymentId: null, failureReason: null, enrollmentId: null, paidAt: null, createdAt: new Date(), ...data };
    orders.push(row);
    return row;
});
stub("paymentOrder", "updateMany", async ({ where, data }) => {
    const rows = orders.filter((o) => (where.id === undefined || o.id === where.id) && (where.providerOrderId === undefined || o.providerOrderId === where.providerOrderId) &&
        (typeof where.status === "string" ? o.status === where.status : where.status?.not ? o.status !== where.status.not : true));
    rows.forEach((o) => Object.assign(o, data));
    return { count: rows.length };
});
stub("paymentOrder", "update", async ({ where, data }) => Object.assign(orders.find((o) => o.id === where.id), data));
stub("discountRedemption", "count", async ({ where }) => (where.code === depletedCode ? 10000 : redemptions.filter((r) => r.code === where.code).length));
stub("discountRedemption", "create", async ({ data }) => {
    if (redemptions.some((r) => r.paymentOrderId === data.paymentOrderId)) throw uniqueError();
    redemptions.push(data);
    return data;
});
const withRefunds = (p) => p && { ...p, refunds: refunds.filter((r) => r.paymentId === p.id) };
stub("payment", "upsert", async ({ where, create }) => {
    const found = payments.find((p) => p.providerPaymentId === where.providerPaymentId);
    if (found) return found;
    const row = { id: seq++, refundedAmount: 0, createdAt: new Date(), ...create };
    payments.push(row);
    return row;
});
stub("payment", "findUnique", async ({ where, include }) => {
    const p = byWhere(payments, where);
    return include?.refunds ? withRefunds(p) : p;
});
stub("payment", "findFirst", async ({ where }) => withRefunds(payments.find((p) => where.OR.some((c) => Object.entries(c).every(([k, v]) => p[k] === v)))));
stub("payment", "updateMany", async ({ where, data }) => {
    const p = payments.find((x) => x.id === where.id && x.refundedAmount <= where.refundedAmount.lte);
    if (!p) return { count: 0 };
    p.refundedAmount += data.refundedAmount.increment;
    return { count: 1 };
});
stub("payment", "update", async ({ where, data }) => {
    const p = payments.find((x) => x.id === where.id);
    if (data.refundedAmount?.decrement) p.refundedAmount -= data.refundedAmount.decrement;
    else Object.assign(p, data);
    return p;
});
stub("paymentRefund", "findUnique", async ({ where }) => byWhere(refunds, where));
stub("paymentRefund", "create", async ({ data }) => {
    if (refunds.some((r) => r.idempotencyKey === data.idempotencyKey)) throw uniqueError();
    const row = { id: seq++, status: "PENDING", providerRefundId: null, createdAt: new Date(), ...data };
    refunds.push(row);
    return row;
});
stub("paymentRefund", "update", async ({ where, data }) => Object.assign(refunds.find((r) => r.id === where.id), data));
stub("paymentRefund", "updateMany", async ({ where, data }) => {
    const rows = refunds.filter((r) => r.providerRefundId === where.providerRefundId);
    rows.forEach((r) => Object.assign(r, data));
    return { count: rows.length };
});
stub("paymentWebhookEvent", "create", async ({ data }) => {
    if (events.some((e) => e.provider === data.provider && e.eventId === data.eventId)) throw uniqueError();
    const row = { id: seq++, status: "RECEIVED", ...data };
    events.push(row);
    return row;
});
stub("paymentWebhookEvent", "findUnique", async ({ where }) => byWhere(events, where.provider_eventId));
stub("paymentWebhookEvent", "update", async ({ where, data }) => Object.assign(events.find((e) => e.id === where.id), data));
// J13: payment notifications stay in memory too (no real database calls).
const notes = [];
stub("userNotificationPreference", "findUnique", async () => null);
stub("userNotification", "create", async ({ data }) => {
    const row = { id: notes.length + 1, readAt: null, createdAt: new Date(), ...data };
    notes.push(row);
    return row;
});

const savedEnroll = enrollmentApi.enroll;
let seatsLeft = Infinity;
enrollmentApi.enroll = async ({ userId, courseId }, { courseAccess }) => {
    const email = users[userId].email;
    const existing = enrollments.find((e) => e.email === email && e.courseId === courseId);
    if (existing) throw new enrollmentApi.EnrollmentError(409, "ALREADY_ENROLLED", "already", { details: { enrollmentId: existing.id } });
    if (seatsLeft <= 0) throw new enrollmentApi.EnrollmentError(409, "NO_SEATS", "full");
    seatsLeft -= 1;
    const row = { id: seq++, email, courseId, courseAccess };
    enrollments.push(row);
    return { enrollment: row };
};

// ---------------- provider API stubs ----------------
const providerCalls = [];
let failNextRefund = false;
const savedFetch = global.fetch;
global.fetch = async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("https://api.razorpay.com/")) {
        providerCalls.push({ provider: "razorpay", url: u, body: init.body ? JSON.parse(init.body) : null });
        if (u.endsWith("/orders")) return Response.json({ id: `order_J12${seq++}`, ...JSON.parse(init.body) });
        if (u.includes("/refund")) {
            if (failNextRefund) {
                failNextRefund = false;
                return Response.json({ error: { description: "Refund amount exceeds" } }, { status: 400 });
            }
            return Response.json({ id: `rfnd_J12${seq++}`, status: "processed" });
        }
    }
    if (u.startsWith("https://api.stripe.com/")) {
        const params = new URLSearchParams(init.body);
        providerCalls.push({ provider: "stripe", url: u, params: Object.fromEntries(params), idem: init.headers["Idempotency-Key"] });
        if (u.endsWith("/payment_intents")) return Response.json({ id: `pi_J12${seq++}`, client_secret: "pi_secret_x" });
        if (u.endsWith("/refunds")) return Response.json({ id: `re_J12${seq++}`, status: "pending" });
    }
    return savedFetch(url, init);
};

const paymentApi = require("./src/routes/paymentApiRoutes");

test.after(() => {
    for (const [key, fn] of Object.entries(saved)) {
        const [model, method] = key.split(".");
        prisma[model][method] = fn;
    }
    enrollmentApi.enroll = savedEnroll;
    global.fetch = savedFetch;
    for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
});

let base;
let server;
test.before(async () => {
    // config/database prints "Prisma Connected" once its connect attempt ends.
    // Let that finish before any test output, so the two never interleave
    // (the runner reported "Unable to deserialize cloned data" when they did).
    await prisma.$connect().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 50));
    const app = express();
    app.use(express.json({ verify: (req, _res, buf) => { if (req.originalUrl.startsWith("/api/webhooks/")) req.rawBody = Buffer.from(buf); } }));
    app.use("/api/payments", paymentApi.router);
    app.use("/api/webhooks", paymentApi.webhookRouter);
    app.use((error, _req, res, _next) => res.status(error.status || 500).json({ code: error.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}/api`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

const tokenFor = (id) => jwt.sign({ id }, process.env.ACCESS_TOKEN_SECRET, { algorithm: "HS256" });
async function call(method, path, { as, body, headers = {}, raw } = {}) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(as ? { Authorization: `Bearer ${tokenFor(as)}` } : {}), ...headers },
        body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
    });
    return { status: res.status, body: await res.json() };
}
const razorpaySig = (raw) => crypto.createHmac("sha256", ENV.RAZORPAY_WEBHOOK_SECRET).update(raw).digest("hex");
function razorpayEvent(event, entity, eventId = `evt_${seq++}`) {
    const raw = JSON.stringify({ event, payload: { payment: { entity } } });
    return { raw, headers: { "x-razorpay-signature": razorpaySig(raw), "x-razorpay-event-id": eventId } };
}

// ---------------- intent ----------------

test("TC-J12-01: intent prices the course on the server and applies the discount", async () => {
    const r = await call("POST", "/payments/intent", { as: LEE, body: { courseId: 1, discountCode: "welcome25", department: "Engineering" }, headers: { "Idempotency-Key": "lee-java-0001" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const d = r.body.data;
    assert.equal(d.baseAmount, 499900);
    assert.equal(d.discountCode, "WELCOME25");
    assert.equal(d.discountAmount, 124975);
    assert.equal(d.amount, 374925);
    assert.equal(d.status, "CREATED");
    assert.equal(d.checkout.keyId, ENV.RAZORPAY_KEY_ID);
    assert.ok(!JSON.stringify(r.body).includes(ENV.RAZORPAY_KEY_SECRET));
    const sent = providerCalls.at(-1).body;
    assert.equal(sent.amount, 374925);
    assert.equal(sent.notes.userId, "4");
});

test("TC-J12-02: the same Idempotency-Key returns the same checkout; a different body is refused", async () => {
    const before = providerCalls.length;
    const again = await call("POST", "/payments/intent", { as: LEE, body: { courseId: 1, discountCode: "WELCOME25", department: "Engineering" }, headers: { "Idempotency-Key": "lee-java-0001" } });
    assert.equal(again.status, 200);
    assert.equal(again.body.replayed, true);
    assert.equal(again.body.data.orderId, orders[0].providerOrderId);
    assert.equal(providerCalls.length, before, "no second provider order");
    const changed = await call("POST", "/payments/intent", { as: LEE, body: { courseId: 4 }, headers: { "Idempotency-Key": "lee-java-0001" } });
    assert.equal(changed.status, 409);
    assert.equal(changed.body.code, "IDEMPOTENCY_KEY_REUSED");
});

test("TC-J12-03: client amounts are ignored; bad input, drafts and tiny amounts are refused", async () => {
    assert.equal((await call("POST", "/payments/intent", { as: LEE, body: { courseId: 1, amount: 1 } })).status, 400);
    assert.equal((await call("POST", "/payments/intent", { as: LEE, body: { courseId: 3 } })).body.code, "COURSE_NOT_FOUND");
    assert.equal((await call("POST", "/payments/intent", { as: LEE, body: { courseId: 2 } })).body.code, "AMOUNT_TOO_LOW");
    assert.equal((await call("POST", "/payments/intent", { as: LEE, body: { courseId: 1, provider: "paypal" } })).body.field, "provider");
    assert.equal((await call("POST", "/payments/intent", { as: LEE, body: { courseId: 1 }, headers: { "Idempotency-Key": "short" } })).body.code, "VALIDATION_ERROR");
    assert.equal((await call("POST", "/payments/intent", { body: { courseId: 1 } })).status, 401);
});

test("TC-J12-04: invalid discounts are refused at intent time", async () => {
    const expired = await call("POST", "/payments/intent", { as: TWO, body: { courseId: 1, discountCode: "GRAD20", department: "Engineering" } });
    assert.equal(expired.body.code, "INVALID_DISCOUNT");
    assert.equal(expired.body.details.status, "expired");
    const dept = await call("POST", "/payments/intent", { as: TWO, body: { courseId: 1, discountCode: "LEARN15", department: "Sales" } });
    assert.equal(dept.body.details.status, "ineligible");
});

test("TC-J12-05: Stripe intent returns a client secret and publishable key, never the secret key", async () => {
    const r = await call("POST", "/payments/intent", { as: TWO, body: { courseId: 4, provider: "stripe" }, headers: { "Idempotency-Key": "two-py-stripe-1" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.provider, "stripe");
    assert.equal(r.body.data.amount, 99900);
    assert.equal(r.body.data.checkout.publishableKey, "pk_test_j12");
    assert.ok(!JSON.stringify(r.body).includes(ENV.STRIPE_SECRET_KEY));
    const call0 = providerCalls.at(-1);
    assert.equal(call0.params.amount, "99900");
    assert.equal(call0.params.currency, "inr");
    assert.equal(call0.params["metadata[userId]"], "6");
    assert.equal(call0.idem, "intent-two-py-stripe-1");
});

// ---------------- discount ----------------

test("TC-J12-06: validate-discount uses the server price and counts usage from paid orders", async () => {
    const ok = await call("POST", "/payments/validate-discount", { body: { code: "TEAM10", courseId: 1, department: "Sales" } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.discountAmountPaise, 49990);
    assert.equal(ok.body.data.finalAmountPaise, 449910);
    assert.equal(ok.body.data.discountAmount, 499.9);
    depletedCode = "TEAM10";
    const used = await call("POST", "/payments/validate-discount", { body: { code: "TEAM10", courseId: 1, department: "Sales" } });
    depletedCode = null;
    assert.equal(used.status, 400);
    assert.equal(used.body.code, "DISCOUNT_DEPLETED");
    assert.equal((await call("POST", "/payments/validate-discount", { body: { code: "NOPE", amount: 100 } })).status, 404);
    assert.equal((await call("POST", "/payments/validate-discount", { body: { code: "TEAM10" } })).body.field, "courseId");
});

// ---------------- webhook ----------------

test("TC-J12-07: a verified Razorpay payment.captured marks the order paid and unlocks the course", async () => {
    const order = orders[0];
    const { raw, headers } = razorpayEvent("payment.captured", { id: "pay_J12A", order_id: order.providerOrderId, amount: order.amount, currency: "INR" }, "evt_A");
    const r = await call("POST", "/webhooks/payment", { raw, headers });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, "PROCESSED");
    assert.equal(r.body.orderStatus, "PAID");
    assert.equal(order.status, "PAID");
    assert.equal(order.providerPaymentId, "pay_J12A");
    const enrollment = enrollments.find((e) => e.email === "lee@x.test" && e.courseId === 1);
    assert.equal(enrollment.courseAccess, true);
    assert.equal(order.enrollmentId, enrollment.id);
    assert.equal(payments.find((p) => p.providerPaymentId === "pay_J12A").amount, 374925);
    assert.deepEqual(redemptions.map((x) => x.code), ["WELCOME25"]);
    // J13: the learner gets an in-app "payment received" notification.
    const note = notes.find((n) => n.type === "payment.succeeded" && n.userId === LEE);
    assert.ok(note, "payment notification created");
    assert.equal(note.category, "paymentAlerts");
    assert.match(note.message, /3749\.25/);
});

test("TC-J12-08: the same event id is processed once; a second event for a paid order changes nothing", async () => {
    const order = orders[0];
    const { raw, headers } = razorpayEvent("payment.captured", { id: "pay_J12A", order_id: order.providerOrderId, amount: order.amount }, "evt_A");
    const dup = await call("POST", "/webhooks/payment", { raw, headers });
    assert.equal(dup.body.duplicate, true);
    const other = razorpayEvent("order.paid", { id: "pay_J12A", order_id: order.providerOrderId, amount: order.amount }, "evt_A2");
    await call("POST", "/webhooks/payment", other);
    assert.equal(payments.filter((p) => p.providerPaymentId === "pay_J12A").length, 1);
    assert.equal(redemptions.length, 1);
    assert.equal(enrollments.filter((e) => e.email === "lee@x.test" && e.courseId === 1).length, 1);
});

test("TC-J12-09: bad or missing signatures are rejected and change nothing", async () => {
    const order = orders.find((o) => o.provider === "stripe");
    const raw = JSON.stringify({ id: "evt_forged", type: "payment_intent.succeeded", data: { object: { id: order.providerOrderId, amount_received: order.amount } } });
    assert.equal((await call("POST", "/webhooks/payment", { raw, headers: { "stripe-signature": signStripe(raw, "wrong-secret") } })).body.code, "INVALID_SIGNATURE");
    assert.equal((await call("POST", "/webhooks/payment", { raw })).body.code, "SIGNATURE_MISSING");
    const old = signStripe(raw, ENV.STRIPE_WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 3600);
    assert.equal((await call("POST", "/webhooks/payment", { raw, headers: { "stripe-signature": old } })).body.code, "INVALID_SIGNATURE");
    const rz = JSON.stringify({ event: "payment.captured" });
    assert.equal((await call("POST", "/webhooks/payment", { raw: rz, headers: { "x-razorpay-signature": "00" } })).status, 400);
    assert.equal(order.status, "CREATED");
});

test("TC-J12-10: Stripe payment_intent.succeeded (correct t.body signature) completes the order", async () => {
    const order = orders.find((o) => o.provider === "stripe");
    const raw = JSON.stringify({ id: "evt_S1", type: "payment_intent.succeeded", data: { object: { id: order.providerOrderId, amount_received: order.amount, currency: "inr", latest_charge: "ch_J12" } } });
    const r = await call("POST", "/webhooks/payment", { raw, headers: { "stripe-signature": signStripe(raw, ENV.STRIPE_WEBHOOK_SECRET) } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(order.status, "PAID");
    assert.equal(order.providerPaymentId, "ch_J12");
    assert.ok(enrollments.find((e) => e.email === "two@x.test" && e.courseId === 4).courseAccess);
});

test("TC-J12-11: wrong amount, failed payments and unknown events are handled safely", async () => {
    const created = await call("POST", "/payments/intent", { as: TWO, body: { courseId: 1 } });
    const order = orders.find((o) => o.id === created.body.data.id);
    const cheat = razorpayEvent("payment.captured", { id: "pay_cheat", order_id: order.providerOrderId, amount: 100 });
    const r = await call("POST", "/webhooks/payment", cheat);
    assert.equal(r.body.ignored, "AMOUNT_MISMATCH");
    assert.equal(order.status, "FAILED");
    assert.ok(!enrollments.some((e) => e.email === "two@x.test" && e.courseId === 1));

    const second = await call("POST", "/payments/intent", { as: TWO, body: { courseId: 1 } });
    const o2 = orders.find((o) => o.id === second.body.data.id);
    await call("POST", "/webhooks/payment", razorpayEvent("payment.failed", { id: "pay_f", order_id: o2.providerOrderId, error_description: "Card declined" }));
    assert.equal(o2.status, "FAILED");
    assert.equal(o2.failureReason, "Card declined");
    const unknown = await call("POST", "/webhooks/payment", razorpayEvent("payment.authorized", { id: "pay_x", order_id: "order_unknown" }));
    assert.equal(unknown.body.status, "IGNORED");
});

test("TC-J12-12: paid but no free seat - the order stays PAID and records why", async () => {
    users[9] = { id: 9, name: "Late", email: "late@x.test", role: "Learner" };
    const r = await call("POST", "/payments/intent", { as: 9, body: { courseId: 4 } });
    const order = orders.find((o) => o.id === r.body.data.id);
    seatsLeft = 0;
    await call("POST", "/webhooks/payment", razorpayEvent("payment.captured", { id: "pay_late", order_id: order.providerOrderId, amount: order.amount }));
    seatsLeft = Infinity;
    assert.equal(order.status, "PAID");
    assert.equal(order.failureReason, "PAID_NO_SEATS");
    const status = await call("GET", `/payments/${order.id}/status`, { as: 9 });
    assert.equal(status.body.data.failureReason, "PAID_NO_SEATS");
});

test("TC-J12-13: an intent for a course you already own is refused", async () => {
    const r = await call("POST", "/payments/intent", { as: LEE, body: { courseId: 1 } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "ALREADY_ENROLLED");
});

// ---------------- status ----------------

test("TC-J12-14: status by checkout id, order id or payment id; owner or admin only", async () => {
    const order = orders[0];
    for (const id of [order.id, order.providerOrderId, "pay_J12A"]) {
        const r = await call("GET", `/payments/${id}/status`, { as: LEE });
        assert.equal(r.status, 200, String(id));
        assert.equal(r.body.data.status, "PAID");
        assert.equal(r.body.data.amount, 374925);
    }
    assert.equal((await call("GET", `/payments/${order.id}/status`, { as: TWO })).status, 404);
    assert.equal((await call("GET", `/payments/${order.id}/status`, { as: ADMIN })).status, 200);
    assert.equal((await call("GET", `/payments/${order.id}/status`)).status, 401);
    assert.equal((await call("GET", "/payments/nothing-here/status", { as: LEE })).status, 404);
});

// ---------------- refund ----------------

test("TC-J12-15: refunds are admin-only and need an Idempotency-Key", async () => {
    assert.equal((await call("POST", "/payments/refund", { as: LEE, body: { paymentId: "pay_J12A" }, headers: { "Idempotency-Key": "refund-lee-1" } })).status, 403);
    const noKey = await call("POST", "/payments/refund", { as: ADMIN, body: { paymentId: "pay_J12A" } });
    assert.equal(noKey.status, 400);
    assert.equal(noKey.body.field, "Idempotency-Key");
    assert.equal((await call("POST", "/payments/refund", { as: ADMIN, body: { paymentId: "pay_none" }, headers: { "Idempotency-Key": "refund-none-1" } })).status, 404);
});

test("TC-J12-16: partial refund keeps access; refunding more than paid is refused", async () => {
    const r = await call("POST", "/payments/refund", { as: ADMIN, body: { paymentId: "pay_J12A", amount: 100000, reason: "Goodwill" }, headers: { "Idempotency-Key": "refund-lee-part-1" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.status, "PROCESSED");
    assert.equal(r.body.remaining, 274925);
    assert.equal(r.body.fullyRefunded, false);
    const payment = payments.find((p) => p.providerPaymentId === "pay_J12A");
    assert.equal(payment.refundedAmount, 100000);
    assert.equal(payment.status, "PARTIALLY_REFUNDED");
    assert.equal(providerCalls.at(-1).body.amount, 100000);
    assert.ok(enrollments.find((e) => e.email === "lee@x.test" && e.courseId === 1).courseAccess);
    const tooBig = await call("POST", "/payments/refund", { as: ADMIN, body: { paymentId: "pay_J12A", amount: 300000 }, headers: { "Idempotency-Key": "refund-lee-big-1" } });
    assert.equal(tooBig.body.code, "REFUND_TOO_LARGE");
    assert.equal(tooBig.body.details.remaining, 274925);
});

test("TC-J12-17: a retried refund with the same key does not refund twice", async () => {
    const calls = providerCalls.length;
    const again = await call("POST", "/payments/refund", { as: ADMIN, body: { paymentId: "pay_J12A", amount: 100000 }, headers: { "Idempotency-Key": "refund-lee-part-1" } });
    assert.equal(again.status, 200);
    assert.equal(again.body.replayed, true);
    assert.equal(providerCalls.length, calls);
    assert.equal(payments.find((p) => p.providerPaymentId === "pay_J12A").refundedAmount, 100000);
});

test("TC-J12-18: a provider error rolls the refund back", async () => {
    failNextRefund = true;
    const r = await call("POST", "/payments/refund", { as: ADMIN, body: { paymentId: "pay_J12A", amount: 1000 }, headers: { "Idempotency-Key": "refund-lee-fail-1" } });
    assert.equal(r.status, 502);
    assert.equal(r.body.code, "RAZORPAY_API_ERROR");
    assert.equal(payments.find((p) => p.providerPaymentId === "pay_J12A").refundedAmount, 100000);
    assert.equal(refunds.find((x) => x.idempotencyKey === "refund-lee-fail-1").status, "FAILED");
});

test("TC-J12-19: a full refund removes course access; a second refund is refused", async () => {
    const r = await call("POST", "/payments/refund", { as: ADMIN, body: { paymentId: "pay_J12A" }, headers: { "Idempotency-Key": "refund-lee-full-1" } });
    assert.equal(r.status, 201);
    assert.equal(r.body.data.amount, 274925);
    assert.equal(r.body.fullyRefunded, true);
    assert.equal(r.body.accessRevoked, true);
    assert.equal(payments.find((p) => p.providerPaymentId === "pay_J12A").status, "REFUNDED");
    assert.equal(enrollments.find((e) => e.email === "lee@x.test" && e.courseId === 1).courseAccess, false);
    const refundNote = notes.findLast((n) => n.type === "payment.refunded" && n.userId === LEE);
    assert.ok(refundNote, "refund notification created");
    assert.match(refundNote.message, /access to this course has ended/);
    const more = await call("POST", "/payments/refund", { as: ADMIN, body: { paymentId: "pay_J12A" }, headers: { "Idempotency-Key": "refund-lee-more-1" } });
    assert.equal(more.body.code, "ALREADY_REFUNDED");
    const status = await call("GET", "/payments/pay_J12A/status", { as: LEE });
    assert.equal(status.body.data.refundedAmount, 374925);
    assert.equal(status.body.data.refunds.length, 3);
});

test("TC-J12-20: Stripe refunds use the PaymentIntent; refund webhooks update the status", async () => {
    const r = await call("POST", "/payments/refund", { as: ADMIN, body: { paymentId: "ch_J12" }, headers: { "Idempotency-Key": "refund-two-stripe" } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.status, "PENDING");
    const sent = providerCalls.at(-1);
    assert.equal(sent.params.payment_intent, orders.find((o) => o.provider === "stripe").providerOrderId);
    assert.equal(sent.idem, "refund-refund-two-stripe");
    const raw = JSON.stringify({ id: "evt_R1", type: "refund.updated", data: { object: { id: r.body.data.providerRefundId, status: "succeeded" } } });
    await call("POST", "/webhooks/payment", { raw, headers: { "stripe-signature": signStripe(raw, ENV.STRIPE_WEBHOOK_SECRET) } });
    assert.equal(refunds.find((x) => x.providerRefundId === r.body.data.providerRefundId).status, "PROCESSED");
});
