/**
 * Mock auth middleware for the self-contained Forum module.
 *
 * The real Thinkz auth module is intentionally left untouched. Forum requests
 * identify the current user via the `x-user-id` header (or `userId` in the
 * body/query) and fall back to the demo user "u1" when absent.
 */

const User = require("../models/User");
const { getTokenSecret, verifyAccessToken } = require("../../config/authConfig");

const DEFAULT_USER_ID = "u1";

function resolveUserId(req) {
    const headerId = req.headers["x-user-id"];
    const queryId = req.query && req.query.userId;
    const bodyId = req.body && req.body.userId;
    return (headerId || bodyId || queryId || DEFAULT_USER_ID).toString();
}

function attachUser(req, _res, next) {
    const authHeader = req.headers.authorization;
    const secret = getTokenSecret();
    if (secret && authHeader && authHeader.startsWith("Bearer ")) {
        try {
            const decoded = verifyAccessToken(authHeader.slice(7), secret);
            req.user = {
                id: String(decoded.id || decoded.userId || decoded.sub || DEFAULT_USER_ID),
                name: decoded.name || decoded.email || "Signed-in user",
                role: decoded.role || "Learner"
            };
            return next();
        } catch {
            // Keep the Forum module usable in local demo mode when an old token is present.
        }
    }

    req.user = User.findById(resolveUserId(req)) || User.findById(DEFAULT_USER_ID);
    next();
}

module.exports = { attachUser, resolveUserId, DEFAULT_USER_ID };
