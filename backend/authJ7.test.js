// J7: auth APIs (register, login, refresh-token rotation, logout,
// forgot/reset password, verify email). The database and email sender are
// stubbed in memory, so no Postgres or SendGrid is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET ||= "j7-auth-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";
process.env.AUTH_RATE_LIMIT_PER_15_MIN = "10000";
process.env.AUTH_EMAIL_RATE_LIMIT_PER_15_MIN = "10000";
process.env.APP_URL = "https://app.example.test";

const prisma = require("./config/database");
const notificationService = require("./services/notificationService");
const revocation = require("./services/accessTokenRevocation");

// ---------------- email capture (installed before the controller loads) ----------------
const sentEmails = [];
const savedSendEmail = notificationService.sendEmail;
notificationService.sendEmail = async (msg) => {
    sentEmails.push(msg);
    return { ok: true };
};

// ---------------- in-memory prisma ----------------
const db = { users: [], tokens: [], revoked: new Map() };

function matches(row, where = {}) {
    return Object.entries(where).every(([key, cond]) => {
        const value = row[key];
        if (cond === null) return value === null || value === undefined;
        if (cond && typeof cond === "object" && !(cond instanceof Date)) {
            if ("gt" in cond && !(value > cond.gt)) return false;
            if ("lte" in cond && !(value <= cond.lte)) return false;
            if ("equals" in cond && value !== cond.equals) return false;
            return true;
        }
        return value === cond;
    });
}

const saved = {};
function stub(model, method, fn) {
    saved[`${model}.${method}`] = prisma[model][method];
    prisma[model][method] = fn;
}

stub("user", "findUnique", async ({ where }) =>
    db.users.find((u) => (where.id !== undefined ? u.id === where.id : u.email === where.email)) || null);
stub("user", "create", async ({ data }) => {
    const row = { id: db.users.length + 1, status: "ACTIVE", emailVerifiedAt: null, role: "Learner", ...data };
    db.users.push(row);
    return row;
});
stub("user", "update", async ({ where, data }) => {
    const row = db.users.find((u) => u.id === where.id);
    Object.assign(row, data);
    return row;
});
stub("authToken", "create", async ({ data }) => {
    const row = { id: db.tokens.length + 1, usedAt: null, revokedAt: null, familyId: null, createdAt: new Date(), ...data };
    db.tokens.push(row);
    return row;
});
stub("authToken", "findUnique", async ({ where }) => db.tokens.find((t) => t.tokenHash === where.tokenHash) || null);
stub("authToken", "updateMany", async ({ where, data }) => {
    const rows = db.tokens.filter((t) => matches(t, where));
    rows.forEach((t) => Object.assign(t, data));
    return { count: rows.length };
});
stub("revokedAccessToken", "upsert", async ({ where, create }) => {
    if (!db.revoked.has(where.jti)) db.revoked.set(where.jti, create);
    return db.revoked.get(where.jti);
});
stub("revokedAccessToken", "findMany", async () => [...db.revoked.values()]);
stub("revokedAccessToken", "deleteMany", async () => ({ count: 0 }));
// J5: nobody in these tests has two-factor on (see mfaJ5.test.js).
stub("userMfa", "findUnique", async () => null);

const authRoutes = require("./routes/authRoutes");
const authTokens = require("./services/authTokenService");

test.after(() => {
    for (const [key, fn] of Object.entries(saved)) {
        const [model, method] = key.split(".");
        prisma[model][method] = fn;
    }
    notificationService.sendEmail = savedSendEmail;
    revocation._reset();
});

// ---------------- HTTP helpers ----------------
let base;
let server;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/auth", authRoutes);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}/api/auth`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

async function call(method, path, body, token) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
}

let emailCounter = 0;
const freshEmail = () => `j7user${++emailCounter}@example.com`;
const PASSWORD = "Strong@Pass1";

