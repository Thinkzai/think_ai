const express = require('express');
const router = express.Router();
const {
  register,
  login,
  getCurrentUser,
  refreshToken,
  logout,
  forgotPassword,
  resetPassword,
  verifyEmail,
  resendVerification
} = require('../controllers/authController');
const requireRole = require('../middleware/requireRole');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');

const rateLimited = (req, res) => res.status(429).json({
  success: false,
  code: 'RATE_LIMITED',
  message: 'Too many attempts. Please wait a few minutes and try again.',
  error: 'Too many attempts. Please wait a few minutes and try again.'
});

// J7: at most 5 login attempts per minute for each IP + email pair.
const loginLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.LOGIN_RATE_LIMIT_PER_MIN) || 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip || '')}|${String(req.body?.email || '').trim().toLowerCase()}`,
  handler: rateLimited
});

// Password-reset and verification emails: 5 per 15 minutes per IP.
const emailLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.AUTH_EMAIL_RATE_LIMIT_PER_15_MIN) || 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: rateLimited
});

// Slow down credential stuffing / brute force on auth endpoints.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: Number(process.env.AUTH_RATE_LIMIT_PER_15_MIN) || 20,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => res.status(429).json({
    success: false,
    code: 'RATE_LIMITED',
    message: 'Too many attempts. Please wait a few minutes and try again.',
    error: 'Too many attempts. Please wait a few minutes and try again.'
  })
});


/**
 * @swagger
 * /api/auth/register:
 *   post:
 *     summary: Register a new user
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - password
 *             properties:
 *               name:
 *                 type: string
 *                 example: John Doe
 *               email:
 *                 type: string
 *                 format: email
 *                 example: user@example.com
 *               password:
 *                 type: string
 *                 format: password
 *                 example: Abc@12345
 *     responses:
 *       201:
 *         description: User registered successfully
 *       400:
 *         description: Bad request or user already exists
 */
router.post('/register', authLimiter, register);

/**
 * @swagger
 * /api/auth/login:
 *   post:
 *     summary: Authenticate user & issue JWT token
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - email
 *               - password
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *                 example: user@example.com
 *               password:
 *                 type: string
 *                 format: password
 *                 example: Abc@12345
 *     responses:
 *       200:
 *         description: "Signed in (token, refreshToken, user). With two-factor (J5) it returns mfaRequired or mfaSetupRequired plus an mfaToken instead of tokens; see /api/auth/mfa/verify and /api/auth/mfa/setup."
 *       401:
 *         description: Invalid credentials
 */
router.post('/login', authLimiter, loginLimiter, login);

/**
 * @swagger
 * /api/auth/me:
 *   get:
 *     summary: Get currently authenticated user profile
 *     tags:
 *       - Authentication
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Returns current user profile
 *       401:
 *         description: Unauthorized / Invalid token
 */
router.get('/me', requireRole(['Admin', 'Instructor', 'TA', 'Learner']), getCurrentUser);

/**
 * @swagger
 * components:
 *   schemas:
 *     AuthSession:
 *       type: object
 *       properties:
 *         success: { type: boolean, example: true }
 *         message: { type: string }
 *         token: { type: string, description: "Access JWT (send as Authorization: Bearer)" }
 *         refreshToken: { type: string, description: "Single-use refresh token; each refresh returns a new one" }
 *         refreshTokenExpiresAt: { type: string, format: date-time }
 *         user:
 *           type: object
 *           properties:
 *             id: { type: integer }
 *             email: { type: string }
 *             name: { type: string }
 *             role: { type: string, example: Learner }
 *             emailVerified: { type: boolean }
 *     AuthError:
 *       type: object
 *       properties:
 *         success: { type: boolean, example: false }
 *         code: { type: string, example: VALIDATION_ERROR }
 *         message: { type: string }
 *         field: { type: string, example: email }
 */

/**
 * @swagger
 * /api/auth/refresh-token:
 *   post:
 *     summary: Exchange a refresh token for a new access token (rotation)
 *     description: >
 *       Each refresh token works once and is replaced by a new one. Reusing an
 *       old refresh token ends the whole session (all tokens in that chain).
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [refreshToken]
 *             properties:
 *               refreshToken: { type: string }
 *     responses:
 *       200:
 *         description: New access token and refresh token
 *         content: { application/json: { schema: { $ref: '#/components/schemas/AuthSession' } } }
 *       400: { description: Missing or malformed refreshToken, content: { application/json: { schema: { $ref: '#/components/schemas/AuthError' } } } }
 *       401: { description: "INVALID_REFRESH_TOKEN (unknown/expired) or REFRESH_TOKEN_REUSED (session ended)" }
 *       403: { description: Account deactivated }
 *       429: { description: Too many attempts }
 */
router.post('/refresh-token', authLimiter, refreshToken);

/**
 * @swagger
 * /api/auth/logout:
 *   post:
 *     summary: Log out (revoke the access token and the refresh-token session)
 *     description: Send the access token as Authorization Bearer, the refreshToken in the body, or both. Safe to call twice.
 *     tags: [Authentication]
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               refreshToken: { type: string }
 *     responses:
 *       200: { description: Logged out }
 *       400: { description: Neither an access token nor a refreshToken was sent }
 */
router.post('/logout', logout);

/**
 * @swagger
 * /api/auth/forgot-password:
 *   post:
 *     summary: Email a password reset link
 *     description: >
 *       Always returns the same 200 message, whether or not the account exists.
 *       The link is valid for 30 minutes and works once.
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email]
 *             properties:
 *               email: { type: string, format: email, example: learner@example.com }
 *     responses:
 *       200: { description: "If an account exists for this email, a password reset link has been sent." }
 *       400: { description: Invalid email }
 *       429: { description: Too many requests }
 */
router.post('/forgot-password', emailLimiter, forgotPassword);

/**
 * @swagger
 * /api/auth/reset-password:
 *   post:
 *     summary: Set a new password with the emailed reset token
 *     description: Signs out every existing session of that user. Also available as POST /api/auth/reset-password/{token} with only { password }.
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token, password]
 *             properties:
 *               token: { type: string }
 *               password: { type: string, format: password, minLength: 8, example: NewPass@123 }
 *     responses:
 *       200: { description: Password changed }
 *       400: { description: "VALIDATION_ERROR or INVALID_RESET_TOKEN (unknown, expired or already used)" }
 *       403: { description: Account deactivated }
 */
router.post('/reset-password', authLimiter, resetPassword);
router.post('/reset-password/:token', authLimiter, resetPassword);

/**
 * @swagger
 * /api/auth/verify-email:
 *   post:
 *     summary: Confirm an email address with the token from the sign-up email
 *     description: The emailed link can also be opened as GET /api/auth/verify-email?token=...
 *     tags: [Authentication]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [token]
 *             properties:
 *               token: { type: string }
 *     responses:
 *       200: { description: Email verified }
 *       400: { description: "VALIDATION_ERROR or INVALID_VERIFY_TOKEN" }
 */
router.post('/verify-email', authLimiter, verifyEmail);
router.get('/verify-email', authLimiter, verifyEmail);

/**
 * @swagger
 * /api/auth/resend-verification:
 *   post:
 *     summary: Send the email-verification link again
 *     tags: [Authentication]
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200: { description: "Sent, or already verified" }
 *       401: { description: Not signed in }
 *       429: { description: Too many requests }
 */
router.post('/resend-verification', emailLimiter, requireRole(['Admin', 'Instructor', 'TA', 'Learner']), resendVerification);

module.exports = router;
