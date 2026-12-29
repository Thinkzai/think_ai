const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const prisma = require('../config/database');
const { TOKEN_ALGORITHM, getTokenSecret, verifyAccessToken } = require('../config/authConfig');
const authTokens = require('../services/authTokenService');
const accessTokenRevocation = require('../services/accessTokenRevocation');
const { sendEmail } = require('../services/notificationService');
const mfa = require('../services/mfaService');

const TOKEN_TTL = process.env.JWT_EXPIRES_IN || '12h';

// J7: bcrypt cost 12 for new and changed passwords. Older hashes (cost 10)
// are upgraded the next time that user signs in.
const BCRYPT_COST = 12;

// Used when the email is unknown so response time doesn't reveal which
// accounts exist.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer-not-a-password', BCRYPT_COST);

const emailField = z.string().trim().toLowerCase().email('A valid email is required.');
const newPasswordField = z.string().min(8, 'Password must be at least 8 characters long.').max(200);
const tokenField = z.string().trim().min(20, 'A valid token is required.').max(200, 'A valid token is required.');

const credentialsSchema = z.object({
    email: emailField,
    password: z.string().min(1, 'Password is required.').max(200)
});

const registerSchema = z.object({
    email: emailField,
    password: newPasswordField,
    name: z.string().trim().min(1).max(120).optional()
});

const publicUser = (user) => ({
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    emailVerified: Boolean(user.emailVerifiedAt)
});

// Both `message` (web/mobile) and `error` (legacy callers) carry the reason.
const fail = (res, status, message, code, field) =>
    res.status(status).json({ success: false, ...(code ? { code } : {}), message, error: message, ...(field ? { field } : {}) });

const failValidation = (res, zodError) => {
    const issue = zodError.issues[0];
    return fail(res, 400, issue.message, 'VALIDATION_ERROR', issue.path.join('.') || undefined);
};

const appUrl = () =>
    (process.env.APP_URL || process.env.LMS_APP_URL || 'http://localhost:5173').replace(/\/+$/, '');

/** Short-lived access JWT. `jti` lets logout revoke this exact token. */
function issueToken(user) {
    const secret = getTokenSecret();
    if (!secret) return null;
    return jwt.sign(
        // iatMs: exact issue time, so a role change or deactivation in the same
        // second as sign-in still invalidates this token (J17).
        { id: user.id, email: user.email, role: user.role, name: user.name, iatMs: Date.now() },
        secret,
        { algorithm: TOKEN_ALGORITHM, expiresIn: TOKEN_TTL, jwtid: crypto.randomUUID() }
    );
}

/** Access token + rotating refresh token for a signed-in user. */
async function issueSession(user, familyId) {
    const refresh = await authTokens.issueRefreshToken(user.id, familyId);
    return {
        token: issueToken(user),
        refreshToken: refresh.refreshToken,
        refreshTokenExpiresAt: refresh.expiresAt.toISOString()
    };
}

