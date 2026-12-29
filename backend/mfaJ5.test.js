// J5: two-factor sign-in (TOTP + backup codes). The database is stubbed in
// memory, so no Postgres is needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET ||= "j5-mfa-test-secret";
process.env.TOKEN_REVOCATION_SYNC = "off";
process.env.AUTH_RATE_LIMIT_PER_15_MIN = "10000";
process.env.LOGIN_RATE_LIMIT_PER_MIN = "10000";
process.env.MFA_RATE_LIMIT_PER_15_MIN = "10000";
delete process.env.MFA_REQUIRED_ROLES;
delete process.env.MFA_ENCRYPTION_KEY;

const prisma = require("./config/database");
const revocation = require("./services/accessTokenRevocation");

// ---------------- in-memory prisma ----------------
const db = { users: [], tokens: [], revoked: new Map(), mfa: [], backup: [], audit: [] };

function matches(row, where = {}) {
    return Object.entries(where).every(([key, cond]) => {
        if (key === "OR") return cond.some((c) => matches(row, c));
        const value = row[key];
        if (cond === null) return value === null || value === undefined;
        if (cond && typeof cond === "object" && !(cond instanceof Date)) {
            if ("gt" in cond && !(value > cond.gt)) return false;
            if ("lt" in cond && !(value !== null && value !== undefined && value < cond.lt)) return false;
            if ("in" in cond && !cond.in.includes(value)) return false;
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

stub("user", "findUnique", async ({ where }) => db.users.find((u) => (where.id !== undefined ? u.id === where.id : u.email === where.email)) || null);
stub("user", "update", async ({ where, data }) => Object.assign(db.users.find((u) => u.id === where.id), data));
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
    db.revoked.set(where.jti, create);
    return create;
});
stub("revokedAccessToken", "findMany", async () => [...db.revoked.values()]);
stub("revokedAccessToken", "deleteMany", async () => ({ count: 0 }));
stub("userMfa", "findUnique", async ({ where }) => db.mfa.find((m) => m.userId === where.userId) || null);
stub("userMfa", "upsert", async ({ where, create, update }) => {
    const row = db.mfa.find((m) => m.userId === where.userId);
    if (row) return Object.assign(row, update);
    const created = { enabledAt: null, lastUsedStep: null, failedAttempts: 0, lockedUntil: null, ...create };
    db.mfa.push(created);
    return created;
});
stub("userMfa", "update", async ({ where, data }) => Object.assign(db.mfa.find((m) => m.userId === where.userId), data));
stub("userMfa", "updateMany", async ({ where, data }) => {
    const rows = db.mfa.filter((m) => matches(m, where));
    rows.forEach((m) => Object.assign(m, data));
    return { count: rows.length };
});
stub("userMfa", "deleteMany", async ({ where }) => {
    const before = db.mfa.length;
    db.mfa = db.mfa.filter((m) => m.userId !== where.userId);
    return { count: before - db.mfa.length };
});
stub("mfaBackupCode", "deleteMany", async ({ where }) => {
    const before = db.backup.length;
    db.backup = db.backup.filter((b) => b.userId !== where.userId);
    return { count: before - db.backup.length };
});
stub("mfaBackupCode", "createMany", async ({ data }) => {
    data.forEach((d) => db.backup.push({ id: db.backup.length + 1, usedAt: null, ...d }));
    return { count: data.length };
});
stub("mfaBackupCode", "count", async ({ where }) => db.backup.filter((b) => matches(b, where)).length);
stub("mfaBackupCode", "updateMany", async ({ where, data }) => {
    const rows = db.backup.filter((b) => matches(b, where));
    rows.forEach((b) => Object.assign(b, data));
    return { count: rows.length };
});
stub("adminAuditLog", "create", async ({ data }) => {
    db.audit.push(data);
    return data;
});
saved.$transaction = prisma.$transaction;
prisma.$transaction = async (ops) => Promise.all(ops);

const mfa = require("./services/mfaService");
const authTokens = require("./services/authTokenService");

test.after(() => {
    for (const [key, fn] of Object.entries(saved)) {
        if (key === "$transaction") prisma.$transaction = fn;
        else {
            const [model, method] = key.split(".");
            prisma[model][method] = fn;
        }
    }
    revocation._reset();
});

// ---------------- HTTP ----------------
let base;
let server;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use("/api/auth/mfa", require("./routes/mfaRoutes"));
    app.use("/api/auth", require("./routes/authRoutes"));
    app.use("/api/v1/users", require("./routes/userManagementRoutes").v1Router);
    app.use((err, req, res, _next) => res.status(err.status || 500).json({ success: false, code: err.code || "INTERNAL_ERROR" }));
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

async function call(method, path, body, token) {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, headers: res.headers, body: await res.json() };
}

const PASSWORD = "Strong@Pass1";
const HASH = bcrypt.hashSync(PASSWORD, 12);
let counter = 0;
function createUser(role = "Learner") {
    const user = { id: db.users.length + 1, email: `j5user${++counter}@example.com`, password: HASH, name: `J5 ${role}`, role, status: "ACTIVE", emailVerifiedAt: new Date() };
    db.users.push(user);
    return user;
}

const login = (user) => call("POST", "/api/auth/login", { email: user.email, password: PASSWORD });
const secretOf = (setup) => mfa.base32Decode(setup.data.secret);
/** The code the app shows `steps` x 30 s from now (each step is usable once). */
const codeAt = (secret, steps = 0) => mfa.totp(secret, Date.now() + steps * 30000);

/** Admin goes through first-time setup at sign-in. Uses step -1. */
async function adminWithMfa() {
    const user = createUser("Admin");
    const first = await login(user);
    const setup = await call("POST", "/api/auth/mfa/setup", { mfaToken: first.body.mfaToken });
    const secret = secretOf(setup.body);
    const enabled = await call("POST", "/api/auth/mfa/enable", { mfaToken: first.body.mfaToken, code: codeAt(secret, -1) });
    assert.equal(enabled.status, 200, JSON.stringify(enabled.body));
    return { user, secret, backupCodes: enabled.body.backupCodes, session: enabled.body };
}

// ---------------- tests ----------------

test("TC-J5-01: the code maths matches the RFC 6238 test numbers, and base32 round-trips", () => {
    const secret = Buffer.from("12345678901234567890");
    assert.equal(mfa.hotp(secret, Math.floor(59 / 30), 8), "94287082");
    assert.equal(mfa.hotp(secret, Math.floor(1111111109 / 30), 8), "07081804");
    assert.equal(mfa.hotp(secret, Math.floor(1234567890 / 30), 8), "89005924");
    assert.equal(mfa.hotp(secret, Math.floor(20000000000 / 30), 8), "65353130");
    assert.equal(mfa.base32Encode(Buffer.from("Hello!")), "JBSWY3DPEE");
    assert.deepEqual(mfa.base32Decode("JBSW Y3DP EE"), Buffer.from("Hello!"));
});

test("TC-J5-02: a learner without two-factor still signs in in one step", async () => {
    const r = await login(createUser("Learner"));
    assert.equal(r.status, 200);
    assert.ok(r.body.token && r.body.refreshToken);
    assert.equal(r.body.mfaRequired, undefined);
});

test("TC-J5-03: an admin without two-factor gets no tokens, only a setup step", async () => {
    const r = await login(createUser("Admin"));
    assert.equal(r.status, 200);
    assert.equal(r.body.mfaSetupRequired, true);
    assert.ok(r.body.mfaToken);
    assert.equal(r.body.token, undefined);
    assert.equal(r.body.refreshToken, undefined);
});

test("TC-J5-04: setup returns a QR code and otpauth link; the secret is stored encrypted", async () => {
    const user = createUser("Admin");
    const first = await login(user);
    const r = await call("POST", "/api/auth/mfa/setup", { mfaToken: first.body.mfaToken });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.data.qrCode, /^data:image\/png;base64,/);
    assert.match(r.body.data.otpauthUrl, /^otpauth:\/\/totp\/Thinkz%20AI%3Aj5user\d+%40example\.com\?secret=[A-Z2-7]{32}&issuer=Thinkz%20AI/);
    const row = db.mfa.find((m) => m.userId === user.id);
    assert.equal(row.enabledAt, null, "not on until the first code");
    assert.ok(row.secretEnc.startsWith("v1:"));
    assert.ok(!row.secretEnc.includes(r.body.data.secret.replace(/ /g, "")), "plain secret not stored");
    assert.deepEqual(mfa.decryptSecret(row.secretEnc), secretOf(r.body));
});

