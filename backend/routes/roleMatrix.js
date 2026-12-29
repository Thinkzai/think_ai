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
router.get("/matrix", requireRole(["Admin"]), async (req, res) => {
  await permissionService.ensureFresh();
  const matrix = permissionService.getMatrix();
  res.status(200).json({ success: true, roles, ...matrix });
});

const failed = (res, error) => {
  if (error instanceof permissionService.RbacError) {
    return res.status(error.status).json({ success: false, code: error.code, message: error.status === 404 ? "Role not found" : error.message });
  }
  console.error("[rbac] /api/roles change failed:", error);
  return res.status(500).json({ success: false, code: "INTERNAL_ERROR", message: "Something went wrong. Please try again." });
};

const actorOf = (req) => ({ id: req.user?.id, role: req.user?.role });

/**
 * PATCH /api/roles/:role/permissions/:permission
 * Grants or revokes a permission for a role (saved + audit-logged, J15).
 * Body: { granted: true|false, reason? }
 */
router.patch("/:role/permissions/:permission", requireRole(["Admin"]), async (req, res) => {
  const { role, permission } = req.params;
  try {
    const result = await permissionService.applyChange({ role, permission, granted: req.body?.granted, actor: actorOf(req), reason: req.body?.reason });
    res.status(200).json({ success: true, ...result, granted: req.body.granted });
  } catch (error) {
    failed(res, error);
  }
});

/**
 * PUT /api/roles/:role/overrides/:permission
 * Overrides a role's effective permission regardless of inheritance.
 * Body: { effect: "allow" | "deny" | null, reason? }   (null clears the override)
 */
router.put("/:role/overrides/:permission", requireRole(["Admin"]), async (req, res) => {
  const { role, permission } = req.params;
  const effect = req.body?.effect === undefined ? "__missing__" : req.body.effect;
  try {
    const result = await permissionService.applyChange({ role, permission, effect, actor: actorOf(req), reason: req.body?.reason });
    res.status(200).json({ success: true, ...result, effect });
  } catch (error) {
    failed(res, error);
  }
});

module.exports = router;