/** Sends the email-verification link. Never throws. */
async function sendVerificationEmail(user) {
    try {
        const { token } = await authTokens.createOneTimeToken(user.id, authTokens.TYPES.EMAIL_VERIFY);
        const link = `${appUrl()}/verify-email?token=${encodeURIComponent(token)}`;
        await sendEmail({
            to: user.email,
            subject: 'Verify your Thinkz AI email',
            text: `Hi ${user.name || 'there'},\n\nPlease confirm your email address by opening this link (valid for 24 hours):\n${link}\n\nIf you did not create this account, you can ignore this email.`,
            html: `<p>Hi ${escapeHtml(user.name || 'there')},</p><p>Please confirm your email address (link valid for 24 hours):</p><p><a href="${link}">Verify my email</a></p><p>If you did not create this account, you can ignore this email.</p>`
        });
        return true;
    } catch (error) {
        console.warn(`[auth] verification email failed for user ${user.id}: ${error.message}`);
        return false;
    }
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// POST /api/auth/register  (always creates a Learner account)
exports.register = async (req, res) => {
    const parsed = registerSchema.safeParse(req.body ?? {});
    if (!parsed.success) return failValidation(res, parsed.error);

    if (!getTokenSecret()) return fail(res, 503, 'Authentication is not configured on this server.', 'AUTH_NOT_CONFIGURED');

    const { email, password, name } = parsed.data;

    try {
        const existingUser = await prisma.user.findUnique({ where: { email } });
        if (existingUser) return fail(res, 409, 'An account with this email already exists.', 'EMAIL_TAKEN');

        const user = await prisma.user.create({
            data: {
                email,
                password: await bcrypt.hash(password, BCRYPT_COST),
                name: name || null,
                role: 'Learner'
            }
        });

        const session = await issueSession(user);
        const verificationEmailSent = await sendVerificationEmail(user);

        return res.status(201).json({
            success: true,
            message: 'User registered successfully!',
            ...session,
            verificationEmailSent,
            user: publicUser(user)
        });
    } catch (error) {
        console.error('Registration error:', error.message);
        return fail(res, 500, 'Internal server error occurred.');
    }
};

// POST /api/auth/login
exports.login = async (req, res) => {
    const parsed = credentialsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return failValidation(res, parsed.error);

    if (!getTokenSecret()) return fail(res, 503, 'Authentication is not configured on this server.', 'AUTH_NOT_CONFIGURED');

    const { email, password } = parsed.data;

    try {
        const user = await prisma.user.findUnique({ where: { email } });

        // Always run one bcrypt comparison; accounts with no password set
        // (empty default) can never log in.
        const hash = user && user.password ? user.password : DUMMY_HASH;
        const passwordOk = await bcrypt.compare(password, hash);

        if (!user || !user.password || !passwordOk) {
            return fail(res, 401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
        }

        // BUG_M03_003: deactivated accounts cannot sign in.
        if (user.status === 'INACTIVE') {
            return fail(res, 403, 'This account has been deactivated. Contact your administrator.', 'ACCOUNT_INACTIVE');
        }

        // Upgrade older, weaker hashes to the current cost.
        if (bcrypt.getRounds(user.password) < BCRYPT_COST) {
            prisma.user.update({ where: { id: user.id }, data: { password: await bcrypt.hash(password, BCRYPT_COST) } })
                .catch((error) => console.warn(`[auth] rehash failed for user ${user.id}: ${error.message}`));
        }

        // J5: second step. No access or refresh token until it is done.
        const second = await mfa.loginRequirement(user);
        if (second) return res.status(200).json(await mfaStepResponse(user, second));

        return res.status(200).json({
            success: true,
            message: 'Login successful!',
            ...(await issueSession(user)),
            user: publicUser(user)
        });
    } catch (error) {
        if (error instanceof mfa.MfaError) return fail(res, error.status, error.message, error.code);
        console.error('Login error:', error.message);
        return fail(res, 500, 'Internal server error occurred.');
    }
};

/** J5: what login returns when a code (or first-time setup) is still needed. */
async function mfaStepResponse(user, step) {
    const type = step === 'verify' ? authTokens.TYPES.MFA_CHALLENGE : authTokens.TYPES.MFA_SETUP;
    const { token, expiresAt } = await authTokens.createOneTimeToken(user.id, type);
    return step === 'verify'
        ? {
            success: true,
            mfaRequired: true,
            message: 'Enter the 6-digit code from your authenticator app.',
            mfaToken: token,
            mfaTokenExpiresAt: expiresAt.toISOString(),
            methods: ['totp', 'backup_code'],
            next: 'POST /api/auth/mfa/verify'
        }
        : {
            success: true,
            mfaSetupRequired: true,
            message: 'Your role needs two-factor sign-in. Set it up to continue.',
            mfaToken: token,
            mfaTokenExpiresAt: expiresAt.toISOString(),
            next: 'POST /api/auth/mfa/setup, then POST /api/auth/mfa/enable'
        };
}

// POST /api/auth/refresh-token  { refreshToken }
exports.refreshToken = async (req, res) => {
    const parsed = z.object({ refreshToken: tokenField }).safeParse(req.body ?? {});
    if (!parsed.success) return failValidation(res, parsed.error);

    if (!getTokenSecret()) return fail(res, 503, 'Authentication is not configured on this server.', 'AUTH_NOT_CONFIGURED');

    try {
        const rotated = await authTokens.rotateRefreshToken(parsed.data.refreshToken);
        if (rotated.error === 'REUSED') {
            return fail(res, 401, 'This session was ended for safety. Please sign in again.', 'REFRESH_TOKEN_REUSED');
        }
        if (rotated.error) return fail(res, 401, 'Your session has expired. Please sign in again.', 'INVALID_REFRESH_TOKEN');

        const user = await prisma.user.findUnique({ where: { id: rotated.userId } });
        if (!user || user.status === 'INACTIVE') {
            await authTokens.revokeRefreshToken(rotated.refreshToken);
            return fail(res, 403, 'This account is not active. Contact your administrator.', 'ACCOUNT_INACTIVE');
        }

        // J5: a session from before two-factor became required cannot be
        // extended; the user signs in again and sets it up.
        if ((await mfa.loginRequirement(user)) === 'setup') {
            await authTokens.revokeRefreshToken(rotated.refreshToken);
            return fail(res, 401, 'Two-factor sign-in is now required for your account. Please sign in again.', 'MFA_SETUP_REQUIRED');
        }

        return res.status(200).json({
            success: true,
            message: 'Token refreshed.',
            token: issueToken(user),
            refreshToken: rotated.refreshToken,
            refreshTokenExpiresAt: rotated.expiresAt.toISOString(),
            user: publicUser(user)
        });
    } catch (error) {
        console.error('Refresh token error:', error.message);
        return fail(res, 500, 'Internal server error occurred.');
    }
};

// POST /api/auth/logout  (Bearer access token and/or { refreshToken })
exports.logout = async (req, res) => {
    const parsed = z.object({ refreshToken: tokenField.optional() }).safeParse(req.body ?? {});
    if (!parsed.success) return failValidation(res, parsed.error);

    const bearer = /^Bearer (.+)$/i.exec(req.headers.authorization || '')?.[1];
    if (!bearer && !parsed.data.refreshToken) {
        return fail(res, 400, 'Send the access token (Authorization: Bearer) or a refreshToken.', 'VALIDATION_ERROR');
    }

    try {
        if (bearer) {
            try {
                const claims = verifyAccessToken(bearer);
                await accessTokenRevocation.revoke(claims.jti, claims.exp);
            } catch {
                // Already expired, revoked or invalid: nothing left to revoke.
            }
        }
        if (parsed.data.refreshToken) await authTokens.revokeRefreshToken(parsed.data.refreshToken);

        return res.status(200).json({ success: true, message: 'Logged out.' });
    } catch (error) {
        console.error('Logout error:', error.message);
        return fail(res, 500, 'Internal server error occurred.');
    }
};

const FORGOT_MESSAGE = 'If an account exists for this email, a password reset link has been sent.';

// POST /api/auth/forgot-password  { email }
exports.forgotPassword = async (req, res) => {
    const parsed = z.object({ email: emailField }).safeParse(req.body ?? {});
    if (!parsed.success) return failValidation(res, parsed.error);

    try {
        const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });

        // Same response whether or not the account exists (no user enumeration).
        if (user && user.status !== 'INACTIVE') {
            const { token } = await authTokens.createOneTimeToken(user.id, authTokens.TYPES.PASSWORD_RESET);
            const link = `${appUrl()}/reset-password/${encodeURIComponent(token)}`;
            try {
                await sendEmail({
                    to: user.email,
                    subject: 'Reset your Thinkz AI password',
                    text: `Hi ${user.name || 'there'},\n\nUse this link to set a new password (valid for 30 minutes, works once):\n${link}\n\nIf you did not ask for this, you can ignore this email. Your password has not changed.`,
                    html: `<p>Hi ${escapeHtml(user.name || 'there')},</p><p>Use this link to set a new password (valid for 30 minutes, works once):</p><p><a href="${link}">Reset my password</a></p><p>If you did not ask for this, you can ignore this email. Your password has not changed.</p>`
                });
            } catch (error) {
                console.warn(`[auth] reset email failed for user ${user.id}: ${error.message}`);
            }
        }

        return res.status(200).json({ success: true, message: FORGOT_MESSAGE });
    } catch (error) {
        console.error('Forgot password error:', error.message);
        return fail(res, 500, 'Internal server error occurred.');
    }
};

