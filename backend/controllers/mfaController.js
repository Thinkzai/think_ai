// J5: two-factor sign-in endpoints (/api/auth/mfa/*) and the admin reset.
const bcrypt = require("bcryptjs");
const { z } = require("zod");
const prisma = require("../config/database");
const { getTokenSecret, verifyAccessToken } = require("../config/authConfig");
const authTokens = require("../services/authTokenService");
const revocation = require("../services/accessTokenRevocation");
const mfa = require("../services/mfaService");
const { issueSession, publicUser, fail } = require("./authController");

const tokenField = z.string({ required_error: "mfaToken is required." }).trim().min(20, "A valid mfaToken is required.").max(200, "A valid mfaToken is required.");
const codeField = z.string({ required_error: "code is required." }).trim().min(6, "Enter the 6-digit code.").max(20, "Enter the 6-digit code.");

const verifySchema = z.object({ mfaToken: tokenField, code: codeField });
const setupSchema = z.object({ mfaToken: tokenField.optional() });
const enableSchema = z.object({ mfaToken: tokenField.optional(), code: codeField });
const codeSchema = z.object({ code: codeField });
const disableSchema = z.object({ password: z.string({ required_error: "password is required." }).min(1, "password is required.").max(200), code: codeField });

class BadRequest extends Error {
    constructor(zodError) {
        super("validation");
        this.issue = zodError.issues[0];
    }
}

function parse(schema, body) {
    const result = schema.safeParse(body ?? {});
    if (!result.success) throw new BadRequest(result.error);
    return result.data;
}

function handle(label, fn) {
    return async (req, res) => {
        if (!getTokenSecret()) return fail(res, 503, "Authentication is not configured on this server.", "AUTH_NOT_CONFIGURED");
        try {
            await fn(req, res);
        } catch (error) {
            if (error instanceof BadRequest) return fail(res, 400, error.issue.message, "VALIDATION_ERROR", error.issue.path.join(".") || undefined);
            if (error instanceof mfa.MfaError) {
                if (error.extra?.retryAfterSeconds) res.set("Retry-After", String(error.extra.retryAfterSeconds));
                return res.status(error.status).json({ success: false, code: error.code, message: error.message, error: error.message, ...(error.extra || {}) });
            }
            console.error(`[mfa] ${label} failed:`, error);
            return fail(res, 500, "Internal server error occurred.", "INTERNAL_ERROR");
        }
    };
}

const loadUser = (id) => prisma.user.findUnique({ where: { id: Number(id) } });

async function activeUser(id) {
    const user = await loadUser(id);
    if (!user) throw new mfa.MfaError(401, "MFA_TOKEN_INVALID", "This sign-in step has expired. Please sign in again.");
    if (user.status === "INACTIVE") throw new mfa.MfaError(403, "ACCOUNT_INACTIVE", "This account has been deactivated. Contact your administrator.");
    return user;
}

/** The signed-in user from a Bearer token, or null when there is none. */
function bearerUserId(req) {
    const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization || "")?.[1];
    if (!bearer) return null;
    try {
        return verifyAccessToken(bearer).id;
    } catch {
        throw new mfa.MfaError(401, "AUTH_REQUIRED", "Invalid or expired token.");
    }
}

/**
 * Setup can be done signed in (Bearer) or, for a role that must have it,
 * halfway through sign-in with the mfaToken that login returned.
 * @returns {Promise<{ user: object, viaLogin: boolean, mfaToken?: string }>}
 */
async function setupActor(req, mfaToken) {
    if (mfaToken) {
        const row = await authTokens.findOneTimeToken(mfaToken, authTokens.TYPES.MFA_SETUP);
        if (!row) throw new mfa.MfaError(401, "MFA_TOKEN_INVALID", "This sign-in step has expired. Please sign in again.");
        return { user: await activeUser(row.userId), viaLogin: true, mfaToken };
    }
    const id = bearerUserId(req);
    if (!id) throw new mfa.MfaError(401, "AUTH_REQUIRED", "Sign in first, or send the mfaToken from login.");
    return { user: await activeUser(id), viaLogin: false };
}

/** Ends every other session of the user: their sign-in now needs the code. */
async function endOtherSessions(userId) {
    await authTokens.revokeAllForUser(userId, authTokens.TYPES.REFRESH);
    await revocation.cutoffUserTokens(userId);
}

const signedInBody = async (user, extra = {}) => ({
    success: true,
    ...extra,
    ...(await issueSession(user)),
    user: publicUser(user),
});

