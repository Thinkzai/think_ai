The Thinkz AI LMS backend: courses, enrollments, assessments, live sessions, payments, notifications,
forum, analytics, Copilot and admin APIs. Every endpoint the server exposes is listed below
(a test fails the build if one is missing). Raw spec: [`/api/openapi.json`](/api/openapi.json).

## Quick start

1. `POST /api/auth/login` with `{ "email", "password" }`. You get an access `token` and a `refreshToken`.
2. Click **Authorize** above and paste the access token (no `Bearer ` prefix needed).
3. Use **Try it out** on any endpoint. Calls go to the server that served this page.

## Authentication flow

| Step | Call | Notes |
|---|---|---|
| Register | `POST /api/auth/register` | Sends a verification email. Role is always Learner. |
| Verify email | `POST /api/auth/verify-email` `{ token }` (or the emailed `GET` link) | |
| Sign in | `POST /api/auth/login` | Returns `token` (access, 12 h by default), `refreshToken` (30 days) and `user`. 5 tries per minute per IP. |
| Two-factor code (J5) | `POST /api/auth/mfa/verify` `{ mfaToken, code }` | Only when login answered `mfaRequired: true`. `code` is the 6-digit authenticator code or a backup code. Then you get the normal tokens. |
| Two-factor setup (J5) | `POST /api/auth/mfa/setup` → scan QR → `POST /api/auth/mfa/enable` `{ code }` | Admins must do this: their first login answers `mfaSetupRequired: true` with an `mfaToken` to send in both calls. `enable` returns 10 backup codes and the tokens. |
| Call APIs | header `Authorization: Bearer <token>` | Role and status are read from the database on every request, so role changes and deactivation apply at once. |
| Refresh | `POST /api/auth/refresh-token` `{ refreshToken }` | Returns a new pair. Refresh tokens are **single use**: sending one twice revokes that whole login (`REFRESH_TOKEN_REUSED`). |
| Sign out | `POST /api/auth/logout` `{ refreshToken }` | Revokes the refresh token and the current access token. |
| Forgot password | `POST /api/auth/forgot-password` → email → `POST /api/auth/reset-password` `{ token, password }` | Always answers 200, so it does not reveal which emails exist. A reset signs out every device. |

Roles: **Admin** (SuperAdmin counts as Admin), **Instructor**, **TA**, **Learner**. Each endpoint's summary
says which roles may call it. A missing or bad token gives `401`; a valid token with the wrong role gives `403`.

```http
POST /api/auth/login
Content-Type: application/json

{ "email": "learner@example.com", "password": "Thinkz@2026" }
```
```json
{ "success": true, "token": "eyJhbGciOi…", "refreshToken": "HEzVl-5upa…",
  "refreshTokenExpiresAt": "2027-01-21T05:47:46.861Z",
  "user": { "id": 13, "email": "learner@example.com", "name": "Demo Learner", "role": "Learner", "emailVerified": false } }
```

### Two-factor sign-in (J5)

Admins (roles in `MFA_REQUIRED_ROLES`, default `Admin,SuperAdmin`) sign in with a password **and** a
6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, Authy…). Other
users can turn it on from their security settings. When it applies, login returns **no tokens**:

```json
{ "success": true, "mfaRequired": true, "mfaToken": "q3J…", "mfaTokenExpiresAt": "…", "methods": ["totp", "backup_code"] }
```

Send `mfaToken` with the code to `POST /api/auth/mfa/verify`. The mfaToken lasts 5 minutes and works once.
A code is accepted once (no replays); 5 wrong codes lock the second step for 15 minutes (`MFA_LOCKED`).
An admin who has not set it up gets `mfaSetupRequired: true` instead: call `POST /api/auth/mfa/setup`
with that `mfaToken` to get the QR code, then `POST /api/auth/mfa/enable` `{ mfaToken, code }`.
Lost phone: use a backup code, or another admin calls `DELETE /api/v1/users/{id}/mfa`.

## Response shape

Success: `{ "success": true, "data": …, "meta"?: … }`. A few older endpoints return the record directly.

Error: `{ "success": false, "code": "VALIDATION_ERROR", "message": "email must be a valid email", "field"?: "email" }`.
Branch on `code`, show `message` to people. The full list is in **Error codes** below and as JSON at
[`/api/docs/error-codes`](/api/docs/error-codes).

## Pagination

List endpoints take `page` (from 1) and `limit` (default 20, most cap at 100) and return:

```json
{ "success": true, "data": [ … ],
  "meta": { "page": 2, "limit": 20, "total": 57, "totalPages": 3 } }
```

Some older endpoints put the same object under `pagination` instead of `meta`. Search endpoints also echo
`meta.q`. Notifications add `meta.unreadCount`. Stop when `page >= totalPages`. Filters (`status`, `role`,
`courseId`, `q` …) are listed per endpoint and are applied before counting, so `total` is the filtered total.

## Caching

| What | How long | Bypass |
|---|---|---|
| Analytics (`/api/v1/analytics/*`) | 60 s on the server (`ANALYTICS_CACHE_MS`), `Cache-Control: private, max-age=30` | `?fresh=true`; `meta.cached` tells you if it was cached |
| Copilot lesson context | Redis when `REDIS_URL` is set, else in memory | Editing the lesson changes its key |
| Forum thread lists (Postgres mode) | Redis when `REDIS_URL` is set, else in memory, short TTL | Writes clear it |
| Health (`/health`) | Third-party checks 30 s (`HEALTH_CACHE_MS`), database every call; `Cache-Control: no-store` | — |
| Everything else | Not cached; responses that depend on the user are `private` | — |

Never cache responses for one user and serve them to another: almost all data depends on the caller's role.

## Rate limits

| Endpoint | Limit |
|---|---|
| `POST /api/auth/login` | 5 per minute per IP (`LOGIN_RATE_LIMIT_PER_MIN`) |
| Register, refresh, reset, verify | 20 per 15 min per IP |
| Forgot password, resend verification | 5 per 15 min per IP |
| Forum writes (`/api/v1/forum` POST/PATCH/DELETE) | 20 per minute per user |
| Discount code checks | 20 per minute |
| Code execution | 60 per minute |
| Voice transcription | 20 per minute |

Over the limit you get `429 RATE_LIMITED` with `RateLimit` / `Retry-After` headers.

## Versioning and paths

New endpoints live under **`/api/v1/...`**. Most are also served under the older **`/api/...`** prefix so
existing apps keep working; each operation lists its other paths in `x-also-served-at`. Live Studio is
served at both `/api/studio` and `/api/live-studio`; admin coding questions at both `/api/admin` and
`/api/assessments/admin`.

## Health

`GET /health` (dependency report, 200/503), `GET /health/ready` (load balancer), `GET /health/live`
(process), `GET /api/health` (start-up, used by deploys).

## Error codes
