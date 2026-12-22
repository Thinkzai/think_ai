// Razorpay Test Mode checkout: order -> checkout signature verify -> enroll,
// and the payment.captured webhook enrolling in the database.
// Razorpay's API and the database are stubbed, so no keys or network are needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET ||= "razorpay-test-jwt-secret";
const KEY_ID = "rzp_test_UNITTEST123";
const KEY_SECRET = "unit_test_key_secret";
const WEBHOOK_SECRET = "unit_test_webhook_secret";

const prisma = require("./config/database");
const enrollmentService = require("./services/enrollmentService");
const razorpay = require("./src/services/payments/razorpayService");
const webhookService = require("./src/services/payments/paymentWebhookService");
const paymentRoutes = require("./src/routes/paymentRoutes");
const { getTokenSecret, TOKEN_ALGORITHM } = require("./config/authConfig");

// ---------------- stubs ----------------
const db = {
    users: { 7: { id: 7, email: "learner@example.com", name: "Demo Learner" }, 8: { id: 8, email: "other@example.com", name: "Other" } },
    courses: { 1: { id: 1, title: "Paid course", price: 499, status: "ACTIVE" }, 2: { id: 2, title: "Free course", price: 0, status: "ACTIVE" } },
    enrollments: [],
    payments: [],
};
const razorpayOrders = new Map();
const calls = [];

function installStubs() {
    const saved = {
        userFind: prisma.user.findUnique,
        courseFind: prisma.course.findUnique,
        enrollFindFirst: prisma.enrollment.findFirst,
        batchFindMany: prisma.batch.findMany,
        paymentUpsert: prisma.payment.upsert,
        paymentOrderFind: prisma.paymentOrder.findUnique,
        createEnrollment: enrollmentService.createEnrollment,
        fetch: global.fetch,
    };
    prisma.user.findUnique = async ({ where }) => db.users[where.id] || null;
    prisma.course.findUnique = async ({ where }) => db.courses[where.id] || null;
    prisma.enrollment.findFirst = async ({ where }) =>
        db.enrollments.find((e) => e.studentEmail === where.studentEmail.equals && e.courseId === where.batch.courseId) || null;
    prisma.batch.findMany = async ({ where }) => [{ id: 100 + where.courseId, capacity: 30, _count: { enrollments: 0 } }];
    // J4: verified payments are recorded once per providerPaymentId.
    prisma.payment.upsert = async ({ where, create }) => {
        const found = db.payments.find((p) => p.providerPaymentId === where.providerPaymentId);
        if (found) return found;
        const row = { id: db.payments.length + 1, ...create };
        db.payments.push(row);
        return row;
    };
    // J12: orders from /razorpay/order are not tracked checkouts.
    prisma.paymentOrder.findUnique = async () => null;
    enrollmentService.createEnrollment = async (data) => {
        const row = { id: db.enrollments.length + 1, ...data, courseId: data.batchId - 100 };
        db.enrollments.push(row);
        return row;
    };
    global.fetch = async (url, init = {}) => {
        const isRazorpay = String(url).startsWith("https://api.razorpay.com/");
        if (!isRazorpay) return saved.fetch(url, init);
        calls.push({ url: String(url), init });
        const expectedAuth = `Basic ${Buffer.from(`${KEY_ID}:${KEY_SECRET}`).toString("base64")}`;
        if (init.headers?.Authorization !== expectedAuth) {
            return new Response(JSON.stringify({ error: { description: "Authentication failed" } }), { status: 401 });
        }
        if (url.endsWith("/orders") && init.method === "POST") {
            const body = JSON.parse(init.body);
            const order = { id: `order_T${razorpayOrders.size + 1}`, entity: "order", status: "created", ...body };
            razorpayOrders.set(order.id, order);
            return new Response(JSON.stringify(order), { status: 200 });
        }
        const m = String(url).match(/\/orders\/([^/]+)$/);
        if (m && razorpayOrders.has(decodeURIComponent(m[1]))) {
            return new Response(JSON.stringify(razorpayOrders.get(decodeURIComponent(m[1]))), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { description: "not found" } }), { status: 400 });
    };
    return () => {
        prisma.user.findUnique = saved.userFind;
        prisma.course.findUnique = saved.courseFind;
        prisma.enrollment.findFirst = saved.enrollFindFirst;
        prisma.batch.findMany = saved.batchFindMany;
        prisma.payment.upsert = saved.paymentUpsert;
        prisma.paymentOrder.findUnique = saved.paymentOrderFind;
        enrollmentService.createEnrollment = saved.createEnrollment;
        global.fetch = saved.fetch;
    };
}

