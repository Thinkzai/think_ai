# J-01: backend startup fix

Owner: Jnanadeep · Status: done · Code: `backend/server.js`, `backend/config/bootState.js`, `backend/scripts/measure-startup.js`

## Result

| Acceptance criterion | Measured (3 Dec 2026) | Pass |
|---|---|---|
| Port 5000 opens immediately | 0.19 s | Yes |
| PC: `curl http://localhost:5000/api/health` returns JSON within 3 s of start | 0.33 s (`"status":"starting"`), then `"healthy"` once loaded | Yes |
| Android over Wi-Fi: `curl http://192.168.1.6:5000/api/health` returns JSON within 3 s of start | 1.44 s, 1.17 s, 1.16 s over three cold restarts (time from launching `node server.js`) | Yes |
| "Thinkz LMS Backend running on port 5000" prints before service init | Log line 2; the app, Socket.IO, `src/live/liveSocket` and the notification worker start afterwards, each with a `[boot +Nms]` step log | Yes |
| Health stays responsive while the app loads | Slowest reply 0.53 s over Wi-Fi | Yes |

The LAN IP was confirmed as 192.168.1.6 on the Wi-Fi adapter, and the "Thinkz Backend 5000" Windows Firewall inbound rule is in place.

**Physical Android check (3 Dec 2026, 07:16 UTC):** the Android phone, on the same Wi-Fi, opened `http://192.168.1.6:5000/api/health` in Chrome and got `{"status":"healthy","service":"think-ai-backend","ready":true,...,"services":{"http":"up","app":"ready","sockets":"ready","notificationWorker":"ready"}}`. This also closes the "physical Android-to-backend connectivity" item in the Definition of Done.

Re-check it at any time with `npm run verify:startup` from `backend/`. It runs 7 checks and exits non-zero if any fail.

## Root cause

`server.js` used to do all of this **before** `httpServer.listen(5000)`:

1. require `app.js`, which synchronously loads every route, service and SDK (Prisma, SendGrid, Twilio, AWS, swagger-jsdoc and others);
2. build the Swagger spec by parsing every route file;
3. initialise Socket.IO, the LMS socket namespace, `src/live/liveSocket` and the `notificationQueueService` worker.

All of that runs on Node's single thread, so the port stayed closed until everything finished. On this machine that took 5.8 to 18.6 s, and longer when OneDrive had files offloaded. Health checks and the mobile app timed out in the meantime.

Two other causes were found and already fixed earlier:

- **OneDrive Files On-Demand:** backend dependencies resolving to cloud-only files stalled the `require` calls. They are now installed locally in `backend/node_modules`.
- **Mobile loopback and firewall:** the phone could not reach `localhost`, so it now uses the LAN IP and a firewall rule.

## Fix

- **Listen first.** `server.js` creates the HTTP server and calls `listen()` before loading anything else. While loading, a small built-in handler answers `GET /api/health` with `200 {"status":"starting", ...}` and every other route with `503 SERVER_STARTING` plus `Retry-After: 2`.
- **Load progressively.** It then requires the modules `app.js` needs one per event-loop tick, so health checks are still answered between them. The list is parsed from `app.js`, so it cannot drift. After that it swaps in the Express app.
- **Background services after listen.** Socket.IO, the LMS namespace, live sessions and the notification worker initialise only after the app is ready. A failure is logged and reported in health; it does not crash the server.
- **Preload worker (3 Dec 2026).** Even with listen-first, a cold run on 3 Dec took 5.7 s for the first health JSON over Wi-Fi. The project lives in OneDrive, so after a few idle hours the dependency files are cold on disk, and one synchronous `require("express")` froze the main thread for 4.9 s. `config/bootPreload.js` now walks the same dependency tree on a worker thread first. Packages load in the worker's own isolated registry, and the backend's own files are only read and scanned, never executed. The slow disk reads therefore happen off the main thread, which keeps answering health. The worker read 943 files in about 9.7 s. Afterwards the longest main-thread block dropped from 4.9 s to 0.68 s. Set `BOOT_PRELOAD=false` to turn it off; a failure or a 60 s timeout only means a colder load, never a failed boot. Covered by `bootPreload.test.js` (3 tests, part of `npm run test:ci`).
- **Lazy Swagger.** The spec is built on the first `/api-docs` request instead of at boot.
- **Per-service health.** `config/bootState.js` tracks `http`, `app`, `sockets` and `notificationWorker`. `/api/health` reports each one and turns `"healthy"` once all are ready.

## Startup log (3 Dec 2026, port 5000)

```
Thinkz LMS Backend running on port 5000
[boot +46ms] listening; loading application in the background
[boot +47ms] preloading dependencies on a worker thread
[boot +5325ms] preload read 943 files in 5273ms
[boot +8613ms] app ready: all /api routes are now served
[boot +8616ms] attaching Socket.IO
[boot +9036ms] LMS socket namespace ready
[boot +9053ms] live-session sockets ready
[boot +9053ms] initializing src/live/liveSocket
[boot +9059ms] src/live/liveSocket ready
[boot +9069ms] copilot socket namespace ready (/copilot)
[boot +9070ms] starting notification queue worker
[boot +9070ms] notification queue worker started
[boot +9070ms] startup complete
```
