# ALB health check (J23)

The backend exposes three health endpoints. The load balancer must use **`/health/ready`**.

| Path | Use | 200 | 503 |
|---|---|---|---|
| `/health/ready` | ALB target group | app loaded and database reachable | starting, or database down |
| `/health/live` | container / process restarts | process is running | – |
| `/health` | dashboards, uptime monitor, alerts | every configured dependency is up | `degraded` (Redis, S3, SendGrid, Twilio or Judge0 down) or `unhealthy` (database down) |
| `/api/health` | deploy.sh and CI during start-up (unchanged) | started | a boot step failed |

Why not `/health` for the ALB: if SendGrid or Twilio had an outage, every instance would fail the
check at once and the ALB would remove all of them, turning a partial outage into a full one.
`/health/ready` only depends on what an instance cannot work without.

## Target group settings

| Setting | Value |
|---|---|
| Protocol / port | HTTP, traffic port (5000) |
| Path | `/health/ready` |
| Success codes | `200` |
| Interval | 15 s |
| Timeout | 5 s (the endpoint answers in under 500 ms) |
| Healthy threshold | 2 |
| Unhealthy threshold | 3 |

While a new instance is still loading, `server.js` answers `/health/ready` with 503 (`SERVER_STARTING`),
so the ALB only sends traffic after the app has finished starting.

## Apply (AWS CLI)

```sh
aws elbv2 modify-target-group \
  --target-group-arn "$TARGET_GROUP_ARN" \
  --health-check-protocol HTTP \
  --health-check-path /health/ready \
  --health-check-interval-seconds 15 \
  --health-check-timeout-seconds 5 \
  --healthy-threshold-count 2 \
  --unhealthy-threshold-count 3 \
  --matcher HttpCode=200
```

Check it:

```sh
aws elbv2 describe-target-health --target-group-arn "$TARGET_GROUP_ARN"
```

## Monitoring with `/health`

- Point the uptime monitor (or a CloudWatch Synthetics canary) at `/health` and alert on any non-200.
- The backend logs `[health] <name> is DOWN: <reason>` when a dependency fails and `[health] <name> recovered`
  when it comes back, so a CloudWatch Logs metric filter on `"[health]" "is DOWN"` can raise an alarm.
- Third-party results are cached for 30 s (`HEALTH_CACHE_MS`), and each check has a 400 ms limit
  (`HEALTH_CHECK_TIMEOUT_MS`). Set `HEALTH_REQUIRED=redis,s3` (for example) to make a dependency required:
  then it being down or not configured makes the status `unhealthy`.