test("TC-J5-05: enable rejects a wrong code, then accepts the right one and returns 10 backup codes + a session", async () => {
    const user = createUser("Admin");
    const first = await login(user);
    const setup = await call("POST", "/api/auth/mfa/setup", { mfaToken: first.body.mfaToken });
    const secret = secretOf(setup.body);

    const wrong = await call("POST", "/api/auth/mfa/enable", { mfaToken: first.body.mfaToken, code: "000000" === codeAt(secret) ? "111111" : "000000" });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.body.code, "MFA_CODE_INVALID");
    assert.equal(wrong.body.attemptsRemaining, 4);

    const ok = await call("POST", "/api/auth/mfa/enable", { mfaToken: first.body.mfaToken, code: codeAt(secret) });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.backupCodes.length, 10);
    assert.equal(new Set(ok.body.backupCodes).size, 10);
    ok.body.backupCodes.forEach((c) => assert.match(c, /^[a-z2-9]{4}-[a-z2-9]{4}$/));
    assert.ok(ok.body.token && ok.body.refreshToken);
    assert.ok(db.backup.filter((b) => b.userId === user.id).every((b) => !ok.body.backupCodes.includes(b.codeHash)), "only hashes stored");

    const again = await call("POST", "/api/auth/mfa/setup", { mfaToken: first.body.mfaToken });
    assert.equal(again.status, 401, "the setup step works once");
});

