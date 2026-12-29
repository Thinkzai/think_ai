// J7: opaque tokens for refresh rotation, password reset and email
// verification. The raw token is only ever sent to the user; the database
// stores its SHA-256 hash. Every "use" is an atomic claim (updateMany with
// usedAt = null), so a token can never be used twice, even by parallel calls.
const crypto = require("crypto");
const prisma = require("../config/database");

const TYPES = Object.freeze({
    REFRESH: "REFRESH",
    PASSWORD_RESET: "PASSWORD_RESET",
    EMAIL_VERIFY: "EMAIL_VERIFY",
    // J5: password was right; the second step (code, or first-time setup) is next.
    MFA_CHALLENGE: "MFA_CHALLENGE",
    MFA_SETUP: "MFA_SETUP",
});

const DAY_MS = 24 * 60 * 60 * 1000;

const TTL_MS = {
    [TYPES.REFRESH]: (Number(process.env.REFRESH_TOKEN_TTL_DAYS) || 30) * DAY_MS,
    [TYPES.PASSWORD_RESET]: (Number(process.env.PASSWORD_RESET_TTL_MINUTES) || 30) * 60 * 1000,
    [TYPES.EMAIL_VERIFY]: (Number(process.env.EMAIL_VERIFY_TTL_HOURS) || 24) * 60 * 60 * 1000,
    [TYPES.MFA_CHALLENGE]: 5 * 60 * 1000,
    [TYPES.MFA_SETUP]: 15 * 60 * 1000,
};

/** SHA-256 hex of a raw token. */
const hashToken = (raw) => crypto.createHash("sha256").update(String(raw)).digest("hex");

/** 256-bit random, URL-safe. */
const newRawToken = () => crypto.randomBytes(32).toString("base64url");

const isTokenShape = (raw) => typeof raw === "string" && raw.length >= 20 && raw.length <= 200;

/**
 * Creates a refresh token. Pass familyId to continue a rotation chain.
 * @returns {Promise<{ refreshToken: string, expiresAt: Date, familyId: string }>}
 */
async function issueRefreshToken(userId, familyId = crypto.randomUUID()) {
    const raw = newRawToken();
    const expiresAt = new Date(Date.now() + TTL_MS[TYPES.REFRESH]);
    await prisma.authToken.create({
        data: { userId, type: TYPES.REFRESH, tokenHash: hashToken(raw), familyId, expiresAt },
    });
    return { refreshToken: raw, expiresAt, familyId };
}

/**
 * Exchanges a refresh token for a new one (rotation).
 * - unknown or expired token  -> { error: "INVALID" }
 * - token already used/revoked -> the whole family is revoked (likely theft)
 *                                 -> { error: "REUSED" }
 * @returns {Promise<{ userId: number, refreshToken: string, expiresAt: Date } | { error: string }>}
 */
async function rotateRefreshToken(raw) {
    if (!isTokenShape(raw)) return { error: "INVALID" };
    const tokenHash = hashToken(raw);
    const row = await prisma.authToken.findUnique({ where: { tokenHash } });
    if (!row || row.type !== TYPES.REFRESH) return { error: "INVALID" };

    if (row.usedAt || row.revokedAt) {
        await revokeFamily(row.familyId);
        return { error: "REUSED" };
    }
    if (row.expiresAt <= new Date()) return { error: "INVALID" };

    const claimed = await prisma.authToken.updateMany({
        where: { id: row.id, usedAt: null, revokedAt: null },
        data: { usedAt: new Date() },
    });
    if (claimed.count !== 1) {
        // Another request used it first: treat as reuse.
        await revokeFamily(row.familyId);
        return { error: "REUSED" };
    }

    const next = await issueRefreshToken(row.userId, row.familyId || undefined);
    return { userId: row.userId, refreshToken: next.refreshToken, expiresAt: next.expiresAt };
}

async function revokeFamily(familyId) {
    if (!familyId) return;
    await prisma.authToken.updateMany({
        where: { familyId, revokedAt: null },
        data: { revokedAt: new Date() },
    });
}

/**
 * Revokes the rotation chain this refresh token belongs to (logout).
 * @returns {Promise<number|null>} userId of the token owner, or null if unknown.
 */
async function revokeRefreshToken(raw) {
    if (!isTokenShape(raw)) return null;
    const row = await prisma.authToken.findUnique({ where: { tokenHash: hashToken(raw) } });
    if (!row || row.type !== TYPES.REFRESH) return null;
    if (row.familyId) await revokeFamily(row.familyId);
    else await prisma.authToken.updateMany({ where: { id: row.id, revokedAt: null }, data: { revokedAt: new Date() } });
    return row.userId;
}

/** Revokes every open token of a type (or all types) for a user. */
async function revokeAllForUser(userId, type) {
    await prisma.authToken.updateMany({
        where: { userId, revokedAt: null, usedAt: null, ...(type ? { type } : {}) },
        data: { revokedAt: new Date() },
    });
}

/**
 * Creates a single-use token (password reset / email verification).
 * Earlier unused tokens of the same type for this user stop working.
 * @returns {Promise<{ token: string, expiresAt: Date }>}
 */
async function createOneTimeToken(userId, type) {
    if (!TTL_MS[type] || type === TYPES.REFRESH) throw new Error(`Unsupported one-time token type: ${type}`);
    await revokeAllForUser(userId, type);
    const raw = newRawToken();
    const expiresAt = new Date(Date.now() + TTL_MS[type]);
    await prisma.authToken.create({ data: { userId, type, tokenHash: hashToken(raw), expiresAt } });
    return { token: raw, expiresAt };
}

/**
 * Uses a single-use token. Returns the owner's userId, or null when the token
 * is unknown, expired, already used, revoked, or of another type.
 */
async function consumeOneTimeToken(raw, type) {
    if (!isTokenShape(raw)) return null;
    const tokenHash = hashToken(raw);
    const claimed = await prisma.authToken.updateMany({
        where: { tokenHash, type, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
    });
    if (claimed.count !== 1) return null;
    const row = await prisma.authToken.findUnique({ where: { tokenHash }, select: { userId: true } });
    return row ? row.userId : null;
}

/**
 * Looks up a valid single-use token without using it (J5: a wrong MFA code
 * must not burn the sign-in step). Returns { userId, expiresAt } or null.
 */
async function findOneTimeToken(raw, type) {
    if (!isTokenShape(raw)) return null;
    const row = await prisma.authToken.findUnique({ where: { tokenHash: hashToken(raw) } });
    if (!row || row.type !== type || row.usedAt || row.revokedAt || row.expiresAt <= new Date()) return null;
    return { userId: row.userId, expiresAt: row.expiresAt };
}

module.exports = {
    TYPES,
    TTL_MS,
    hashToken,
    issueRefreshToken,
    rotateRefreshToken,
    revokeRefreshToken,
    revokeAllForUser,
    createOneTimeToken,
    consumeOneTimeToken,
    findOneTimeToken,
};