async function registerUser(email = freshEmail(), password = PASSWORD) {
    const r = await call("POST", "/register", { email, password, name: "J7 Tester" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return { email, ...r.body };
}

const lastEmailTo = (to) => [...sentEmails].reverse().find((m) => m.to === to);
const tokenFromLink = (msg, marker) => decodeURIComponent(msg.text.split(marker)[1].split(/\s/)[0]);

// ---------------- register / login ----------------

test("TC-J7-01: register returns access + refresh tokens, stores a cost-12 hash, emails a verification link", async () => {
    const r = await registerUser();
    assert.ok(r.token && r.refreshToken && r.refreshTokenExpiresAt);
    assert.equal(r.user.emailVerified, false);
    assert.equal(r.verificationEmailSent, true);
    const user = db.users.find((u) => u.email === r.email);
    assert.equal(bcrypt.getRounds(user.password), 12);
    const mail = lastEmailTo(r.email);
    assert.ok(mail.text.includes("https://app.example.test/verify-email?token="));
});

test("TC-J7-02: login returns a refresh token and an access token with a jti", async () => {
    const { email } = await registerUser();
    const r = await call("POST", "/login", { email, password: PASSWORD });
    assert.equal(r.status, 200);
    assert.ok(r.body.refreshToken);
    assert.ok(jwt.decode(r.body.token).jti);
});

test("TC-J7-03: wrong password is 401 and bad email is 400 with the field name", async () => {
    const { email } = await registerUser();
    assert.equal((await call("POST", "/login", { email, password: "nope-nope" })).status, 401);
    const bad = await call("POST", "/login", { email: "not-an-email", password: "x" });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.field, "email");
});

test("TC-J7-04: login is limited to 5 attempts per minute per IP + email (6th is 429)", async () => {
    const { email } = await registerUser();
    for (let i = 0; i < 5; i++) {
        assert.equal((await call("POST", "/login", { email, password: "wrong-pass" })).status, 401);
    }
    const sixth = await call("POST", "/login", { email, password: PASSWORD });
    assert.equal(sixth.status, 429);
    assert.equal(sixth.body.code, "RATE_LIMITED");
    // A different account from the same IP is not blocked.
    const other = await registerUser();
    assert.equal((await call("POST", "/login", { email: other.email, password: PASSWORD })).status, 200);
});

test("TC-J7-05: an old cost-10 hash is upgraded to cost 12 on the next login", async () => {
    const email = freshEmail();
    db.users.push({ id: db.users.length + 1, email, password: bcrypt.hashSync(PASSWORD, 10), role: "Learner", status: "ACTIVE", emailVerifiedAt: null });
    assert.equal((await call("POST", "/login", { email, password: PASSWORD })).status, 200);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(bcrypt.getRounds(db.users.find((u) => u.email === email).password), 12);
});

// ---------------- refresh-token rotation ----------------

test("TC-J7-06: refresh-token returns a new access token and a NEW refresh token", async () => {
    const s = await registerUser();
    const r = await call("POST", "/refresh-token", { refreshToken: s.refreshToken });
    assert.equal(r.status, 200);
    assert.ok(r.body.token);
    assert.notEqual(r.body.refreshToken, s.refreshToken);
    assert.notEqual(jwt.decode(r.body.token).jti, jwt.decode(s.token).jti);
});

test("TC-J7-07: reusing an old refresh token ends the whole session (theft protection)", async () => {
    const s = await registerUser();
    const first = await call("POST", "/refresh-token", { refreshToken: s.refreshToken });
    const reuse = await call("POST", "/refresh-token", { refreshToken: s.refreshToken });
    assert.equal(reuse.status, 401);
    assert.equal(reuse.body.code, "REFRESH_TOKEN_REUSED");
    // The token issued in the first refresh is now revoked too.
    const after = await call("POST", "/refresh-token", { refreshToken: first.body.refreshToken });
    assert.equal(after.status, 401);
});

test("TC-J7-08: unknown refresh token is 401, missing one is 400", async () => {
    const unknown = await call("POST", "/refresh-token", { refreshToken: "x".repeat(43) });
    assert.equal(unknown.status, 401);
    assert.equal(unknown.body.code, "INVALID_REFRESH_TOKEN");
    const missing = await call("POST", "/refresh-token", {});
    assert.equal(missing.status, 400);
    assert.equal(missing.body.field, "refreshToken");
});

test("TC-J7-09: expired refresh token is rejected", async () => {
    const s = await registerUser();
    db.tokens.find((t) => t.tokenHash === authTokens.hashToken(s.refreshToken)).expiresAt = new Date(Date.now() - 1000);
    assert.equal((await call("POST", "/refresh-token", { refreshToken: s.refreshToken })).status, 401);
});

test("TC-J7-10: a deactivated user cannot refresh (403)", async () => {
    const s = await registerUser();
    db.users.find((u) => u.email === s.email).status = "INACTIVE";
    const r = await call("POST", "/refresh-token", { refreshToken: s.refreshToken });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, "ACCOUNT_INACTIVE");
});