module.exports = {
    // POST /api/auth/mfa/verify { mfaToken, code } -> tokens
    verify: handle("verify", async (req, res) => {
        const body = parse(verifySchema, req.body);
        const row = await authTokens.findOneTimeToken(body.mfaToken, authTokens.TYPES.MFA_CHALLENGE);
        if (!row) throw new mfa.MfaError(401, "MFA_TOKEN_INVALID", "This sign-in step has expired. Please sign in again.");
        const user = await activeUser(row.userId);

        const result = await mfa.verifyCode(user.id, body.code);
        // Claim the sign-in step only after the code is right; two parallel
        // correct requests cannot both get a session.
        if ((await authTokens.consumeOneTimeToken(body.mfaToken, authTokens.TYPES.MFA_CHALLENGE)) !== user.id) {
            throw new mfa.MfaError(401, "MFA_TOKEN_INVALID", "This sign-in step has expired. Please sign in again.");
        }
        return res.status(200).json(
            await signedInBody(user, {
                message: "Login successful!",
                mfaMethod: result.method,
                backupCodesRemaining: result.backupCodesRemaining,
                ...(result.backupCodesRemaining <= 2 ? { warning: "You are running out of backup codes. Make new ones in your security settings." } : {}),
            })
        );
    }),

    // POST /api/auth/mfa/setup  (Bearer, or { mfaToken } from login)
    setup: handle("setup", async (req, res) => {
        const body = parse(setupSchema, req.body);
        const { user } = await setupActor(req, body.mfaToken);
        const data = await mfa.beginSetup(user);
        return res.status(200).json({
            success: true,
            message: "Scan the QR code with your authenticator app, then send the 6-digit code to /api/auth/mfa/enable.",
            data,
        });
    }),

    // POST /api/auth/mfa/enable { code, mfaToken? } -> backup codes (+ tokens)
    enable: handle("enable", async (req, res) => {
        const body = parse(enableSchema, req.body);
        const actor = await setupActor(req, body.mfaToken);
        const { backupCodes } = await mfa.enable(actor.user.id, body.code);
        if (actor.viaLogin) await authTokens.consumeOneTimeToken(actor.mfaToken, authTokens.TYPES.MFA_SETUP);
        await endOtherSessions(actor.user.id);
        console.info(`[mfa] two-factor sign-in turned on for user ${actor.user.id}`);
        return res.status(200).json(
            await signedInBody(actor.user, {
                message: "Two-factor sign-in is on. Save these backup codes somewhere safe; each works once and they will not be shown again.",
                backupCodes,
            })
        );
    }),

    // GET /api/auth/mfa/status
    status: handle("status", async (req, res) => {
        const id = bearerUserId(req);
        if (!id) throw new mfa.MfaError(401, "AUTH_REQUIRED", "Sign in first.");
        return res.status(200).json({ success: true, data: await mfa.status(await activeUser(id)) });
    }),

    // POST /api/auth/mfa/backup-codes { code } -> new backup codes
    backupCodes: handle("backup-codes", async (req, res) => {
        const id = bearerUserId(req);
        if (!id) throw new mfa.MfaError(401, "AUTH_REQUIRED", "Sign in first.");
        const body = parse(codeSchema, req.body);
        const user = await activeUser(id);
        const { backupCodes } = await mfa.regenerateBackupCodes(user.id, body.code);
        return res.status(200).json({ success: true, message: "New backup codes made. The old ones no longer work.", backupCodes });
    }),

    // POST /api/auth/mfa/disable { password, code }
    disable: handle("disable", async (req, res) => {
        const id = bearerUserId(req);
        if (!id) throw new mfa.MfaError(401, "AUTH_REQUIRED", "Sign in first.");
        const body = parse(disableSchema, req.body);
        const user = await activeUser(id);
        if (mfa.isRequiredFor(user)) {
            throw new mfa.MfaError(403, "MFA_REQUIRED_FOR_ROLE", "Your role must keep two-factor sign-in on. Ask another admin to reset it if you lost your phone.");
        }
        if (!user.password || !(await bcrypt.compare(body.password, user.password))) {
            throw new mfa.MfaError(401, "INVALID_CREDENTIALS", "Password is not right.");
        }
        await mfa.verifyCode(user.id, body.code);
        await mfa.remove(user.id);
        console.info(`[mfa] two-factor sign-in turned off by user ${user.id}`);
        return res.status(200).json({ success: true, message: "Two-factor sign-in is off." });
    }),

    // DELETE /api/v1/users/:id/mfa  (Admin) - lost phone and backup codes
    adminReset: handle("admin reset", async (req, res) => {
        const id = Number(req.params.id);
        const actorId = Number(req.user?.id);
        if (actorId === id) {
            throw new mfa.MfaError(400, "CANNOT_CHANGE_SELF", "You cannot reset your own two-factor sign-in. Use a backup code, or ask another admin.");
        }
        const target = await loadUser(id);
        if (!target) throw new mfa.MfaError(404, "USER_NOT_FOUND", "User not found.");
        if (String(target.role).toUpperCase() === "SUPERADMIN" && String(req.user?.role).toUpperCase() !== "SUPERADMIN") {
            throw new mfa.MfaError(403, "FORBIDDEN", "Only a SuperAdmin can change a SuperAdmin account.");
        }
        const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 300) : null;
        const result = await mfa.remove(id);
        await endOtherSessions(id);
        await prisma.adminAuditLog.create({
            data: { actorId: actorId || null, action: "user.mfa_reset", targetUserId: id, details: { ...result, reason } },
        });
        return res.status(200).json({
            success: true,
            message: result.removed
                ? (mfa.isRequiredFor(target) ? "Two-factor sign-in reset. The user must set it up again at their next sign-in." : "Two-factor sign-in reset.")
                : "This user had no two-factor sign-in.",
            data: { id, ...result, sessionsEnded: true },
        });
    }),
};
