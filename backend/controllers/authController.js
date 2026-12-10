const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const prisma = require('../config/database');
const { TOKEN_ALGORITHM, getTokenSecret } = require('../config/authConfig');

const TOKEN_TTL = process.env.JWT_EXPIRES_IN || '12h';

// Used when the email is unknown so response time doesn't reveal which
// accounts exist.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer-not-a-password', 10);

const credentialsSchema = z.object({
    email: z.string().trim().toLowerCase().email('A valid email is required.'),
    password: z.string().min(1, 'Password is required.').max(200)
});

const registerSchema = z.object({
    email: z.string().trim().toLowerCase().email('A valid email is required.'),
    password: z.string().min(8, 'Password must be at least 8 characters long.').max(200),
    name: z.string().trim().min(1).max(120).optional()
});

const publicUser = (user) => ({
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role
});

// Both `message` (web/mobile) and `error` (legacy callers) carry the reason.
const fail = (res, status, message, code) =>
    res.status(status).json({ success: false, ...(code ? { code } : {}), message, error: message });

function issueToken(user) {
    const secret = getTokenSecret();
    if (!secret) return null;
    return jwt.sign(
        { id: user.id, email: user.email, role: user.role, name: user.name },
        secret,
        { algorithm: TOKEN_ALGORITHM, expiresIn: TOKEN_TTL }
    );
}

// POST /api/auth/register  (always creates a Learner account)
exports.register = async (req, res) => {
    const parsed = registerSchema.safeParse(req.body ?? {});
    if (!parsed.success) return fail(res, 400, parsed.error.issues[0].message, 'VALIDATION_ERROR');

    if (!getTokenSecret()) return fail(res, 503, 'Authentication is not configured on this server.', 'AUTH_NOT_CONFIGURED');

    const { email, password, name } = parsed.data;

    try {
        const existingUser = await prisma.user.findUnique({ where: { email } });
        if (existingUser) return fail(res, 409, 'An account with this email already exists.', 'EMAIL_TAKEN');

        const user = await prisma.user.create({
            data: {
                email,
                password: await bcrypt.hash(password, 10),
                name: name || null,
                role: 'Learner'
            }
        });

        return res.status(201).json({
            success: true,
            message: 'User registered successfully!',
            token: issueToken(user),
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
    if (!parsed.success) return fail(res, 400, parsed.error.issues[0].message, 'VALIDATION_ERROR');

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

        return res.status(200).json({
            success: true,
            message: 'Login successful!',
            token: issueToken(user),
            user: publicUser(user)
        });
    } catch (error) {
        console.error('Login error:', error.message);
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
