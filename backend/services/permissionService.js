/*
 * Role permission matrix (TC-013).
 *
 * Effective permission for a role is resolved in this order:
 *   1. an explicit per-role OVERRIDE ("allow" | "deny") always wins;
 *   2. otherwise a DIRECT grant to the role;
 *   3. otherwise INHERITED: a senior role inherits the direct grants of every
 *      junior role in ROLE_HIERARCHY (Admin > Instructor > TA > Learner).
 *
 * Overrides apply only to the role they are set on, so a child (junior) role
 * can be switched off (e.g. deny copilot:access for Learner) while its parents
 * keep the permission through their own inheritance.
 *
 * Every grant/override change is written to the audit log.
 *
 * J15: with persistence on (server.js calls enablePersistence()), admin changes
 * are stored in the RbacSetting table (only differences from the defaults
 * below) and every change is written to AdminAuditLog. Permission checks stay
 * synchronous: they read an in-memory copy that is reloaded from the database
 * every RBAC_SYNC_MS (default 5 s) and right after each change, so all server
 * instances agree within a few seconds. Without persistence (unit tests) the
 * matrix is in-memory only, exactly as before.
 */
const { ROLE_HIERARCHY } = require("../config/roleHierarchy");
const { logPermissionChange } = require("./auditLogService");
const prisma = require("../config/database");

const PERMISSIONS = Object.freeze([
    "view_courses",
    "edit_courses",
    "delete_courses",
    "view_users",
    "edit_users",
    "assign_roles",
    "view_assessments",
    "grade_assessments",
    "view_audit_log",
    "export_audit_log",
    "manage_notifications",
    "copilot:access",
]);

const DEFAULT_GRANTS = Object.freeze({
    Admin: [
        "view_courses", "edit_courses", "delete_courses",
        "view_users", "edit_users", "assign_roles",
        "view_assessments", "grade_assessments",
        "view_audit_log", "export_audit_log",
        "manage_notifications",
    ],
    Instructor: [
        "view_courses", "edit_courses",
        "view_users",
        "view_assessments", "grade_assessments",
        "manage_notifications",
    ],
    // Client community moderator (forum permissions live in config/forum.config.js).
    Moderator: ["view_courses", "view_users", "view_audit_log", "manage_notifications"],
    TA: ["view_courses", "view_users", "view_assessments", "grade_assessments"],
    // copilot:access is granted at the most junior level, so every role above
    // Learner inherits it.
    Learner: ["view_courses", "view_assessments", "manage_notifications", "copilot:access"],
});

let grants = clone(DEFAULT_GRANTS);
let overrides = {}; // { [role]: { [permission]: "allow" | "deny" } }

function clone(source) {
    return Object.fromEntries(Object.entries(source).map(([role, list]) => [role, [...list]]));
}

const KNOWN_ROLES = () => Object.keys(grants);

/** Maps DB/JWT role spellings ("ADMIN", "superadmin", "ta") onto matrix roles. */
function normalizeRole(role) {
    if (!role) return null;
    const value = String(role).trim().toLowerCase();
    if (value === "superadmin") return "Admin";
    return KNOWN_ROLES().find((known) => known.toLowerCase() === value) || null;
}

function isKnownPermission(permission) {
    return PERMISSIONS.includes(permission);
}

function hasDirectGrant(role, permission, state = { grants, overrides }) {
    return (state.grants[role] || []).includes(permission);
}

/** Roles strictly junior to `role` in the hierarchy (empty if not in it). */
function juniorRoles(role) {
    const index = ROLE_HIERARCHY.indexOf(role);
    return index === -1 ? [] : ROLE_HIERARCHY.slice(index + 1);
}

/**
 * Explains how a role's permission was decided.
 * @returns {{ allowed: boolean, source: "override"|"direct"|"inherited"|"none", from?: string }}
 */
function resolve(role, permission, state = { grants, overrides }) {
    const normalized = normalizeRole(role);
    if (!normalized || !isKnownPermission(permission)) return { allowed: false, source: "none" };

    const override = state.overrides[normalized]?.[permission];
    if (override) return { allowed: override === "allow", source: "override" };

    if (hasDirectGrant(normalized, permission, state)) return { allowed: true, source: "direct" };

    const from = juniorRoles(normalized).find((junior) => hasDirectGrant(junior, permission, state));
    if (from) return { allowed: true, source: "inherited", from };

    return { allowed: false, source: "none" };
}

