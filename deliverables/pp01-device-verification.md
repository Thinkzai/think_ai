# PP-01: Physical Android device connectivity verification

Owner: Janadeep · Date: 7 Dec 2026 · Result: **Pass** (learner flow on a real phone over Wi-Fi, live backend data)

## Device

| Item | Value |
|---|---|
| Phone | Samsung Galaxy F04 (model SM-E045F) |
| Android | 14 (API 34), build UP1A.231005.007.E045FXXSHEZH1 |
| Network | Same Wi-Fi as the backend PC (phone 192.168.1.5, PC 192.168.1.6) |
| App | Expo Go, project served from `exp://192.168.1.6:8081` |
| API URL used | `http://192.168.1.6:5000/api` (live mode: mock API and demo mode off) |
| Account | `learner@example.com` (local demo account, role Learner) |

## Results

| Check | Result | Evidence |
|---|---|---|
| Phone Chrome opens `http://192.168.1.6:5000/api/health` | Pass, `"status":"healthy"` | Phone screenshot taken by Janadeep |
| Expo Go login with learner@example.com | Pass | Dashboard loads after sign-in |
| Dashboard | Pass, live courses from backend | `pp01-device/10-dashboard.png` |
| Course Detail | Pass ("Demo: Getting started with Thinkz AI") | `pp01-device/11-course-detail.png`, `18-course-catalog.png` |
| Search / course catalog | Pass (1 of 1 course from live DB) | `pp01-device/12-search.png` |
| My Learning | Pass (empty state: learner has no enrollments yet) | `pp01-device/13-my-learning.png` |
| Forum | Pass (11 threads loaded from backend) | `pp01-device/15-forum.png` |
| Bookmarks | Pass (synced 7 Dec 2026, empty state) | `pp01-device/17-bookmarks.png` |
| Notifications | Pass (empty state) | `pp01-device/16-notifications.png` |
| Admin portal (extra) | Pass, "Admin workspace" loads for an admin account | `pp01-device/04-admin.png` |

Backend log during the test shows the phone's requests (`/api/lms/me`, `/api/learner/enrollments`, `/api/courses`) answered in under 120 ms.

## Issues found and fixed during the test

1. **App crashed on first launch on real devices** ("Couldn't find a navigation object"). The onboarding screen called `useNavigation()` while rendered outside the NavigationContainer. Fixed in `mobile/src/screens/onboarding/OnboardingFlowScreen.tsx`.
2. **Metro "Unable to resolve module … VirtualView"**: OneDrive had turned 46,650 files in `mobile/node_modules` into online-only placeholders, which Metro treats as symlinks. Rewritten as normal local files (content unchanged).
3. **Expired session** showed "Account access could not be verified". Sign out and sign in again resolves it (expected behaviour).

## Notes

- The learner has no enrollments, so My Learning, Bookmarks and Notifications show their empty states; the screens and API calls work.
- Expo Go cannot receive push notifications on Android; push (PP-11) and Jitsi (PP-09) need the APK from PP-02.