// POST /api/auth/reset-password         { token, password }
// POST /api/auth/reset-password/:token  { password }   (web reset page)
exports.resetPassword = async (req, res) => {
    const body = req.body ?? {};
    const parsed = z.object({ token: tokenField, password: newPasswordField }).safeParse({
        token: req.params.token ?? body.token,
        password: body.password ?? body.newPassword
    });
    if (!parsed.success) return failValidation(res, parsed.error);

    try {
        const userId = await authTokens.consumeOneTimeToken(parsed.data.token, authTokens.TYPES.PASSWORD_RESET);
        if (!userId) {
            return fail(res, 400, 'This reset link is invalid or has expired. Please request a new one.', 'INVALID_RESET_TOKEN');
        }

        const user = await prisma.user.findUnique({ where: { id: userId } });
        if (!user || user.status === 'INACTIVE') {
            return fail(res, 403, 'This account is not active. Contact your administrator.', 'ACCOUNT_INACTIVE');
        }

        await prisma.user.update({
            where: { id: userId },
            data: {
                password: await bcrypt.hash(parsed.data.password, BCRYPT_COST),
                // Opening the emailed link proves the user owns the address.
                ...(user.emailVerifiedAt ? {} : { emailVerifiedAt: new Date() })
            }
        });
        // Sign out every existing session after a password change.
        await authTokens.revokeAllForUser(userId, authTokens.TYPES.REFRESH);

        return res.status(200).json({ success: true, message: 'Password has been reset. Please sign in with your new password.' });
    } catch (error) {
        console.error('Reset password error:', error.message);
        return fail(res, 500, 'Internal server error occurred.');
    }
};