function hasPermission(role, permission) {
    return resolve(role, permission).allowed;
}

/** Assign or remove a direct grant (the existing matrix toggle). */
function setGrant(role, permission, granted, actorRole) {
    const normalized = normalizeRole(role);
    if (!normalized) return { error: "ROLE_NOT_FOUND" };
    if (!isKnownPermission(permission)) return { error: "UNKNOWN_PERMISSION" };

    const current = new Set(grants[normalized]);
    granted ? current.add(permission) : current.delete(permission);
    grants[normalized] = [...current];

    const auditEntry = logPermissionChange({ actorRole, role: normalized, permission, granted: Boolean(granted) });
    return { role: normalized, permission, granted: Boolean(granted), auditEntry };
}

/**
 * Set ("allow" | "deny") or clear (null) a per-role override.
 */
function setOverride(role, permission, effect, actorRole) {
    const normalized = normalizeRole(role);
    if (!normalized) return { error: "ROLE_NOT_FOUND" };
    if (!isKnownPermission(permission)) return { error: "UNKNOWN_PERMISSION" };
    if (effect !== null && effect !== "allow" && effect !== "deny") return { error: "INVALID_EFFECT" };

    overrides[normalized] = { ...(overrides[normalized] || {}) };
    if (effect === null) delete overrides[normalized][permission];
    else overrides[normalized][permission] = effect;

    const effective = hasPermission(normalized, permission);
    const auditEntry = logPermissionChange({
        actorRole,
        role: normalized,
        permission: `${permission} (override: ${effect || "cleared"})`,
        granted: effective,
    });
    return { role: normalized, permission, effect, effective, auditEntry };
}

/** Full matrix incl. the effective (resolved) permission set per role. */
function getMatrix() {
    const effective = Object.fromEntries(
        KNOWN_ROLES().map((role) => [role, PERMISSIONS.filter((p) => hasPermission(role, p))])
    );
    return {
        permissions: [...PERMISSIONS],
        grants: clone(grants),
        overrides: JSON.parse(JSON.stringify(overrides)),
        effective,
        inheritance: [...ROLE_HIERARCHY],
    };
}

/** Test seam: restore defaults. */
function resetForTests() {
    grants = clone(DEFAULT_GRANTS);
    overrides = {};
    persistence = false;
    lastLoadedAt = 0;
    lastChangedAt = null;
    loading = null;
    if (syncTimer) clearInterval(syncTimer);
    syncTimer = null;
}

// ================================================================ J15: persistence

let persistence = false;
let lastLoadedAt = 0;
let lastChangedAt = null;
let loading = null;
let syncTimer = null;
let warnedLoad = false;
const SYNC_MS = () => Number(process.env.RBAC_SYNC_MS) || 5000;

class RbacError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

const ERROR_STATUS = {
    ROLE_NOT_FOUND: [404, "Role not found."],
    UNKNOWN_PERMISSION: [400, "Unknown permission."],
    INVALID_EFFECT: [400, 'effect must be "allow", "deny" or null.'],
};

/** Builds grants/overrides from the defaults plus stored rows. */
function buildState(rows) {
    const nextGrants = clone(DEFAULT_GRANTS);
    const nextOverrides = {};
    for (const row of rows) {
        const role = normalizeRole(row.role);
        if (!role || !isKnownPermission(row.permission)) continue; // stale row (permission removed from code)
        if (row.granted !== null && row.granted !== undefined) {
            const set = new Set(nextGrants[role]);
            row.granted ? set.add(row.permission) : set.delete(row.permission);
            nextGrants[role] = [...set];
        }
        if (row.effect === "allow" || row.effect === "deny") {
            nextOverrides[role] = { ...(nextOverrides[role] || {}), [row.permission]: row.effect };
        }
    }
    return { grants: nextGrants, overrides: nextOverrides };
}