test("TC-J5-06: with two-factor on, login asks for a code; the right code signs in", async () => {
    const { user, secret } = await adminWithMfa();
    const first = await login(user);
    assert.equal(first.body.mfaRequired, true);
    assert.equal(first.body.token, undefined);
    const r = await call("POST", "/api/auth/mfa/verify", { mfaToken: first.body.mfaToken, code: codeAt(secret) });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.token && r.body.refreshToken);
    assert.equal(r.body.mfaMethod, "totp");
    assert.equal(jwt.decode(r.body.token).role, "Admin");

    const reuse = await call("POST", "/api/auth/mfa/verify", { mfaToken: first.body.mfaToken, code: codeAt(secret, 1) });
    assert.equal(reuse.status, 401, "the sign-in step works once");
    assert.equal(reuse.body.code, "MFA_TOKEN_INVALID");
});

test("TC-J5-07: the same 6-digit code cannot be used twice", async () => {
    const { user, secret } = await adminWithMfa();
    const code = codeAt(secret);
    const a = await login(user);
    assert.equal((await call("POST", "/api/auth/mfa/verify", { mfaToken: a.body.mfaToken, code })).status, 200);
    const b = await login(user);
    const replay = await call("POST", "/api/auth/mfa/verify", { mfaToken: b.body.mfaToken, code });
    assert.equal(replay.status, 401);
    assert.equal(replay.body.code, "MFA_CODE_INVALID");
});

