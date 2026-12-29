/*
 * RBAC permission gate (TC-003 / TC-013).
 *
 * Use after a strict auth middleware that sets req.lmsUser (role read from the
 * database). Responds 403 PERMISSION_DENIED and audit-logs the denial when the
 * user's role lacks the permission.
 */
const permissionService = require("../services/permissionService");
const { logAccessDenied } = require("../services/auditLogService");

/**
 * J15: permission lookups are cached on the request, so several checks in one
 * request resolve each permission once. req.can(permission) uses the cache.
 */
function permissionCache(req, role) {
    if (!req.rbac || req.rbac.role !== role) {
        const cache = new Map();
        req.rbac = { role, cache };
        req.can = (permission) => {
            if (!cache.has(permission)) cache.set(permission, permissionService.hasPermission(role, permission));
            return cache.get(permission);
        };
    }
    return req.can;
}

function requirePermission(permission) {
    return (req, res, next) => {
        const user = req.lmsUser || req.user;
        if (!user) {
            return res.status(401).json({ success: false, code: "AUTH_REQUIRED", message: "Please sign in to continue." });
        }
        // Picks up matrix changes made on another server; synchronous when the
        // in-memory copy is fresh (always, without persistence).
        if (permissionService.needsRefresh()) {
            return permissionService.ensureFresh().then(() => check(req, res, next, user));
        }
        return check(req, res, next, user);
    };

    function check(req, res, next, user) {
        if (!permissionCache(req, user.role)(permission)) {
            logAccessDenied({ actorRole: user.role, targetUserId: user.id, route: req.originalUrl, requiredRoles: [permission] });
            return res.status(403).json({
                success: false,
                code: "PERMISSION_DENIED",
                message: `Your role does not have the "${permission}" permission.`,
                requiredPermission: permission,
            });
        }
        return next();
    }
}

module.exports = requirePermission;