/** Reloads the matrix from the database. Keeps the current copy on failure. */
async function loadFromDatabase() {
    if (!persistence) return false;
    if (loading) return loading;
    loading = (async () => {
        try {
            const rows = await prisma.rbacSetting.findMany();
            const next = buildState(rows);
            grants = next.grants;
            overrides = next.overrides;
            lastChangedAt = rows.reduce((max, r) => (!max || r.updatedAt > max ? r.updatedAt : max), null);
            lastLoadedAt = Date.now();
            warnedLoad = false;
            return true;
        } catch (error) {
            if (!warnedLoad) console.warn(`[rbac] could not load the permission matrix: ${error.message}`);
            warnedLoad = true;
            lastLoadedAt = Date.now(); // retry after the next sync interval, not on every request
            return false;
        } finally {
            loading = null;
        }
    })();
    return loading;
}

/** Reloads when the copy is older than RBAC_SYNC_MS (or always with force). */
async function ensureFresh({ force = false } = {}) {
    if (!persistence) return;
    if (force || Date.now() - lastLoadedAt >= SYNC_MS()) await loadFromDatabase();
}

/** Turns on database storage (server.js). Loads now and keeps in sync. */
async function enablePersistence({ sync = true } = {}) {
    if (!prisma.rbacSetting) return false;
    persistence = true;
    const loaded = await loadFromDatabase();
    if (sync && !syncTimer) {
        syncTimer = setInterval(() => loadFromDatabase().catch(() => {}), SYNC_MS());
        if (syncTimer.unref) syncTimer.unref();
    }
    return loaded;
}

const isPersistent = () => persistence;
const needsRefresh = () => persistence && Date.now() - lastLoadedAt >= SYNC_MS();

function stateWith(role, permission, { granted, effect }) {
    const next = { grants: clone(grants), overrides: JSON.parse(JSON.stringify(overrides)) };
    if (granted !== undefined) {
        const set = new Set(next.grants[role]);
        granted ? set.add(permission) : set.delete(permission);
        next.grants[role] = [...set];
    }
    if (effect !== undefined) {
        next.overrides[role] = { ...(next.overrides[role] || {}) };
        if (effect === null) delete next.overrides[role][permission];
        else next.overrides[role][permission] = effect;
    }
    return next;
}

/** A snapshot of one cell: direct grant, override, and the decided result. */
function cell(role, permission, state = { grants, overrides }) {
    return {
        granted: hasDirectGrant(role, permission, state),
        effect: state.overrides[role]?.[permission] || null,
        ...resolve(role, permission, state),
    };
}

/**
 * J15: changes one cell of the matrix (direct grant and/or override), stores
 * it, and writes the audit log.
 * @param {{ role, permission, granted?: boolean, effect?: "allow"|"deny"|null, actor: { id?, role? }, reason?: string }} change
 */
async function applyChange({ role, permission, granted, effect, actor = {}, reason = null }) {
    const normalized = normalizeRole(role);
    if (!normalized) throw new RbacError(404, "ROLE_NOT_FOUND", ERROR_STATUS.ROLE_NOT_FOUND[1]);
    if (!isKnownPermission(permission)) throw new RbacError(400, "UNKNOWN_PERMISSION", ERROR_STATUS.UNKNOWN_PERMISSION[1]);
    if (granted !== undefined && typeof granted !== "boolean") throw new RbacError(400, "VALIDATION_ERROR", "granted must be true or false.");
    if (effect !== undefined && effect !== null && effect !== "allow" && effect !== "deny") throw new RbacError(400, "INVALID_EFFECT", ERROR_STATUS.INVALID_EFFECT[1]);
    if (granted === undefined && effect === undefined) throw new RbacError(400, "VALIDATION_ERROR", 'Send "granted" (true/false) or "effect" ("allow" | "deny" | null).');

    await ensureFresh({ force: true });
    const before = cell(normalized, permission);
    const nextState = stateWith(normalized, permission, { granted, effect });
    const after = cell(normalized, permission, nextState);

    // Never let a change take away the admins' own access to this screen.
    if (!resolve("Admin", "assign_roles", nextState).allowed) {
        throw new RbacError(409, "RBAC_LOCKOUT", 'This change would remove "assign_roles" from Admin, and no one could manage roles any more.');
    }

    const changed = before.granted !== after.granted || before.effect !== after.effect;
    let auditEntry = null;

    if (persistence) {
        if (changed) {
            const defaultGranted = (DEFAULT_GRANTS[normalized] || []).includes(permission);
            const existing = await prisma.rbacSetting.findUnique({ where: { role_permission: { role: normalized, permission } } });
            const rowGranted = granted === undefined ? existing?.granted ?? null : granted === defaultGranted ? null : granted;
            const rowEffect = effect === undefined ? existing?.effect ?? null : effect;
            const actorId = Number(actor.id) || null;
            const write =
                rowGranted === null && rowEffect === null
                    ? prisma.rbacSetting.deleteMany({ where: { role: normalized, permission } })
                    : prisma.rbacSetting.upsert({
                          where: { role_permission: { role: normalized, permission } },
                          create: { role: normalized, permission, granted: rowGranted, effect: rowEffect, updatedById: actorId },
                          update: { granted: rowGranted, effect: rowEffect, updatedById: actorId },
                      });
            const audit = prisma.adminAuditLog.create({
                data: {
                    actorId,
                    action: effect !== undefined ? "rbac.override" : "rbac.grant",
                    targetUserId: null,
                    details: { role: normalized, permission, before, after, reason: reason || null, actorRole: actor.role || null },
                },
            });
            const [, saved] = await prisma.$transaction([write, audit]);
            auditEntry = saved;
            await loadFromDatabase();
        }
    } else {
        grants = nextState.grants;
        overrides = nextState.overrides;
    }

    // The existing in-memory audit trail (GET /api/audit-logs) keeps working.
    if (changed) {
        const legacy = logPermissionChange({
            actorRole: actor.role,
            role: normalized,
            permission: effect !== undefined ? `${permission} (override: ${effect || "cleared"})` : permission,
            granted: after.allowed,
        });
        auditEntry = auditEntry || legacy;
    }

    return { role: normalized, permission, changed, before, after, effective: after.allowed, resolution: resolve(normalized, permission), auditEntry };
}