// ---------------- logout ----------------

test("TC-J7-11: logout revokes the access token (/me then 401) and the refresh session", async () => {
    const s = await registerUser();
    assert.equal((await call("GET", "/me", undefined, s.token)).status, 200);
    const out = await call("POST", "/logout", { refreshToken: s.refreshToken }, s.token);
    assert.equal(out.status, 200);
    assert.equal((await call("GET", "/me", undefined, s.token)).status, 401);
    assert.equal((await call("POST", "/refresh-token", { refreshToken: s.refreshToken })).status, 401);
    assert.ok(db.revoked.has(jwt.decode(s.token).jti), "revocation persisted for other instances");
});

test("TC-J7-12: logout is safe to repeat, and needs a token of some kind", async () => {
    const s = await registerUser();
    assert.equal((await call("POST", "/logout", undefined, s.token)).status, 200);
    assert.equal((await call("POST", "/logout", undefined, s.token)).status, 200);
    const none = await call("POST", "/logout", {});
    assert.equal(none.status, 400);
});

test("TC-J7-13: logging out one device leaves the other device signed in", async () => {
    const { email } = await registerUser();
    const phone = (await call("POST", "/login", { email, password: PASSWORD })).body;
    const laptop = (await call("POST", "/login", { email, password: PASSWORD })).body;
    await call("POST", "/logout", { refreshToken: phone.refreshToken }, phone.token);
    assert.equal((await call("GET", "/me", undefined, laptop.token)).status, 200);
    assert.equal((await call("POST", "/refresh-token", { refreshToken: laptop.refreshToken })).status, 200);
});

// ---------------- forgot / reset password ----------------

test("TC-J7-14: forgot-password gives the same answer for unknown emails and sends nothing", async () => {
    const before = sentEmails.length;
    const unknown = await call("POST", "/forgot-password", { email: "nobody@example.com" });
    const { email } = await registerUser();
    const known = await call("POST", "/forgot-password", { email });
    assert.equal(unknown.status, 200);
    assert.equal(known.status, 200);
    assert.equal(unknown.body.message, known.body.message);
    assert.equal(sentEmails.length, before + 2); // verification + reset, none for the unknown email
    assert.ok(lastEmailTo(email).text.includes("https://app.example.test/reset-password/"));
});

test("TC-J7-15: reset-password sets the new password, then the link stops working", async () => {
    const { email } = await registerUser();
    await call("POST", "/forgot-password", { email });
    const token = tokenFromLink(lastEmailTo(email), "/reset-password/");
    const r = await call("POST", "/reset-password", { token, password: "Brand@New22" });
    assert.equal(r.status, 200);
    assert.equal((await call("POST", "/login", { email, password: "Brand@New22" })).status, 200);
    assert.equal((await call("POST", "/login", { email, password: PASSWORD })).status, 401);
    const again = await call("POST", "/reset-password", { token, password: "Other@Pass33" });
    assert.equal(again.status, 400);
    assert.equal(again.body.code, "INVALID_RESET_TOKEN");
});

