# Razorpay Test Mode checkout (PP-10)

Owner: Janadeep · 15 Dec 2026 · Test first with `rzp_test_` keys; switch to Live keys after testing (no code change).

## What was built

| Endpoint | Who | What it does |
|---|---|---|
| `GET /api/v1/payments/razorpay/config` | Anyone | Public key id and `test` / `live` mode. Never returns the secret |
| `POST /api/v1/payments/razorpay/order` | Signed-in learner | Creates a Razorpay order at the course price (INR, paise) with `userId` / `courseId` in the order notes |
| `POST /api/v1/payments/razorpay/verify` | Signed-in learner | Checks `HMAC_SHA256(order_id|payment_id, key_secret)`, reads the order from Razorpay, confirms it belongs to this learner, and enrolls them in the course (database) |
| `POST /api/v1/payments/webhooks/razorpay` | Razorpay | Verifies `X-Razorpay-Signature`, and on `payment.captured` / `order.paid` enrolls the learner in the database (once; duplicates ignored) |

Before this change, a payment never unlocked a course in the database: the webhook only updated an in-memory list, and enrollment was free.

Code: `backend/src/services/payments/razorpayService.js`, `backend/src/controllers/paymentController.js`, `backend/src/routes/paymentRoutes.js`. Test page: `backend/tools/razorpay-test-checkout.html`.

## Configuration (backend only)

```
RAZORPAY_KEY_ID=rzp_test_xxxxx        # Test Mode key id
RAZORPAY_KEY_SECRET=xxxxx             # never in the mobile or web app
RAZORPAY_WEBHOOK_SECRET=xxxxx         # same value as in the Razorpay webhook settings
```

Webhook (Razorpay Dashboard → Test Mode → Webhooks): URL `https://<staging>/api/v1/payments/webhooks/razorpay`, events `payment.captured`, `order.paid`.

Going live: replace the three values with Live keys and a Live-mode webhook. No code change.

## Automated test cases (`backend/razorpayCheckout.test.js`, in `npm run test:ci`)

| ID | Test case | Expected | Result |
|---|---|---|---|
| TC-RZP-01 | Create order with no keys configured | 503 `RAZORPAY_NOT_CONFIGURED` | Pass |
| TC-RZP-02 | Config endpoint with `rzp_test_` key | `mode: test`, secret never returned | Pass |
| TC-RZP-03 | Create order for ₹499 course | Amount 49900 paise, INR, notes carry user and course | Pass |
| TC-RZP-04 | Create order for a free course | 400 `COURSE_NOT_PAYABLE` | Pass |
| TC-RZP-05 | Unknown course / invalid courseId | 404 / 400 | Pass |
| TC-RZP-06 | Order or verify without sign-in | 401 | Pass |
| TC-RZP-07 | Checkout signature formula, tampered payment id, wrong secret | Valid accepted, others rejected | Pass |
| TC-RZP-08 | Full flow: order → pay → verify, then verify again | Learner enrolled once; second call `alreadyEnrolled: true` | Pass |
| TC-RZP-09 | Forged signature | 400 `INVALID_SIGNATURE`, no enrollment | Pass |
| TC-RZP-10 | Another learner submits someone else's paid order | 403 `ORDER_MISMATCH`, no enrollment | Pass |
| TC-RZP-11 | Verify with missing fields | 400 | Pass |
| TC-RZP-12 | `payment.captured` webhook, then the same webhook again | Enrolled once; duplicate ignored | Pass |

Backend totals after the change: CI 103/103, LMS 187/187.

## Manual end-to-end test (with real Test Mode keys)

Prerequisite: Test Mode keys in `backend/.env`, backend restarted. Local data: "Razorpay Test Course", ₹499, with an active batch.

1. `cd backend\tools` → `python -m http.server 8095` → open `http://localhost:8095/razorpay-test-checkout.html`. The badge shows **Razorpay TEST mode**.
2. Sign in as `learner@example.com`.
3. Choose **Razorpay Test Course — ₹499** → **Pay with Razorpay (Test Mode)**.
4. In Razorpay Checkout pay with UPI `success@razorpay` (or a Razorpay test card).
5. Expected on the page: order id → payment id → "Payment verified; course unlocked" → enrolled courses include "Razorpay Test Course".
6. Failure case: pay with UPI `failure@razorpay` → "Payment failed", no enrollment.

Run on 15 Dec 2026 with Test Mode keys. Payment method used: Netbanking → Razorpay test bank page (Success / Failure); the account's UPI option offers QR only.

| Step | Expected | Result |
|---|---|---|
| Order created in Test Mode | `order_...`, ₹499 | Pass: `order_UCJPhytmTS2aux`, 49900 INR, test |
| Payment succeeds | `pay_...` | Pass: `pay_UCJPyO4A5cGGRG` |
| Backend verify | "course unlocked" | Pass: "Payment verified; course unlocked", enrollment 3 |
| Learner enrolled | Course in learner's enrollments | Pass: learner@example.com → "Razorpay Test Course" |
| Failed payment | No enrollment | Pass: `order_UCJQrqvxnnEs93` declined; ta.demo.learner has no courses |

Videos, photos and a PDF of this run: Desktop folder `15-12-2026 Razorpay Test`.

## Mobile app (Android emulator)

Checkout shows **Pay with Razorpay · TEST mode** when the backend has keys (`GET /razorpay/config`). The new `RazorpayCheckout` screen (`mobile/src/features/payments/screens/RazorpayCheckoutScreen.tsx`) creates the order and runs Razorpay Checkout in a WebView in **redirect mode**: Razorpay posts the result to `POST /api/v1/payments/razorpay/callback`, the backend verifies the signature, enrolls the learner named in the order, records the payment for the status endpoint, and redirects to `/razorpay/done?status=...`, which the app watches. (Bank pages open as popups in the JS-handler mode, which a WebView cannot return to the opener, hence redirect mode.)

| Step (15 Dec 2026, emulator, ta.demo.learner) | Result |
|---|---|
| Course → Buy this course → Checkout shows Razorpay (TEST) | Pass |
| Razorpay opens inside the app, ₹499 | Pass |
| Netbanking → test bank → Success | Pass: "Payment successful" receipt, course "Enrolled" |
| Netbanking → test bank → Failure | Pass: "Payment Failed" with Retry; no enrollment |

Fixed on the way: the success screen polled a relative `/api/payments/:id/status` URL (works only in a browser) and read the wrong response field, so on phones every payment sat on "Confirming payment…" and switched to "Payment failed" after 60 s; the tick icon showed "?" (corrupted ✓).

Tests: backend CI 106/106 (Razorpay 15 cases incl. 3 callback cases); mobile type check clean, payments/checkout 26/26.

## Not covered yet
- Free enrollment (`POST /api/learner/courses/:id/enroll`) still works for paid courses; blocking it for paid courses changes the learner flow and needs the team's agreement.
