/*
 * Single source of truth for API token signing/verification.
 *
 * Every component that issues or verifies user JWTs must use getTokenSecret()
 * so tokens from /api/auth/login work on every route (legacy, LMS, forum,
 * studio, sockets). There is deliberately no hard-coded fallback secret.
 */

const TOKEN_ALGORITHM = "HS256";

function getTokenSecret() {
    return process.env.ACCESS_TOKEN_SECRET || process.env.JWT_SECRET || null;
}

/**
 * Demo/mock identity headers (x-demo-role, x-demo-user-id) let a caller claim
 * any role without a token. They are honoured ONLY when ALLOW_DEMO_AUTH=true,
 * which must never be set in production.
 */
function isDemoAuthEnabled() {
    return process.env.ALLOW_DEMO_AUTH === "true";
}

/**
 * Verifies a user access token and rejects tokens revoked by logout (J7).
 * Throws on an invalid, expired or revoked token; returns the claims otherwise.
 * @param {string} token
 * @param {string} [secret]
 */
function verifyAccessToken(token, secret = getTokenSecret()) {
    const jwt = require("jsonwebtoken");
    const claims = jwt.verify(token, secret, { algorithms: [TOKEN_ALGORITHM] });
    const revocation = require("../services/accessTokenRevocation");
    if (claims && claims.jti && revocation.isRevoked(claims.jti)) {
        const error = new Error("Token has been revoked");
        error.name = "TokenRevokedError";
        throw error;
    }
    // J17: a deactivated account's tokens stop working immediately.
    const userId = claims && (claims.id ?? claims.userId ?? claims.sub);
    if (userId !== undefined && revocation.isUserBlocked(userId)) {
        const error = new Error("Account has been deactivated");
        error.name = "TokenRevokedError";
        throw error;
    }
    // J17: tokens issued before a role change must be refreshed by signing in again.
    if (userId !== undefined && revocation.issuedBeforeCutoff(userId, claims.iat, claims.iatMs)) {
        const error = new Error("Token was issued before an account change. Please sign in again.");
        error.name = "TokenRevokedError";
        throw error;
    }
    return claims;
}

module.exports = { TOKEN_ALGORITHM, getTokenSecret, isDemoAuthEnabled, verifyAccessToken };
