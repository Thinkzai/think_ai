const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const jwt = require('jsonwebtoken');

process.env.ACCESS_TOKEN_SECRET =
    crypto.randomBytes(32).toString('hex');

process.env.ALLOW_DEMO_AUTH = 'false';

const middleware = require('./src/middleware/requireStudioJwt');

function invoke(token, extraHeaders = {}) {
    const req = {
        headers: {
            ...extraHeaders,
            ...(token ? { authorization: 'Bearer ' + token } : {})
        }
    };

    let status = 200;
    let passed = false;

    const res = {
        status(code) {
            status = code;
            return this;
        },
        json() {
            return this;
        }
    };

    middleware(req, res, () => {
        passed = true;
    });

    return { status, passed, user: req.user };
}

for (const role of ['Instructor', 'Learner']) {
    test(role + ' verified identity preserved', () => {
        const token = jwt.sign({
            id: 9001,
            email: 'qa@example.test',
            name: 'QA Test',
            role
        }, process.env.ACCESS_TOKEN_SECRET, {
            algorithm: 'HS256',
            expiresIn: 600
        });

        const result = invoke(token);

        assert.equal(result.passed, true);
        assert.equal(result.user.id, '9001');
        assert.equal(result.user.email, 'qa@example.test');
        assert.equal(result.user.role, role);
    });
}

test('Missing token rejected', () => {
    const result = invoke(null);

    assert.equal(result.status, 401);
    assert.equal(result.passed, false);
});

test('Invalid token rejected', () => {
    const result = invoke('invalid-token');

    assert.equal(result.status, 401);
    assert.equal(result.passed, false);
});

test('Expired token rejected', () => {
    const token = jwt.sign({
        id: 9001,
        email: 'qa@example.test',
        role: 'Instructor'
    }, process.env.ACCESS_TOKEN_SECRET, {
        expiresIn: -1
    });

    assert.equal(invoke(token).status, 401);
});

test('Wrong signing secret rejected', () => {
    const token = jwt.sign({
        id: 9001,
        email: 'qa@example.test',
        role: 'Instructor'
    }, crypto.randomBytes(32).toString('hex'));

    assert.equal(invoke(token).status, 401);
});

test('Demo identity header cannot bypass authentication', () => {
    const result = invoke(null, {
        'x-user-id': '9001',
        'x-demo-role': 'Admin'
    });

    assert.equal(result.status, 401);
    assert.equal(result.passed, false);
});

test('Production community uses strict JWT middleware', () => {
    const fs = require('fs');

    const source = fs.readFileSync(
        'src/routes/postgresCommunityRoutes.js',
        'utf8'
    );

    assert(source.includes('router.use(requireStudioJwt);'));
    assert(!source.includes('router.use(attachUser);'));
});