test("TC-J5-08: a backup code works once", async () => {
    const { user, backupCodes } = await adminWithMfa();
    const a = await login(user);
    const r = await call("POST", "/api/auth/mfa/verify", { mfaToken: a.body.mfaToken, code: backupCodes[0].toUpperCase() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.mfaMethod, "backup_code");
    assert.equal(r.body.backupCodesRemaining, 9);
    const b = await login(user);
    const again = await call("POST", "/api/auth/mfa/verify", { mfaToken: b.body.mfaToken, code: backupCodes[0] });
    assert.equal(again.status, 401);
});

test("TC-J5-09: 5 wrong codes lock the second step for 15 minutes, even for a right code", async () => {
    const { user, secret } = await adminWithMfa();
    const a = await login(user);
    const bad = codeAt(secret) === "123456" ? "654321" : "123456";
    for (let i = 1; i <= 4; i++) {
        const r = await call("POST", "/api/auth/mfa/verify", { mfaToken: a.body.mfaToken, code: bad });
        assert.equal(r.status, 401);
        assert.equal(r.body.attemptsRemaining, 5 - i);
    }
    const fifth = await call("POST", "/api/auth/mfa/verify", { mfaToken: a.body.mfaToken, code: bad });
    assert.equal(fifth.status, 429);
    assert.equal(fifth.body.code, "MFA_LOCKED");
    assert.equal(fifth.headers.get("retry-after"), "900");
    const right = await call("POST", "/api/auth/mfa/verify", { mfaToken: a.body.mfaToken, code: codeAt(secret) });
    assert.equal(right.status, 429);
});

test("TC-J5-10: bad or wrong-type sign-in steps are refused", async () => {
    const r = await call("POST", "/api/auth/mfa/verify", { mfaToken: "x".repeat(43), code: "123456" });
    assert.equal(r.status, 401);
    assert.equal(r.body.code, "MFA_TOKEN_INVALID");
    const missing = await call("POST", "/api/auth/mfa/verify", { code: "123456" });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.field, "mfaToken");

    // A setup step cannot be used to skip the code, and a code step cannot start setup.
    const setupStep = await login(createUser("Admin"));
    assert.equal((await call("POST", "/api/auth/mfa/verify", { mfaToken: setupStep.body.mfaToken, code: "123456" })).status, 401);
    const { user } = await adminWithMfa();
    const codeStep = await login(user);
    assert.equal((await call("POST", "/api/auth/mfa/setup", { mfaToken: codeStep.body.mfaToken })).status, 401);
});

test("TC-J5-11: an admin session from before two-factor was required cannot be refreshed", async () => {
    const user = createUser("Admin");
    const { refreshToken } = await authTokens.issueRefreshToken(user.id);
    const r = await call("POST", "/api/auth/refresh-token", { refreshToken });
    assert.equal(r.status, 401);
    assert.equal(r.body.code, "MFA_SETUP_REQUIRED");
});

test("TC-J5-12: turning two-factor on signs out the account's other devices", async () => {
    const user = createUser("Learner");
    const deviceA = (await login(user)).body;
    const deviceB = (await login(user)).body;
    const setup = await call("POST", "/api/auth/mfa/setup", {}, deviceA.token);
    assert.equal(setup.status, 200, JSON.stringify(setup.body));
    const on = await call("POST", "/api/auth/mfa/enable", { code: codeAt(secretOf(setup.body)) }, deviceA.token);
    assert.equal(on.status, 200, JSON.stringify(on.body));

    assert.equal((await call("POST", "/api/auth/refresh-token", { refreshToken: deviceB.refreshToken })).status, 401);
    assert.equal((await call("GET", "/api/auth/mfa/status", undefined, deviceB.token)).status, 401);
    const status = await call("GET", "/api/auth/mfa/status", undefined, on.body.token);
    assert.equal(status.status, 200);
    assert.deepEqual({ ...status.body.data, enabledAt: undefined }, { enabled: true, enabledAt: undefined, pendingSetup: false, required: false, backupCodesRemaining: 10 });
});

