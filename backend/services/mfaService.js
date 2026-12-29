// J5: authenticator-app second factor (TOTP, RFC 6238) for sign-in.
//
// - The shared secret is stored AES-256-GCM encrypted (MFA_ENCRYPTION_KEY).
// - Codes are 6 digits, 30-second steps, SHA-1 (what Google/Microsoft
//   Authenticator use). One step either side is accepted for clock drift, and
//   a code is never accepted twice (lastUsedStep).
// - 10 one-time backup codes, stored only as keyed hashes.
// - 5 wrong codes lock the second step for 15 minutes.
// - Roles in MFA_REQUIRED_ROLES (default "Admin") must set it up to sign in.
const crypto = require("crypto");
const QRCode = require("qrcode");
const prisma = require("../config/database");
const { getTokenSecret } = require("../config/authConfig");

const STEP_SECONDS = 30;
const DIGITS = 6;
const DRIFT_STEPS = 1;
const BACKUP_CODE_COUNT = 10;
const BACKUP_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"; // no 0/o, 1/l/i
const MAX_ATTEMPTS = () => Number(process.env.MFA_MAX_ATTEMPTS) || 5;
const LOCK_MS = () => (Number(process.env.MFA_LOCK_MINUTES) || 15) * 60 * 1000;
const ISSUER = () => process.env.MFA_ISSUER || "Thinkz AI";

class MfaError extends Error {
    constructor(status, code, message, extra) {
        super(message);
        this.status = status;
        this.code = code;
        this.extra = extra;
    }
}

// ---------------------------------------------------------------- base32

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function base32Encode(buf) {
    let bits = 0;
    let value = 0;
    let out = "";
    for (const byte of buf) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            out += B32[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) out += B32[(value << (5 - bits)) & 31];
    return out;
}

function base32Decode(text) {
    const clean = String(text).toUpperCase().replace(/[\s=-]/g, "");
    let bits = 0;
    let value = 0;
    const out = [];
    for (const ch of clean) {
        const idx = B32.indexOf(ch);
        if (idx === -1) throw new Error("Invalid base32 character");
        value = (value << 5) | idx;
        bits += 5;
        if (bits >= 8) {
            out.push((value >>> (bits - 8)) & 255);
            bits -= 8;
        }
    }
    return Buffer.from(out);
}

// ---------------------------------------------------------------- TOTP

/** RFC 4226 HOTP value for one counter. */
function hotp(secret, counter, digits = DIGITS) {
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(counter));
    const hmac = crypto.createHmac("sha1", secret).update(msg).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
    return String(bin % 10 ** digits).padStart(digits, "0");
}

const stepAt = (ms = Date.now()) => Math.floor(ms / 1000 / STEP_SECONDS);

/** The code an authenticator shows at `ms`. */
function totp(secret, ms = Date.now()) {
    return hotp(secret, stepAt(ms));
}

/** Returns the matching step, or null. Constant-time compare per candidate. */
function matchTotp(secret, code, ms = Date.now()) {
    const given = Buffer.from(String(code));
    const now = stepAt(ms);
    let found = null;
    for (let d = -DRIFT_STEPS; d <= DRIFT_STEPS; d++) {
        const expected = Buffer.from(hotp(secret, now + d));
        if (expected.length === given.length && crypto.timingSafeEqual(expected, given) && found === null) found = now + d;
    }
    return found;
}

// ---------------------------------------------------------------- encryption

function encryptionKey() {
    const raw = process.env.MFA_ENCRYPTION_KEY;
    if (raw) {
        const key = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
        if (key.length !== 32) throw new MfaError(503, "MFA_NOT_CONFIGURED", "Two-factor sign-in is not configured on this server.");
        return key;
    }
    // Fallback: derived from the token secret. Set MFA_ENCRYPTION_KEY in
    // staging/production so rotating the token secret does not break MFA.
    const secret = getTokenSecret();
    if (!secret) throw new MfaError(503, "MFA_NOT_CONFIGURED", "Two-factor sign-in is not configured on this server.");
    return Buffer.from(crypto.hkdfSync("sha256", Buffer.from(secret), Buffer.alloc(0), Buffer.from("thinkz-mfa-v1"), 32));
}

function encryptSecret(secret) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
    const enc = Buffer.concat([cipher.update(secret), cipher.final()]);
    return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), enc.toString("base64url")].join(":");
}

function decryptSecret(stored) {
    const [version, iv, tag, enc] = String(stored).split(":");
    if (version !== "v1") throw new Error("Unknown MFA secret format");
    const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(enc, "base64url")), decipher.final()]);
}

