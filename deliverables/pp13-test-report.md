# PP-13: npm test execution and test count verification

Owner: Janadeep · Date: 7 Dec 2026 · Branch: `feat/copilot-backend` · Raw output: `deliverables/pp13-test-output/`

## Summary

| Suite | Command | Expected (sheet) | Actual | Result |
|---|---|---|---|---|
| Backend CI + copilot gate | `npm run test:ci` | 45 CI tests | Passed, copilot coverage gate PASSED (all copilot files ≥ 98% lines) | Pass |
| Backend LMS | `npm run test:lms` | 191 | **187 / 187 passed** | Pass, count differs (see below) |
| Backend main | `npm test` | — | 62 passed, 0 failed, 1 skipped (63) | Pass |
| Payment webhooks | `node --test paymentEdgeCases.test.js` | — | 22 / 22 passed (2 new Razorpay tests) | Pass |
| Mobile | `npx jest` | 785 (86 suites) | **803 passed, 47 failed** (850 tests, 100 suites) | **Regressions found** |

## Count differences

- **Backend LMS: 187, not 191.** All 187 pass. The suite has 4 fewer tests than the 12–13 Nov baseline; the 4 missing tests have not been traced yet (likely removed or combined in a later merge). No test fails.
- **Mobile: 850, not 785.** 65 tests were added since the baseline (100 suites now, 86 before).

## Mobile failures (47 tests in 10 suites): not caused by today's changes

Checked by re-running the 10 failing suites with today's mobile changes removed (`git stash`): the same **47 fail**. They were already failing on the branch before today.

| Suite | What fails |
|---|---|
| `a11y/featuresA11y.test.tsx` | Notifications/forum/payments a11y: expected labels and elements not found (screens changed after the tests were written) |
| `dashboard/LearnerDashboardScreen.test.tsx` | Scroll-to-top expectation `{animated: true, y: 0}` |
| `hooks/progressSyncGuards.test.tsx`, `lms/sync-lifecycle.test.tsx` | "Progress saved on device; some updates are pending" banner text not found |
| `lms/auth-storage.test.ts` | Error message changed to "Your sign-in could not be saved securely…" (test expects "Keystore unavailable") |
| `lms/results-polling.test.tsx` | Polling call counts (5 vs 10, 3 vs …) |
| `lms/video-button.test.tsx` | Video button expectations |
| `navigation/deepLinks.test.ts`, `navigation/useDeepLinks.test.tsx`, `navigation/mergedRoutes.test.tsx` | Deep-link routes (`CourseDetail`, `GlobalSearch`) not navigated |

Most failures are tests that no longer match updated screen text or behaviour after merges, not crashes. They need fixing by the owners of those screens (Patan/Manjunath for LMS and navigation) or a test update; none block the backend or the copilot feature.

## Fixed today

- Razorpay webhook signature check (real `X-Razorpay-Signature` was rejected), with 2 new tests.
- Mobile first-launch crash on real devices (onboarding `useNavigation` outside the NavigationContainer).