const restore = installStubs();
test.after(() => restore());

function setKeys(on = true) {
    if (on) {
        process.env.RAZORPAY_KEY_ID = KEY_ID;
        process.env.RAZORPAY_KEY_SECRET = KEY_SECRET;
        process.env.RAZORPAY_WEBHOOK_SECRET = WEBHOOK_SECRET;
    } else {
        delete process.env.RAZORPAY_KEY_ID;
        delete process.env.RAZORPAY_KEY_SECRET;
    }
}

const sign = (orderId, paymentId, secret = KEY_SECRET) =>
    crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest("hex");

const tokenFor = (user) => jwt.sign({ id: user.id, email: user.email, role: "Learner" }, getTokenSecret(), { algorithm: TOKEN_ALGORITHM });

function withServer(fn) {
    const app = express();
    app.use(express.json());
    app.use("/api/v1/payments", paymentRoutes);
    const server = http.createServer(app);
    return new Promise((resolve, reject) => {
        server.listen(0, "127.0.0.1", () => {
            const base = `http://127.0.0.1:${server.address().port}/api/v1/payments`;
            fn(base).then(() => server.close(resolve)).catch((e) => server.close(() => reject(e)));
        });
    });
}

// ---------------- configuration ----------------

test("TC-RZP-01: without keys, order creation returns 503 RAZORPAY_NOT_CONFIGURED", async () => {
    setKeys(false);
    await assert.rejects(razorpay.createOrder({ userId: 7, courseId: 1 }), { code: "RAZORPAY_NOT_CONFIGURED", status: 503 });
});

test("TC-RZP-02: config reports Test Mode for rzp_test_ keys and never exposes the secret", async () => {
    setKeys(true);
    await withServer(async (base) => {
        const res = await fetch(`${base}/razorpay/config`);
        const body = await res.json();
        assert.equal(res.status, 200);
        assert.deepEqual(body.data, { configured: true, keyId: KEY_ID, mode: "test" });
        assert.ok(!JSON.stringify(body).includes(KEY_SECRET));
    });
});

// ---------------- order ----------------

test("TC-RZP-03: order is created at the course price in paise with user/course notes", async () => {
    setKeys(true);
    const order = await razorpay.createOrder({ userId: 7, courseId: 1 });
    assert.equal(order.amount, 49900);
    assert.equal(order.currency, "INR");
    assert.equal(order.keyId, KEY_ID);
    assert.equal(order.mode, "test");
    const sent = razorpayOrders.get(order.orderId);
    assert.deepEqual(sent.notes, { userId: "7", courseId: "1", email: "learner@example.com", courseTitle: "Paid course" });
});

test("TC-RZP-04: free course cannot be paid (400 COURSE_NOT_PAYABLE)", async () => {
    setKeys(true);
    await assert.rejects(razorpay.createOrder({ userId: 7, courseId: 2 }), { code: "COURSE_NOT_PAYABLE", status: 400 });
});

test("TC-RZP-05: unknown course returns 404, bad courseId 400", async () => {
    setKeys(true);
    await assert.rejects(razorpay.createOrder({ userId: 7, courseId: 999 }), { status: 404 });
    await assert.rejects(razorpay.createOrder({ userId: 7, courseId: "abc" }), { status: 400 });
});

test("TC-RZP-06: order and verify endpoints require sign-in (401)", async () => {
    setKeys(true);
    await withServer(async (base) => {
        const o = await fetch(`${base}/razorpay/order`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ courseId: 1 }) });
        const v = await fetch(`${base}/razorpay/verify`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        assert.equal(o.status, 401);
        assert.equal(v.status, 401);
    });
});

// ---------------- verify ----------------

