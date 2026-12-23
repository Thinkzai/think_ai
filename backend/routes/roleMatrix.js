const express = require("express");
const router = express.Router();
const { roles } = require("../data/roles");
const requireRole = require("../middleware/requireRole");
const permissionService = require("../services/permissionService");

/**
 * GET /api/roles/matrix
 * Returns the full RBAC permission matrix: all roles, all permissions, direct
 * grants, per-role overrides and the effective (inherited) permissions.
 * Consumed by frontend/src/components/RBACMatrix.jsx
 */
router.get("/matrix", requireRole(["Admin"]), (req, res) => {
  const matrix = permissionService.getMatrix();
  res.status(200).json({ success: true, roles, ...matrix });
});

const notFound = (res, error) =>
  error === "ROLE_NOT_FOUND"
    ? res.status(404).json({ success: false, message: "Role not found" })
    : res.status(400).json({ success: false, code: error, message: error === "UNKNOWN_PERMISSION" ? "Unknown permission" : "effect must be \"allow\", \"deny\" or null" });

/**
 * PATCH /api/roles/:role/permissions/:permission
 * Grants or revokes a permission for a role.
 * Body: { granted: true|false }
 */
router.patch("/:role/permissions/:permission", requireRole(["Admin"]), (req, res) => {
  const { role, permission } = req.params;
  if (typeof req.body?.granted !== "boolean") {
    return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: "granted must be a boolean" });
  }
  const result = permissionService.setGrant(role, permission, req.body?.granted, req.user.role);
  if (result.error) return notFound(res, result.error);
  res.status(200).json({ success: true, ...result });
});

/**
 * PUT /api/roles/:role/overrides/:permission
 * Overrides a role's effective permission regardless of inheritance.
 * Body: { effect: "allow" | "deny" | null }   (null clears the override)
 */
router.put("/:role/overrides/:permission", requireRole(["Admin"]), (req, res) => {
  const { role, permission } = req.params;
  const effect = req.body?.effect === undefined ? undefined : req.body.effect;
  const result = permissionService.setOverride(role, permission, effect === undefined ? "__missing__" : effect, req.user.role);
  if (result.error) return notFound(res, result.error);
  res.status(200).json({ success: true, ...result });
});

module.exports = router;
