// J9: identifies the caller when a Bearer token is sent, and lets anonymous
// requests through. Used by public catalog routes that show more to staff.
// An invalid or revoked token is still a 401 (the caller meant to sign in).
const { authenticateToken } = require("./lmsLegacyAccess");

function optionalAuth(req, res, next) {
    if (!/^Bearer\s+\S+/i.test(req.headers.authorization || "")) return next();
    return authenticateToken(req, res, next);
}

module.exports = { optionalAuth };
