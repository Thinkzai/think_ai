# PP-12: Screen demo recordings

Recorded 7 Dec 2026 by Janadeep on a real phone (Samsung Galaxy F04, Android 14) running the app in Expo Go against the live local backend (`http://192.168.1.6:5000/api`). Recorded with `adb screenrecord`, MP4 (H.264), 720×1600.

| File | Flow | Account | What it shows |
|---|---|---|---|
| `01-auth.mp4` | Auth | learner@example.com | Login screen, email and password, sign in, learner dashboard loads |
| `02-course-detail.mp4` | Course Detail | Learner | Course catalog → "Demo: Getting started with Thinkz AI" → course detail, scrolled |
| `03-global-search.mp4` | Global Search | Learner | Home search → Global Search screen → search "demo" |
| `04-forum.mp4` | Forum | Learner | My Learning → Community Forum (11 threads) → thread list, open a thread |
| `05-live-studio.mp4` | Live Studio | instructordemo@gmail.com | Teaching tools → Live Studio (schedule/join live class, Jitsi token from server) |
| `06-ta-dashboard.mp4` | TA Dashboard | tademo@gmail.com | Teaching tools → Grading queue → Attendance register |
| `07-rbac-matrix.mp4` | RBAC Matrix | admin@thinkzai.com | Admin workspace → Teaching tools → Role permissions (loaded from server) |

Accounts are the local demo accounts from `backend/scripts/seedDemoAccounts.js`.