// ---------------------------------------------------------------- backup codes

const normaliseBackupCode = (code) => String(code).toLowerCase().replace(/[\s-]/g, "");
const isBackupCodeShape = (code) => /^[a-z0-9]{8}$/.test(normaliseBackupCode(code));
const hashBackupCode = (code) => crypto.createHmac("sha256", encryptionKey()).update(`backup:${normaliseBackupCode(code)}`).digest("hex");

function newBackupCode() {
    let s = "";
    for (let i = 0; i < 8; i++) s += BACKUP_ALPHABET[crypto.randomInt(BACKUP_ALPHABET.length)];
    return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Replaces all backup codes for a user; returns the new plain codes (shown once). */
async function replaceBackupCodes(userId) {
    const codes = Array.from({ length: BACKUP_CODE_COUNT }, newBackupCode);
    await prisma.$transaction([
        prisma.mfaBackupCode.deleteMany({ where: { userId } }),
        prisma.mfaBackupCode.createMany({ data: codes.map((code) => ({ userId, codeHash: hashBackupCode(code) })) }),
    ]);
    return codes;
}

const backupCodesRemaining = (userId) => prisma.mfaBackupCode.count({ where: { userId, usedAt: null } });

// ---------------------------------------------------------------- policy

function requiredRoles() {
    const raw = process.env.MFA_REQUIRED_ROLES;
    return (raw === undefined ? "Admin,SuperAdmin" : raw)
        .split(",")
        .map((r) => r.trim().toLowerCase())
        .filter(Boolean);
}

const isRequiredFor = (user) => requiredRoles().includes(String(user?.role || "").toLowerCase());

const findMfa = (userId) => prisma.userMfa.findUnique({ where: { userId } });

/**
 * What a correct password leads to:
 *   "verify" - MFA is on: ask for a code
 *   "setup"  - MFA is required for this role but not set up yet
 *   null     - no second step
 */
async function loginRequirement(user) {
    const mfa = await findMfa(user.id);
    if (mfa?.enabledAt) return "verify";
    return isRequiredFor(user) ? "setup" : null;
}

async function status(user) {
    const mfa = await findMfa(user.id);
    const enabled = Boolean(mfa?.enabledAt);
    return {
        enabled,
        enabledAt: mfa?.enabledAt ? mfa.enabledAt.toISOString() : null,
        pendingSetup: Boolean(mfa && !mfa.enabledAt),
        required: isRequiredFor(user),
        backupCodesRemaining: enabled ? await backupCodesRemaining(user.id) : 0,
    };
}

// ---------------------------------------------------------------- setup

/** Starts (or restarts) setup: new secret, QR code. MFA stays off until enable(). */
async function beginSetup(user) {
    const existing = await findMfa(user.id);
    if (existing?.enabledAt) throw new MfaError(409, "MFA_ALREADY_ENABLED", "Two-factor sign-in is already on for this account.");

    const secret = crypto.randomBytes(20); // 160 bits, as RFC 4226 recommends
    const base32 = base32Encode(secret);
    const label = `${ISSUER()}:${user.email}`;
    const otpauthUrl = `otpauth://totp/${encodeURIComponent(label)}?secret=${base32}&issuer=${encodeURIComponent(ISSUER())}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;

    const secretEnc = encryptSecret(secret);
    await prisma.userMfa.upsert({
        where: { userId: user.id },
        create: { userId: user.id, secretEnc },
        update: { secretEnc, enabledAt: null, lastUsedStep: null, failedAttempts: 0, lockedUntil: null },
    });

    return {
        secret: base32.match(/.{1,4}/g).join(" "),
        otpauthUrl,
        qrCode: await QRCode.toDataURL(otpauthUrl, { errorCorrectionLevel: "M", margin: 1, width: 240 }),
        issuer: ISSUER(),
        account: user.email,
        digits: DIGITS,
        period: STEP_SECONDS,
    };
}

// ---------------------------------------------------------------- verification

function assertNotLocked(mfa) {
    if (mfa.lockedUntil && mfa.lockedUntil > new Date()) {
        const retryAfterSeconds = Math.ceil((mfa.lockedUntil - Date.now()) / 1000);
        throw new MfaError(429, "MFA_LOCKED", "Too many wrong codes. Wait a few minutes and try again.", { retryAfterSeconds });
    }
}

async function recordFailure(mfa) {
    const failedAttempts = (mfa.lockedUntil && mfa.lockedUntil <= new Date() ? 0 : mfa.failedAttempts) + 1;
    const lock = failedAttempts >= MAX_ATTEMPTS();
    await prisma.userMfa.update({
        where: { userId: mfa.userId },
        data: { failedAttempts: lock ? 0 : failedAttempts, lockedUntil: lock ? new Date(Date.now() + LOCK_MS()) : null },
    });
    if (lock) {
        console.warn(`[mfa] user ${mfa.userId} locked after ${MAX_ATTEMPTS()} wrong codes`);
        throw new MfaError(429, "MFA_LOCKED", "Too many wrong codes. Wait a few minutes and try again.", { retryAfterSeconds: Math.ceil(LOCK_MS() / 1000) });
    }
    throw new MfaError(401, "MFA_CODE_INVALID", "That code is not right. Check your authenticator app and try again.", { attemptsRemaining: MAX_ATTEMPTS() - failedAttempts });
}

/** Accepts a TOTP code once (atomic on lastUsedStep). */
async function acceptTotp(mfa, code) {
    if (!/^\d{6}$/.test(String(code))) return false;
    const step = matchTotp(decryptSecret(mfa.secretEnc), code);
    if (step === null) return false;
    const claimed = await prisma.userMfa.updateMany({
        where: { userId: mfa.userId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] },
        data: { lastUsedStep: step, failedAttempts: 0, lockedUntil: null },
    });
    return claimed.count === 1; // 0 = this code was already used
}

/** Uses one backup code (atomic). */
async function acceptBackupCode(mfa, code) {
    if (!isBackupCodeShape(code)) return false;
    const used = await prisma.mfaBackupCode.updateMany({
        where: { userId: mfa.userId, codeHash: hashBackupCode(code), usedAt: null },
        data: { usedAt: new Date() },
    });
    if (used.count !== 1) return false;
    await prisma.userMfa.update({ where: { userId: mfa.userId }, data: { failedAttempts: 0, lockedUntil: null } });
    return true;
}

/**
 * Checks a sign-in code: a 6-digit app code or a backup code.
 * @returns {Promise<{ method: "totp"|"backup_code", backupCodesRemaining: number }>}
 */
async function verifyCode(userId, code, { allowBackup = true } = {}) {
    const mfa = await findMfa(userId);
    if (!mfa?.enabledAt) throw new MfaError(400, "MFA_NOT_ENABLED", "Two-factor sign-in is not on for this account.");
    assertNotLocked(mfa);
    const value = String(code ?? "").trim();
    if (await acceptTotp(mfa, value.replace(/\s/g, ""))) return { method: "totp", backupCodesRemaining: await backupCodesRemaining(userId) };
    if (allowBackup && (await acceptBackupCode(mfa, value))) return { method: "backup_code", backupCodesRemaining: await backupCodesRemaining(userId) };
    return recordFailure(mfa);
}

/** Finishes setup with the first code from the app; returns the backup codes. */
async function enable(userId, code) {
    const mfa = await findMfa(userId);
    if (!mfa) throw new MfaError(400, "MFA_SETUP_NOT_STARTED", "Start setup first to get a QR code.");
    if (mfa.enabledAt) throw new MfaError(409, "MFA_ALREADY_ENABLED", "Two-factor sign-in is already on for this account.");
    assertNotLocked(mfa);
    if (!(await acceptTotp(mfa, String(code ?? "").replace(/\s/g, "")))) return recordFailure(mfa);
    await prisma.userMfa.update({ where: { userId }, data: { enabledAt: new Date() } });
    return { backupCodes: await replaceBackupCodes(userId) };
}

async function regenerateBackupCodes(userId, code) {
    await verifyCode(userId, code, { allowBackup: false });
    return { backupCodes: await replaceBackupCodes(userId) };
}

/** Turns MFA off and removes the secret and backup codes. */
async function remove(userId) {
    const [codes, mfa] = await prisma.$transaction([
        prisma.mfaBackupCode.deleteMany({ where: { userId } }),
        prisma.userMfa.deleteMany({ where: { userId } }),
    ]);
    return { removed: mfa.count > 0, backupCodesRemoved: codes.count };
}

module.exports = {
    MfaError,
    STEP_SECONDS,
    BACKUP_CODE_COUNT,
    base32Encode,
    base32Decode,
    hotp,
    totp,
    matchTotp,
    encryptSecret,
    decryptSecret,
    hashBackupCode,
    requiredRoles,
    isRequiredFor,
    loginRequirement,
    status,
    beginSetup,
    enable,
    verifyCode,
    regenerateBackupCodes,
    remove,
};