/** J15: how inheritance works, per role. */
function getInheritance() {
    const roles = KNOWN_ROLES();
    return {
        hierarchy: [...ROLE_HIERARCHY],
        rule: "A role has its own direct grants plus every direct grant of the roles below it in the hierarchy. An override on a role always wins, and applies to that role only.",
        roles: roles.map((role) => {
            const level = ROLE_HIERARCHY.indexOf(role);
            const resolved = PERMISSIONS.map((permission) => ({ permission, ...resolve(role, permission) }));
            return {
                role,
                level: level === -1 ? null : level,
                inheritsFrom: juniorRoles(role),
                inheritedBy: level === -1 ? [] : ROLE_HIERARCHY.slice(0, level),
                direct: resolved.filter((r) => r.source === "direct").map((r) => r.permission),
                inherited: resolved.filter((r) => r.source === "inherited").map((r) => ({ permission: r.permission, from: r.from })),
                overrides: Object.entries(overrides[role] || {}).map(([permission, effect]) => ({ permission, effect })),
                effective: resolved.filter((r) => r.allowed).map((r) => r.permission),
            };
        }),
        outsideHierarchy: roles.filter((role) => !ROLE_HIERARCHY.includes(role)),
    };
}

/** J15: recent matrix changes, newest first. */
async function getHistory({ limit = 50 } = {}) {
    if (persistence) {
        const rows = await prisma.adminAuditLog.findMany({
            where: { action: { in: ["rbac.grant", "rbac.override"] } },
            orderBy: { id: "desc" },
            take: limit,
        });
        return rows.map((r) => ({ id: r.id, action: r.action, actorId: r.actorId, ...(r.details || {}), createdAt: r.createdAt }));
    }
    const { getEntries } = require("./auditLogService");
    return getEntries().filter((e) => e.action === "PERMISSION_CHANGE").slice(-limit).reverse();
}

const meta = () => ({ persisted: persistence, lastChangedAt: lastChangedAt ? new Date(lastChangedAt).toISOString() : null, loadedAt: lastLoadedAt ? new Date(lastLoadedAt).toISOString() : null });

module.exports = {
    PERMISSIONS,
    normalizeRole,
    isKnownPermission,
    resolve,
    hasPermission,
    setGrant,
    setOverride,
    getMatrix,
    resetForTests,
    // J15
    DEFAULT_GRANTS,
    RbacError,
    applyChange,
    getInheritance,
    getHistory,
    ensureFresh,
    enablePersistence,
    loadFromDatabase,
    isPersistent,
    needsRefresh,
    meta,
};
