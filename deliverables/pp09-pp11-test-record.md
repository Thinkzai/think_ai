# PP-09 and PP-11 — shared test record

Status: **Not yet run**. Record the actual results during the joint test. Do not put passwords, JWTs, device tokens, or private keys in this document.

## Test details

| Item | Record during test |
| --- | --- |
| Test date, time, timezone | Not recorded |
| Environment and backend URL | Not recorded |
| Android phone model and OS version | Not recorded |
| Android build version and commit | Not recorded |
| Instructor and learner test accounts | Not confirmed |
| Test participants | Not confirmed |

## PP-09 — Jitsi live class and recording

Coordinate the JWT change with the Jitsi server owner. Confirm the test environment and rollback plan before they enable it. The server owner performs the change; the app tester does not need the JWT secret.

| Check | Expected result | Result and evidence |
| --- | --- | --- |
| Create session | Instructor can create and open the intended test session. | Not run |
| Join session | Learner joins the same session on the Android build. | Not run |
| Camera and microphone | Permissions are requested when needed; both participants can see and hear each other. | Not run |
| Screen sharing | Start and stop sharing from a supported test device; the other participant can see it. Record device and method. | Not run |
| Rejoin | Learner leaves and rejoins the same session. | Not run |
| Recording | Authorized participant starts and stops the test recording. | Not run |
| S3 evidence | Server owner confirms the completed MP4 exists in the agreed S3 location and is playable. Record an approved evidence reference. | Not run |
| Post-test state | Server owner confirms whether JWT remains enabled or was rolled back. | Not run |

Mobile Chrome may be used as an interim joining check. Record it separately; it does not establish that the Android app passed.

## PP-11 — Android remote push

Before the test, confirm FCM V1 credentials in Expo/EAS, backend token registration and sender deployment, and install a development or standalone build on a physical Android device. Allow notifications when prompted.

| Check | Expected result | Result and evidence |
| --- | --- | --- |
| Register device | Sign in, open Notification preferences, and select **Enable device notifications**. The app reports registration; this alone is not delivery. | Not run |
| Send test notification | An authorized team member triggers a notification to the signed-in test account. | Not run |
| Foreground delivery | Notification arrives while the app is open. Record observed behavior. | Not run |
| Background delivery | Notification arrives while the app is in the background. | Not run |
| Notification tap | Tapping the notification opens the intended screen when a supported deep link is supplied. | Not run |
| Permission denied | Denying permission produces a clear message; allow it in settings and retry. | Not run |
| Sign-out | The team confirms the device registration is revoked for the signed-out account. | Not run |

## Issues and sign-off

| Issue / reproduction | Owner | Status |
| --- | --- | --- |
| None recorded yet | — | Not tested |

PP-09 result: **Not run**. PP-11 result: **Not run**. Add tester names and evidence links only after the corresponding checks are performed.