test("TC-J5-13: admins cannot turn two-factor off; a learner can, with password + code", async () => {
    const admin = await adminWithMfa();
    const off = await call("POST", "/api/auth/mfa/disable", { password: PASSWORD, code: codeAt(admin.secret) }, admin.session.token);
    assert.equal(off.status, 403);
    assert.equal(off.body.code, "MFA_REQUIRED_FOR_ROLE");

    const user = createUser("Learner");
    const signedIn = (await login(user)).body;
    const setup = await call("POST", "/api/auth/mfa/setup", {}, signedIn.token);
    const secret = secretOf(setup.body);
    const on = (await call("POST", "/api/auth/mfa/enable", { code: codeAt(secret, -1) }, signedIn.token)).body;
    assert.equal((await call("POST", "/api/auth/mfa/disable", { password: "wrong-password", code: codeAt(secret) }, on.token)).status, 401);
    const ok = await call("POST", "/api/auth/mfa/disable", { password: PASSWORD, code: codeAt(secret) }, on.token);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const back = await login(user);
    assert.ok(back.body.token, "one-step login again");
});

test("TC-J5-14: another admin can reset a lost phone; it is audited and the user sets up again", async () => {
    const target = await adminWithMfa();
    const other = await adminWithMfa();
    const r = await call("DELETE", `/api/v1/users/${target.user.id}/mfa`, { reason: "Lost phone" }, other.session.token);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.removed, true);
    assert.equal(r.body.data.backupCodesRemoved, 10);
    const entry = db.audit.find((a) => a.action === "user.mfa_reset" && a.targetUserId === target.user.id);
    assert.equal(entry.actorId, other.user.id);
    assert.equal(entry.details.reason, "Lost phone");
    assert.equal((await login(target.user)).body.mfaSetupRequired, true);
    assert.equal((await call("GET", "/api/auth/mfa/status", undefined, target.session.token)).status, 401, "old session ended");

    const self = await call("DELETE", `/api/v1/users/${other.user.id}/mfa`, {}, other.session.token);
    assert.equal(self.status, 400);
    assert.equal(self.body.code, "CANNOT_CHANGE_SELF");
});

test("TC-J5-15: new backup codes need an app code, and the old ones stop working", async () => {
    const { user, secret, backupCodes, session } = await adminWithMfa();
    assert.equal((await call("POST", "/api/auth/mfa/backup-codes", { code: backupCodes[1] }, session.token)).status, 401, "a backup code cannot mint backup codes");
    const r = await call("POST", "/api/auth/mfa/backup-codes", { code: codeAt(secret) }, session.token);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.backupCodes.length, 10);
    const a = await login(user);
    assert.equal((await call("POST", "/api/auth/mfa/verify", { mfaToken: a.body.mfaToken, code: backupCodes[2] })).status, 401);
    assert.equal((await call("POST", "/api/auth/mfa/verify", { mfaToken: a.body.mfaToken, code: r.body.backupCodes[0] })).status, 200);
});

test("TC-J5-16: MFA_REQUIRED_ROLES controls who must set it up", async () => {
    process.env.MFA_REQUIRED_ROLES = "";
    try {
        const r = await login(createUser("Admin"));
        assert.ok(r.body.token, "not required: one-step login");
    } finally {
        delete process.env.MFA_REQUIRED_ROLES;
    }
    process.env.MFA_REQUIRED_ROLES = "Admin,Instructor";
    try {
        assert.equal((await login(createUser("Instructor"))).body.mfaSetupRequired, true);
    } finally {
        delete process.env.MFA_REQUIRED_ROLES;
    }
});

test("TC-J5-17: endpoints need sign-in or a sign-in step; already-on setup is refused", async () => {
    assert.equal((await call("GET", "/api/auth/mfa/status")).status, 401);
    assert.equal((await call("POST", "/api/auth/mfa/setup", {})).status, 401);
    assert.equal((await call("POST", "/api/auth/mfa/backup-codes", { code: "123456" })).status, 401);
    const { session } = await adminWithMfa();
    const r = await call("POST", "/api/auth/mfa/setup", {}, session.token);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, "MFA_ALREADY_ENABLED");
});
