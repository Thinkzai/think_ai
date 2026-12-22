const { getTokenSecret, isDemoAuthEnabled, verifyAccessToken } = require("../config/authConfig");

function authenticateToken(req, res, next) {
  const authHeader = req.headers["authorization"];
  const token = authHeader && authHeader.split(" ")[1];

  // Demo identity headers are only trusted when ALLOW_DEMO_AUTH=true.
  const demoRole = isDemoAuthEnabled() ? req.headers["x-demo-role"] : undefined;
  const demoUserId = req.headers["x-demo-user-id"];

  if (token) {
    const secret = getTokenSecret();
    if (!secret) {
      return res.status(503).json({ success: false, code: "AUTH_NOT_CONFIGURED", message: "Authentication is not configured on this server." });
    }
    let user;
    try {
      user = verifyAccessToken(token, secret);
    } catch {
      return res.status(401).json({ success: false, message: "Invalid or expired token" });
    }
    req.user = user;
    next();
  } else if (demoRole) {
    req.user = {
      id: demoUserId || "demo-user-1",
      role: demoRole
    };
    next();
  } else {
    return res.status(401).json({ success: false, message: "Authentication required: Missing token" });
  }
}

module.exports = authenticateToken;