test("TC-RZP-07: checkout signature helper matches Razorpay's formula and rejects tampering", () => {
    const good = sign("order_A", "pay_B");
    assert.equal(razorpay.verifyCheckoutSignature("order_A", "pay_B", good, KEY_SECRET), true);
    assert.equal(razorpay.verifyCheckoutSignature("order_A", "pay_C", good, KEY_SECRET), false);
    assert.equal(razorpay.verifyCheckoutSignature("order_A", "pay_B", sign("order_A", "pay_B", "wrong"), KEY_SECRET), false);
    assert.equal(razorpay.verifyCheckoutSignature("order_A", "pay_B", "", KEY_SECRET), false);
});

test("TC-RZP-08: full flow over HTTP: order -> pay -> verify enrolls the learner (course unlocked)", async () => {
    setKeys(true);
    db.enrollments.length = 0;
    await withServer(async (base) => {
        const auth = { "Content-Type": "application/json", Authorization: `Bearer ${tokenFor(db.users[7])}` };
        const o = await fetch(`${base}/razorpay/order`, { method: "POST", headers: auth, body: JSON.stringify({ courseId: 1 }) });
        assert.equal(o.status, 201);
        const { orderId } = (await o.json()).data;

        const paymentId = "pay_TEST001";
        const v = await fetch(`${base}/razorpay/verify`, {
            method: "POST", headers: auth,
            body: JSON.stringify({ razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sign(orderId, paymentId) }),
        });
        const body = await v.json();
        assert.equal(v.status, 200);
        assert.equal(body.message, "Payment verified; course unlocked");
        assert.equal(body.data.alreadyEnrolled, false);
        assert.equal(body.data.courseId, 1);
        assert.equal(db.enrollments.length, 1);
        assert.equal(db.enrollments[0].studentEmail, "learner@example.com");

        // Same payment verified again: idempotent, no second enrollment.
        const again = await fetch(`${base}/razorpay/verify`, {
            method: "POST", headers: auth,
            body: JSON.stringify({ razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: sign(orderId, paymentId) }),
        });
        const againBody = await again.json();
        assert.equal(again.status, 200);
        assert.equal(againBody.data.alreadyEnrolled, true);
        assert.equal(db.enrollments.length, 1);
    });
});

test("TC-RZP-09: forged signature is rejected (400 INVALID_SIGNATURE) and nothing is unlocked", async () => {
    setKeys(true);
    db.enrollments.length = 0;
    const { orderId } = await razorpay.createOrder({ userId: 7, courseId: 1 });
    await assert.rejects(
        razorpay.verifyPayment({ userId: 7, orderId, paymentId: "pay_X", signature: sign(orderId, "pay_X", "attacker") }),
        { code: "INVALID_SIGNATURE", status: 400 },
    );
    assert.equal(db.enrollments.length, 0);
});

test("TC-RZP-10: another learner cannot use someone else's paid order (403 ORDER_MISMATCH)", async () => {
    setKeys(true);
    db.enrollments.length = 0;
    const { orderId } = await razorpay.createOrder({ userId: 7, courseId: 1 });
    await assert.rejects(
        razorpay.verifyPayment({ userId: 8, orderId, paymentId: "pay_Y", signature: sign(orderId, "pay_Y") }),
        { code: "ORDER_MISMATCH", status: 403 },
    );
    assert.equal(db.enrollments.length, 0);
});

test("TC-RZP-11: missing verify fields return 400", async () => {
    setKeys(true);
    await assert.rejects(razorpay.verifyPayment({ userId: 7, orderId: "order_1" }), { code: "VALIDATION_ERROR", status: 400 });
});

// ---------------- redirect-mode callback (mobile app) ----------------

const postForm = (base, fields) => fetch(`${base}/razorpay/callback`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
});