// POST /api/auth/verify-email  { token }   (GET ?token= also works for the emailed link)
exports.verifyEmail = async (req, res) => {
    const parsed = z.object({ token: tokenField }).safeParse({ token: req.body?.token ?? req.query?.token });
    if (!parsed.success) return failValidation(res, parsed.error);

    try {
        const userId = await authTokens.consumeOneTimeToken(parsed.data.token, authTokens.TYPES.EMAIL_VERIFY);
        if (!userId) {
            return fail(res, 400, 'This verification link is invalid or has expired. Please request a new one.', 'INVALID_VERIFY_TOKEN');
        }
        const user = await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
        return res.status(200).json({ success: true, message: 'Email verified.', user: publicUser(user) });
    } catch (error) {
        console.error('Verify email error:', error.message);
        return fail(res, 500, 'Internal server error occurred.');
    }
};

// POST /api/auth/resend-verification  (signed in)
exports.resendVerification = async (req, res) => {
    try {
        const id = Number(req.user && req.user.id);
        if (!Number.isSafeInteger(id) || id <= 0) return fail(res, 401, 'Unauthorized / Invalid token');

        const user = await prisma.user.findUnique({ where: { id } });
        if (!user) return fail(res, 401, 'Account is unavailable.');
        if (user.emailVerifiedAt) return res.status(200).json({ success: true, message: 'Email is already verified.' });

        const sent = await sendVerificationEmail(user);
        if (!sent) return fail(res, 502, 'Could not send the verification email. Please try again later.', 'EMAIL_SEND_FAILED');
        return res.status(200).json({ success: true, message: 'Verification email sent.' });
    } catch (error) {
        console.error('Resend verification error:', error.message);
        return fail(res, 500, 'Internal server error occurred.');
    }
};

// GET /api/auth/me  (requireRole has already verified the token)
exports.getCurrentUser = async (req, res) => {
    try {
        const id = Number(req.user && req.user.id);
        if (!Number.isSafeInteger(id) || id <= 0) return fail(res, 401, 'Unauthorized / Invalid token');

        const user = await prisma.user.findUnique({ where: { id } });
        if (!user) return fail(res, 401, 'Account is unavailable.');

        return res.status(200).json({ success: true, user: publicUser(user), data: publicUser(user) });
    } catch (error) {
        console.error('Get current user error:', error.message);
        return fail(res, 500, 'Internal server error occurred.');
    }
};

exports._internal = { BCRYPT_COST, issueToken };

// Shared with the J5 two-factor controller.
exports.issueSession = issueSession;
exports.publicUser = publicUser;
exports.fail = fail;
