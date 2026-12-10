# QA blocker resolution: Janadeep (J-01 to J-08)

Date: 10 Dec 2026 · Branch: `feat/copilot-backend` · Verified locally against the live backend on port 5000.

| ID | Ticket | Status | Evidence |
|---|---|---|---|
| J-01 | Backend startup | Done | Health JSON in under 1 s after `npm start`; "running on port 5000" printed before service init (see `backend-startup-fix.md`) |
| J-02 | BUG_ASSESSMENT_001: POST /api/assessments 500 | **Fixed** | Valid payload → 201; invalid → 400 with field errors; unknown module → 404 |
| J-03 | BUG_M03_003: user status | **Fixed** | `UserStatus` enum + migration; `PATCH /api/admin/users/:id/status`; inactive users get 403 at login |
| J-04 | Copilot endpoints | Done locally | `/chat` streams SSE (200, 30 events in 0.5 s), `/generate` 200, `/hint` 200, no token 401. Staging needs the LLM key (R-01) and deploy (R-04) |
| J-05 | `copilot:access` in RBAC | Done | Earlier sprint; 13 permission tests pass |
| J-06 | WebSocket `copilot:stream` | Done | 21 socket tests; unauthenticated rejected 401 |
| J-07 | Tests for assessment + copilot | Done | 26 new assessment tests + 88 copilot tests; CI 91/91, LMS 187/187 |
| J-08 | OpenAPI / Swagger | Done | `/assessments` POST now documents `type`, `testCases`, 400/401/403/404 examples; copilot routes documented |

## BUG_ASSESSMENT_001: root cause

`backend/validations/assessmentValidation.js` had a bad merge. The `questions.forEach(...)` loop was closed **before** the CODING-question block, so that block ran outside the loop where `questionType`, `question` and `index` do not exist. Every payload that passed the earlier checks threw `ReferenceError: questionType is not defined`, which the controller returned as HTTP 500. The MCQ block also called `question.options.forEach` without checking that `options` is an array, and reported a wrong message ("must contain at least one test case") for MCQ answer errors.

Second issue found while testing: an unknown `moduleId` reached Prisma and returned a 500 containing the raw foreign-key error.

**Fix:** MCQ and CODING checks run inside the loop; a missing or too-short `options` array is a 400; the MCQ message now says "must have exactly one correct option". The service checks the module exists and returns 404 "Module not found". The Swagger example was missing the required `type` field, so requests copied from Swagger always failed validation; it is now documented.

**Tests:** `backend/assessmentCreate.test.js` (26 cases: valid, invalid, boundary, unknown module), added to `npm run test:ci`.

## BUG_M03_003: user deactivation

The User model had no status column, and `PATCH /api/admin/users/:id` returned "User status is not available in the current Prisma User model."

**Fix:**
- `prisma/schema.prisma`: `enum UserStatus { ACTIVE INACTIVE }`, `User.status UserStatus @default(ACTIVE)`.
- Migration `prisma/migrations/20261210120000_user_status/migration.sql`: additive and idempotent (existing users become ACTIVE). Apply with `npx prisma migrate deploy`, then `npx prisma generate`.
- `PATCH /api/admin/users/:id/status` with `{ "status": "inactive" | "active" }` (either case). The existing admin toggle (`PATCH /api/admin/users/:id` with `status`) also works now. Admin lists return `status` as `active` / `inactive`, which the admin web page already reads.
- Login returns 403 `ACCOUNT_INACTIVE` for deactivated users. An admin cannot deactivate their own account (400).

Verified end to end: create user → login 200 → deactivate → login 403 → list shows inactive → reactivate → login 200 → cleanup.

Note: a session already signed in keeps working until its token expires; blocking existing tokens needs a status check in the auth middleware (follow-up if QA requires it).

## Open dependencies

- **Copilot in staging (J-04):** needs the LLM key in Secrets Manager (R-01) and the staging deploy (R-04), both RK Reddy. Locally the backend runs with `COPILOT_PROVIDER=mock`.
- **Admin dashboard cards** showing "Awaiting backend endpoint" (Revenue MTD, Active Learners, Pending Approvals) are RT-05 (Ravi Teja), frontend `AdminDashboardHome.jsx`.