test("TC-RZP-13: mobile callback with a valid signature enrolls and redirects to done?status=success", async () => {
    setKeys(true);
    db.enrollments.length = 0;
    const { orderId } = await razorpay.createOrder({ userId: 7, courseId: 1 });
    await withServer(async (base) => {
        const res = await postForm(base, { razorpay_order_id: orderId, razorpay_payment_id: "pay_CB1", razorpay_signature: sign(orderId, "pay_CB1") });
        assert.equal(res.status, 303);
        const loc = new URL(res.headers.get("location"), base);
        assert.equal(loc.pathname, "/api/v1/payments/razorpay/done");
        assert.equal(loc.searchParams.get("status"), "success");
        assert.equal(loc.searchParams.get("courseId"), "1");
        assert.equal(db.enrollments.length, 1);
        const page = await fetch(loc);
        assert.match(await page.text(), /Payment successful/);

        // The mobile success screen polls the status endpoint by payment id.
        const status = await (await fetch(`${base}/pay_CB1/status`)).json();
        assert.equal(status.data.status, "confirmed");
        assert.equal(status.data.payment.courseTitle, "Paid course");
        assert.equal(status.data.payment.amount, 499);
        assert.equal(status.data.payment.transactionId, "pay_CB1");
    });
});

test("TC-RZP-14: mobile callback with a forged signature redirects to status=failed and unlocks nothing", async () => {
    setKeys(true);
    db.enrollments.length = 0;
    const { orderId } = await razorpay.createOrder({ userId: 7, courseId: 1 });
    await withServer(async (base) => {
        const res = await postForm(base, { razorpay_order_id: orderId, razorpay_payment_id: "pay_CB2", razorpay_signature: sign(orderId, "pay_CB2", "attacker") });
        const loc = new URL(res.headers.get("location"), base);
        assert.equal(loc.searchParams.get("status"), "failed");
        assert.equal(loc.searchParams.get("code"), "INVALID_SIGNATURE");
        assert.equal(db.enrollments.length, 0);
    });
});

test("TC-RZP-15: mobile callback for a declined payment redirects to status=failed with the bank's reason", async () => {
    setKeys(true);
    db.enrollments.length = 0;
    await withServer(async (base) => {
        const res = await postForm(base, {
            "error[code]": "BAD_REQUEST_ERROR",
            "error[description]": "Payment declined by bank",
            "error[metadata]": JSON.stringify({ order_id: "order_X", payment_id: "pay_X" }),
        });
        const loc = new URL(res.headers.get("location"), base);
        assert.equal(loc.searchParams.get("status"), "failed");
        assert.equal(loc.searchParams.get("reason"), "Payment declined by bank");
        assert.equal(loc.searchParams.get("orderId"), "order_X");
        assert.equal(db.enrollments.length, 0);
    });
});

// ---------------- webhook ----------------

test("TC-RZP-12: payment.captured webhook enrolls in the database once; duplicate is ignored", async () => {
    setKeys(true);
    db.enrollments.length = 0;
    webhookService.resetLedgerForTests();
    await withServer(async (base) => {
        const payload = {
            event: "payment.captured",
            payload: { payment: { entity: { id: "pay_WH001", order_id: "order_WH001", amount: 49900, currency: "INR", notes: { userId: "7", courseId: "1" } } } },
        };
        const raw = JSON.stringify(payload);
        const sig = crypto.createHmac("sha256", WEBHOOK_SECRET).update(raw).digest("hex");
        const post = () => fetch(`${base}/webhooks/razorpay`, { method: "POST", headers: { "Content-Type": "application/json", "x-razorpay-signature": sig }, body: raw });

        const first = await (await post()).json();
        assert.equal(first.success, true);
        assert.equal(first.enrollment.alreadyEnrolled, false);
        assert.equal(db.enrollments.length, 1);

        const dup = await (await post()).json();
        assert.equal(dup.duplicate, true);
        assert.equal(db.enrollments.length, 1);
    });
});

test("TC-RZP-16 (J4): a verified payment is recorded once for the dashboard, in paise", async () => {
    setKeys(true);
    const before = db.payments.length;
    const order = await razorpay.createOrder({ userId: 7, courseId: 1 });
    const orderId = order.orderId || order.id;
    const args = { userId: 7, orderId, paymentId: "pay_LEDGER1", signature: sign(orderId, "pay_LEDGER1") };
    await razorpay.verifyPayment(args);
    await razorpay.verifyPayment(args);
    const rows = db.payments.filter((p) => p.providerPaymentId === "pay_LEDGER1");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].amount, 49900);
    assert.equal(rows[0].courseId, 1);
    assert.equal(rows[0].status, "CAPTURED");
    assert.equal(db.payments.length, before + 1);
});
