// J7: access tokens revoked by logout.
//
// Auth middleware runs synchronously on every request, so revocations live in
// memory (checked with a Map lookup) and are mirrored to the
// RevokedAccessToken table. Other instances pick up revocations from the
// table within SYNC_MS; this instance sees its own logouts immediately.
const prisma = require("../config/database");

const SYNC_MS = Number(process.env.TOKEN_REVOCATION_SYNC_MS) || 30_000;

/** jti -> expiry time in ms */
const revoked = new Map();
/** J17: ids of deactivated users. Every token they hold is refused. */
const blockedUsers = new Set();
/**
 * J17: userId -> ms. Tokens issued before this moment are refused (role change,
 * deactivation). Stored as RevokedAccessToken rows with jti "user-cutoff:<id>"
 * so other instances pick it up without a new table.
 */
const userCutoffs = new Map();
const CUTOFF_PREFIX = "user-cutoff:";
const CUTOFF_KEEP_MS = 48 * 60 * 60 * 1000; // longer than any access token lives
let syncTimer = null;
let lastSync = 0;

function prune(now = Date.now()) {
    for (const [jti, exp] of revoked) if (exp <= now) revoked.delete(jti);
}

/** Loads unexpired revocations from the database and drops expired rows. */
async function syncFromDatabase() {
    lastSync = Date.now();
    try {
        const now = new Date();
        const rows = await prisma.revokedAccessToken.findMany({
            where: { expiresAt: { gt: now } },
            select: { jti: true, expiresAt: true, createdAt: true },
        });
        for (const row of rows) {
            if (row.jti.startsWith(CUTOFF_PREFIX)) {
                const id = Number(row.jti.slice(CUTOFF_PREFIX.length));
                const at = new Date(row.createdAt).getTime();
                if (!(userCutoffs.get(id) >= at)) userCutoffs.set(id, at);
            } else revoked.set(row.jti, row.expiresAt.getTime());
        }
        await prisma.revokedAccessToken.deleteMany({ where: { expiresAt: { lte: now } } });
        // J17: deactivations made on other instances.
        const inactive = await prisma.user.findMany({ where: { status: "INACTIVE" }, select: { id: true } });
        blockedUsers.clear();
        for (const user of inactive) blockedUsers.add(Number(user.id));
    } catch (error) {
        // The in-memory list still works; try again on the next tick.
        if (process.env.NODE_ENV !== "test") console.warn(`[auth] revocation sync failed: ${error.message}`);
    }
    prune();
}

function ensureSync() {
    if (syncTimer || process.env.TOKEN_REVOCATION_SYNC === "off") return;
    syncTimer = setInterval(syncFromDatabase, SYNC_MS);
    syncTimer.unref?.();
    syncFromDatabase();
}

/**
 * True when the token with this jti was revoked by logout.
 * @param {string|undefined} jti
 */
function isRevoked(jti) {
    if (!jti) return false;
    ensureSync();
    const exp = revoked.get(jti);
    if (exp === undefined) return false;
    if (exp <= Date.now()) {
        revoked.delete(jti);
        return false;
    }
    return true;
}

/**
 * Revokes an access token until it would have expired anyway.
 * @param {string} jti
 * @param {number} expSeconds JWT `exp` claim (seconds since epoch)
 */
async function revoke(jti, expSeconds) {
    if (!jti) return;
    const expiresAt = new Date((Number(expSeconds) || Math.floor(Date.now() / 1000) + 86400) * 1000);
    revoked.set(jti, expiresAt.getTime());
    try {
        await prisma.revokedAccessToken.upsert({
            where: { jti },
            update: {},
            create: { jti, expiresAt },
        });
    } catch (error) {
        console.warn(`[auth] could not persist revocation: ${error.message}`);
    }
}

/**
 * J17: true when the user was deactivated, so all their tokens stop working
 * at once (not only when they next log in).
 * @param {number|string|undefined} userId
 */
function isUserBlocked(userId) {
    const id = Number(userId);
    if (!Number.isSafeInteger(id)) return false;
    ensureSync();
    return blockedUsers.has(id);
}

/**
 * J17: true when the token was issued before the user's cutoff.
 * Tokens from login carry `iatMs` (exact). Older tokens only have `iat` in
 * whole seconds, so one issued in the same second as the cutoff is refused:
 * the user simply signs in again.
 * @param {number|string} userId
 * @param {number} iatSeconds JWT `iat` claim
 * @param {number} [iatMs] exact issue time in ms, when the token has it
 */
function issuedBeforeCutoff(userId, iatSeconds, iatMs) {
    const id = Number(userId);
    if (!Number.isSafeInteger(id)) return false;
    ensureSync();
    const cutoff = userCutoffs.get(id);
    if (cutoff === undefined) return false;
    if (Number.isFinite(Number(iatMs))) return Number(iatMs) < cutoff;
    if (!Number.isFinite(Number(iatSeconds))) return true; // cannot prove it is newer
    return Number(iatSeconds) * 1000 <= cutoff;
}

/** J17: every token the user holds right now stops working (they sign in again). */
async function cutoffUserTokens(userId) {
    const id = Number(userId);
    if (!Number.isSafeInteger(id)) return;
    const at = new Date();
    userCutoffs.set(id, at.getTime());
    const jti = `${CUTOFF_PREFIX}${id}`;
    const expiresAt = new Date(at.getTime() + CUTOFF_KEEP_MS);
    try {
        await prisma.revokedAccessToken.upsert({ where: { jti }, update: { createdAt: at, expiresAt }, create: { jti, createdAt: at, expiresAt } });
    } catch (error) {
        console.warn(`[auth] could not persist token cutoff: ${error.message}`);
    }
}

/** J17: called on deactivate / reactivate. Other instances follow within SYNC_MS. */
function setUserBlocked(userId, blocked) {
    const id = Number(userId);
    if (!Number.isSafeInteger(id)) return;
    if (blocked) blockedUsers.add(id);
    else blockedUsers.delete(id);
}

/** Test helper: clears the in-memory list and stops the sync timer. */
function _reset() {
    revoked.clear();
    blockedUsers.clear();
    userCutoffs.clear();
    if (syncTimer) clearInterval(syncTimer);
    syncTimer = null;
    lastSync = 0;
}

module.exports = { isRevoked, revoke, isUserBlocked, setUserBlocked, issuedBeforeCutoff, cutoffUserTokens, syncFromDatabase, _reset, _state: () => ({ size: revoked.size, blockedUsers: blockedUsers.size, lastSync }) };
