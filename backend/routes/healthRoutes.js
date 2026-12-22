// J23: health and monitoring endpoints. Public (no sign-in) so load balancers
// and uptime monitors can call them; they never return secrets or hostnames.
//
//   GET /health        full dependency report: 200 healthy, 503 degraded/unhealthy
//   GET /health/live   the process is up (always 200 while it can answer)
//   GET /health/ready  the instance can serve traffic (app loaded + database up);
//                      this is the path for the ALB target group health check
//
// /api/health is unchanged: deploy.sh and CI use it during start-up.
const express = require("express");
const health = require("../services/healthService");

const router = express.Router();
const noStore = (res) => res.set("Cache-Control", "no-store");

/**
 * @swagger
 * /health:
 *   get:
 *     summary: Dependency health report (J23)
 *     description: |
 *       Checks the database, Redis, S3, SendGrid, Twilio and Judge0 in parallel, each with a 400 ms limit, so the
 *       answer comes back in under 500 ms. Third-party results are cached for 30 seconds. A dependency that is not
 *       configured is reported as `not_configured` and does not count against the status.
 *       `healthy` = 200. `degraded` (an optional dependency is down) and `unhealthy` (the database is down) = 503.
 *       Also served at /api/v1/health.
 *     tags: [Health]
 *     responses:
 *       200: { description: All configured dependencies are up }
 *       503: { description: Degraded or unhealthy; see checks }
 */
async function full(req, res) {
    noStore(res);
    try {
        const body = await health.report();
        return res.status(body.status === "healthy" ? 200 : 503).json(body);
    } catch (error) {
        console.error("[health] report failed:", error);
        return res.status(503).json({ status: "unhealthy", service: "think-ai-backend", error: "health report failed", timestamp: new Date().toISOString() });
    }
}
router.get("/health", full);
router.get("/api/v1/health", full);

/**
 * @swagger
 * /health/live:
 *   get:
 *     summary: Liveness - the process is running (J23)
 *     tags: [Health]
 *     responses:
 *       200: { description: Alive }
 */
router.get(["/health/live", "/api/v1/health/live"], (req, res) => {
    noStore(res);
    res.status(200).json({ status: "alive", uptimeSeconds: Math.round(process.uptime()), timestamp: new Date().toISOString() });
});

/**
 * @swagger
 * /health/ready:
 *   get:
 *     summary: Readiness - app loaded and database reachable; use for the ALB target group (J23)
 *     description: Only the app and the database decide readiness, so an outage at SendGrid or Twilio never takes every instance out of the load balancer.
 *     tags: [Health]
 *     responses:
 *       200: { description: Ready for traffic }
 *       503: { description: Not ready }
 */
router.get(["/health/ready", "/api/v1/health/ready"], async (req, res) => {
    noStore(res);
    try {
        const body = await health.readiness();
        return res.status(body.status === "ready" ? 200 : 503).json(body);
    } catch {
        return res.status(503).json({ status: "not_ready", timestamp: new Date().toISOString() });
    }
});

module.exports = router;