test("TC-J7-16: the web route /reset-password/:token works and signs out existing sessions", async () => {
    const s = await registerUser();
    await call("POST", "/forgot-password", { email: s.email });
    const token = tokenFromLink(lastEmailTo(s.email), "/reset-password/");
    assert.equal((await call("POST", `/reset-password/${encodeURIComponent(token)}`, { password: "Web@Reset44" })).status, 200);
    assert.equal((await call("POST", "/refresh-token", { refreshToken: s.refreshToken })).status, 401);
    assert.equal(db.users.find((u) => u.email === s.email).emailVerifiedAt instanceof Date, true);
});

test("TC-J7-17: a newer reset link cancels the older one", async () => {
    const { email } = await registerUser();
    await call("POST", "/forgot-password", { email });
    const older = tokenFromLink(lastEmailTo(email), "/reset-password/");
    await call("POST", "/forgot-password", { email });
    const newer = tokenFromLink(lastEmailTo(email), "/reset-password/");
    assert.equal((await call("POST", "/reset-password", { token: older, password: "Older@Pass55" })).status, 400);
    assert.equal((await call("POST", "/reset-password", { token: newer, password: "Newer@Pass55" })).status, 200);
});

test("TC-J7-18: expired reset token and short password are rejected", async () => {
    const { email } = await registerUser();
    await call("POST", "/forgot-password", { email });
    const token = tokenFromLink(lastEmailTo(email), "/reset-password/");
    const short = await call("POST", "/reset-password", { token, password: "short" });
    assert.equal(short.status, 400);
    assert.equal(short.body.field, "password");
    db.tokens.find((t) => t.tokenHash === authTokens.hashToken(token)).expiresAt = new Date(Date.now() - 1);
    assert.equal((await call("POST", "/reset-password", { token, password: "Valid@Pass66" })).status, 400);
});

test("TC-J7-19: a deactivated account gets no reset email", async () => {
    const { email } = await registerUser();
    db.users.find((u) => u.email === email).status = "INACTIVE";
    const before = sentEmails.length;
    assert.equal((await call("POST", "/forgot-password", { email })).status, 200);
    assert.equal(sentEmails.length, before);
});

// ---------------- verify email ----------------

test("TC-J7-20: verify-email (POST) marks the email verified and the token works once", async () => {
    const { email } = await registerUser();
    const token = tokenFromLink(lastEmailTo(email), "verify-email?token=");
    const r = await call("POST", "/verify-email", { token });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.emailVerified, true);
    const again = await call("POST", "/verify-email", { token });
    assert.equal(again.status, 400);
    assert.equal(again.body.code, "INVALID_VERIFY_TOKEN");
});

test("TC-J7-21: the emailed link also works as GET /verify-email?token=", async () => {
    const { email } = await registerUser();
    const token = tokenFromLink(lastEmailTo(email), "verify-email?token=");
    const r = await call("GET", `/verify-email?token=${encodeURIComponent(token)}`);
    assert.equal(r.status, 200);
});

test("TC-J7-22: a reset token cannot be used to verify an email (types are separate)", async () => {
    const { email } = await registerUser();
    await call("POST", "/forgot-password", { email });
    const resetToken = tokenFromLink(lastEmailTo(email), "/reset-password/");
    assert.equal((await call("POST", "/verify-email", { token: resetToken })).status, 400);
});

test("TC-J7-23: resend-verification needs sign-in and sends a fresh link", async () => {
    const s = await registerUser();
    assert.equal((await call("POST", "/resend-verification")).status, 401);
    const oldToken = tokenFromLink(lastEmailTo(s.email), "verify-email?token=");
    assert.equal((await call("POST", "/resend-verification", undefined, s.token)).status, 200);
    const newToken = tokenFromLink(lastEmailTo(s.email), "verify-email?token=");
    assert.notEqual(newToken, oldToken);
    assert.equal((await call("POST", "/verify-email", { token: oldToken })).status, 400);
    assert.equal((await call("POST", "/verify-email", { token: newToken })).status, 200);
});

test("TC-J7-24: tokens are stored only as SHA-256 hashes", async () => {
    const s = await registerUser();
    assert.ok(!db.tokens.some((t) => t.tokenHash === s.refreshToken));
    assert.ok(db.tokens.some((t) => t.tokenHash === authTokens.hashToken(s.refreshToken)));
});
