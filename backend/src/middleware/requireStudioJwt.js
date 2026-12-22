const jwt = require("jsonwebtoken");
const { TOKEN_ALGORITHM, getTokenSecret } = require("../../config/authConfig");

/** Strict authentication for external-provider credentials. Unlike local Forum
 * demo routes, this never falls back to a demo identity. */
module.exports = function requireStudioJwt(req, res, next) {
    const authorization = req.headers.authorization || "";
    if (!authorization.startsWith("Bearer ")) {
        return res.status(401).json({ success: false, message: "A valid login token is required" });
    }
    const secret = getTokenSecret();
    if (!secret) {
        return res.status(503).json({ success: false, message: "Authentication is not configured on this server." });
    }
    try {
        // Same secret as /api/auth/login (see config/authConfig.js).
        const decoded = jwt.verify(authorization.slice(7), secret, { algorithms: [TOKEN_ALGORITHM] });
        req.user = {
            id: String(decoded.id || decoded.userId || decoded.sub),
            name: decoded.name || decoded.email || "Participant",
            email: decoded.email,
            role: decoded.role || "Learner",
        };
        return next();
    } catch {
        return res.status(401).json({ success: false, message: "Login token is invalid or expired" });
    }
};
