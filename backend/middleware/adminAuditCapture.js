// J16: records every change an Admin makes (POST, PUT, PATCH, DELETE) in the
// AdminAuditLog table, once the response is sent. Mounted once in app.js
// before all routes; each route's own auth sets req.lmsUser / req.user, which
// is read when the response finishes. Secrets in the body are redacted.
const audit = require("../services/adminAuditService");

function clientIp(req) {
    return req.ip || req.socket?.remoteAddress || null;
}

function adminAuditCapture(req, res, next) {
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
    res.on("finish", () => {
        const user = req.lmsUser || req.user;
        if (!audit.shouldCapture(req, user)) return;
        void audit.recordRequest({
            user,
            method: req.method,
            url: req.originalUrl || req.url,
            statusCode: res.statusCode,
            ip: clientIp(req),
            body: req.body,
        });
    });
    return next();
}

module.exports = adminAuditCapture;
