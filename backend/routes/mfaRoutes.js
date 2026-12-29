// J5: two-factor sign-in (authenticator app + backup codes). Mounted at /api/auth/mfa.
const express = require("express");
const { rateLimit } = require("express-rate-limit");
const c = require("../controllers/mfaController");

const router = express.Router();

// Per-IP cap on code attempts. Each account is also locked for 15 minutes
// after 5 wrong codes, whatever the IP.
const mfaLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: Number(process.env.MFA_RATE_LIMIT_PER_15_MIN) || 30,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) =>
        res.status(429).json({ success: false, code: "RATE_LIMITED", message: "Too many attempts. Please wait a few minutes and try again." }),
});

/**
 * @swagger
 * /api/auth/mfa/verify:
 *   post:
 *     summary: Sign-in step 2 - send the authenticator code (J5)
 *     description: |
 *       When login answers `mfaRequired: true`, send its `mfaToken` with the 6-digit code from the
 *       authenticator app (or one backup code, like `abcd-2345`). A correct code returns the normal
 *       access + refresh tokens. The mfaToken lasts 5 minutes and works once. After 5 wrong codes the
 *       account's second step is locked for 15 minutes (429 MFA_LOCKED).
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [mfaToken, code]
 *             properties:
 *               mfaToken: { type: string, description: "From the login response" }
 *               code: { type: string, example: "492039", description: "6-digit app code or a backup code" }
 *     responses:
 *       200: { description: "Signed in: token, refreshToken, user, mfaMethod, backupCodesRemaining" }
 *       400: { description: Missing or badly formed fields }
 *       401: { description: "Wrong code (MFA_CODE_INVALID, with attemptsRemaining) or expired mfaToken (MFA_TOKEN_INVALID)" }
 *       403: { description: Account deactivated }
 *       429: { description: "Too many wrong codes (MFA_LOCKED, with retryAfterSeconds)" }
 */
router.post("/verify", mfaLimiter, c.verify);

/**
 * @swagger
 * /api/auth/mfa/setup:
 *   post:
 *     summary: Start two-factor setup - get the QR code (J5)
 *     description: |
 *       Returns a new secret, the `otpauth://` link and a QR code image (PNG data URL) to scan with
 *       Google Authenticator, Microsoft Authenticator or similar. Two-factor stays off until
 *       /api/auth/mfa/enable confirms a first code. Call it signed in (Bearer), or, when login answered
 *       `mfaSetupRequired: true` (admins without two-factor), with that `mfaToken` in the body.
 *     tags: [Authentication]
 *     security: [{ bearerAuth: [] }, {}]
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               mfaToken: { type: string, description: "From login when mfaSetupRequired is true" }
 *     responses:
 *       200: { description: "data: secret, otpauthUrl, qrCode, issuer, account, digits, period" }
 *       401: { description: Not signed in and no valid mfaToken }
 *       409: { description: "Already on (MFA_ALREADY_ENABLED)" }
 */
router.post("/setup", mfaLimiter, c.setup);

/**
 * @swagger
 * /api/auth/mfa/enable:
 *   post:
 *     summary: Finish setup with the first code; get backup codes (J5)
 *     description: |
 *       Confirms the authenticator app works and turns two-factor on. Returns 10 one-time backup codes
 *       (shown only once) and a fresh signed-in session. Every other session of the account is signed out.
 *     tags: [Authentication]
 *     security: [{ bearerAuth: [] }, {}]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [code]
 *             properties:
 *               code: { type: string, example: "492039" }
 *               mfaToken: { type: string, description: "From login when mfaSetupRequired is true" }
 *     responses:
 *       200: { description: "backupCodes, token, refreshToken, user" }
 *       400: { description: "Setup not started (MFA_SETUP_NOT_STARTED)" }
 *       401: { description: Wrong code or not signed in }
 *       409: { description: Already on }
 *       429: { description: Too many wrong codes }
 */
router.post("/enable", mfaLimiter, c.enable);

/**
 * @swagger
 * /api/auth/mfa/status:
 *   get:
 *     summary: Is two-factor on for me? (J5)
 *     tags: [Authentication]
 *     security: [{ bearerAuth: [] }]
 *     responses:
 *       200: { description: "enabled, enabledAt, pendingSetup, required, backupCodesRemaining" }
 */
router.get("/status", c.status);

/**
 * @swagger
 * /api/auth/mfa/backup-codes:
 *   post:
 *     summary: Make new backup codes (J5)
 *     description: Needs a current 6-digit app code. The old backup codes stop working.
 *     tags: [Authentication]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content: { application/json: { schema: { type: object, required: [code], properties: { code: { type: string, example: "492039" } } } } }
 *     responses:
 *       200: { description: "backupCodes (shown once)" }
 *       401: { description: Wrong code }
 *       429: { description: Too many wrong codes }
 */
router.post("/backup-codes", mfaLimiter, c.backupCodes);

/**
 * @swagger
 * /api/auth/mfa/disable:
 *   post:
 *     summary: Turn two-factor off (J5)
 *     description: Needs the password and a current code. Roles that require two-factor (Admin by default) cannot turn it off; another admin can reset it instead.
 *     tags: [Authentication]
 *     security: [{ bearerAuth: [] }]
 *     requestBody:
 *       required: true
 *       content: { application/json: { schema: { type: object, required: [password, code], properties: { password: { type: string, format: password }, code: { type: string } } } } }
 *     responses:
 *       200: { description: Off }
 *       401: { description: Wrong password or code }
 *       403: { description: "Required for your role (MFA_REQUIRED_FOR_ROLE)" }
 */
router.post("/disable", mfaLimiter, c.disable);

module.exports = router;
