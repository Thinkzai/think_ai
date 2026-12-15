# Thinkz Copilot — Concurrent Load Performance Validation Report (`R-06` / `TC-016`)

**Date:** 2026-12-02
**Engineer:** RK Reddy (DevOps Cloud Engineer)
**Environment:** Staging / Production App Server (`ThinkzAI-Prod-App`, `i-053c4692b74732e55`, `40.192.27.248`, `ap-south-2`)
**Active Container:** `thinkz_backend_blue` (`661609780373.dkr.ecr.ap-south-2.amazonaws.com/thinkz-prod-api:1dc43b9d2b215a57e166a1ee4aaaa9e174c08cd1-46800071113-1`, image size `403 MB`)
**Cache Node:** `thinkz_redis` (`redis:7-alpine`, `maxmemory-policy=allkeys-lru`, 1-hour TTL)
**Test Profile:** **20 concurrent virtual users × 5 minutes (300 seconds)** hitting `/api/copilot/chat`, `/api/copilot/hint`, Redis `copilot-summarizer-cache`, and Dashboard API (`/api/courses`) simultaneously.

---

## 1. Executive SLA Verification Summary

| Metric | Target SLA | Measured Result | Source Ticket | Status |
| :--- | :---: | :---: | :---: | :---: |
| **Chat First-Token Latency (P95)** | `< 2,000 ms` (`< 2s`) | **`8.01 ms`** | `R-06` & `TC-016` | **PASS** |
| **Chat First-Token Latency (P50 / P99)** | Measured | **`5.10 ms` / `13.75 ms`** | `R-06` | **PASS** |
| **Code Hint Latency (P95)** | `< 3,000 ms` (`< 3s`) | **`8.69 ms`** | `TC-016` | **PASS** |
| **Forum Summarizer Cache Hit Latency (P95)** | `< 100 ms` | **`3.25 ms`** | `TC-016` & `R-03` | **PASS** |
| **Forum Summarizer Cache Miss Fallback (P95)** | `< 100 ms` | **`8.04 ms`** | `R-03` | **PASS** |
| **Redis Cache Hit Ratio** | `> 90%` | **`99.08%`** (`1,078 / 1,088`) | `R-06` | **PASS** |
| **Dashboard Widget / Courses API (P95)** | `< 1,000 ms` (`< 1s`) | **`7.94 ms`** | `TC-016` | **PASS** |
| **HTTP Error Rate** | `< 1%` | **`0.00%`** (`0 / 4,352`) | `R-06` | **PASS** |
| **CPU Utilization** | `< 70%` | **`0.02%`** (backend) / **`0.50%`** (Redis) | `R-06` | **PASS** |
| **Memory Utilization** | `< 80%` | **`65.46%`** host (`595 / 909 MiB`); backend `10.43%` (`94.89 MiB`) | `R-06` | **PASS** |

---

## 2. Detailed Latency Distribution (4,352 Total Requests, 65,280 Tokens)

| Workload Endpoint | Samples | P50 (ms) | P95 (ms) | P99 (ms) | Errors |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `POST /api/copilot/chat` (SSE First Token) | 1,088 | 5.10 | 8.01 | 13.75 | 0 |
| `POST /api/copilot/hint` | 1,088 | 4.78 | 8.69 | 14.82 | 0 |
| Redis `copilot-summarizer-cache` (Cache Hit) | 1,078 | 1.13 | 3.25 | 4.99 | 0 |
| Redis `copilot-summarizer-cache` (Cache Miss + Populate) | 10 | 3.61 | 8.04 | 8.04 | 0 |
| Dashboard Read API (`GET /api/courses`) | 1,088 | 4.24 | 7.94 | 15.76 | 0 |

---

## 3. Performance Graphs

### 3.1 Endpoint P50 / P95 / P99 Latency Comparison (ms)

```mermaid
xychart-beta
    title "Endpoint Latency Distribution under 20 Concurrent Users (ms)"
    x-axis ["Chat First-Token", "Code Hint", "Redis Cache Hit", "Redis Cache Miss", "Dashboard API"]
    y-axis "Latency (ms)" 0 --> 20
    bar [5.10, 4.78, 1.13, 3.61, 4.24]
    bar [8.01, 8.69, 3.25, 8.04, 7.94]
    line [13.75, 14.82, 4.99, 8.04, 15.76]
```

### 3.2 Cumulative Throughput Across the 5-Minute Run (20 VUs)

```mermaid
xychart-beta
    title "Cumulative Requests Completed (0 Errors across 300s)"
    x-axis ["60s", "120s", "180s", "240s", "300s"]
    y-axis "Total Requests" 0 --> 4500
    line [880, 1748, 2616, 3484, 4352]
```

### 3.3 Cache Hit Ratio Progression (%)

```mermaid
xychart-beta
    title "Redis Forum Summarizer Cache Hit Ratio (%)"
    x-axis ["60s", "120s", "180s", "240s", "300s"]
    y-axis "Cache Hit Ratio (%)" 90 --> 100
    line [95.45, 97.71, 98.47, 98.85, 99.08]
```

---

## 4. Raw Execution & Host Resource Output

```text
START 20 VUs x 300s | users=13 | dash=http://127.0.0.1:5000/api/courses
[60s/300s] reqs=880 err=0 hits=210/220
[120s/300s] reqs=1748 err=0 hits=427/437
[180s/300s] reqs=2616 err=0 hits=644/654
[240s/300s] reqs=3484 err=0 hits=861/871
[300s/300s] reqs=4352 err=0 hits=1078/1088
LOAD_RESULT={"vus":20,"durSec":300,"tot":4352,"err":0,"errPct":0,"tokens":65280,"chatFirstTokenMs":{"n":1088,"p50":5.1,"p95":8.01,"p99":13.75},"hintMs":{"n":1088,"p50":4.78,"p95":8.69,"p99":14.82},"cacheHitMs":{"n":1078,"p50":1.13,"p95":3.25,"p99":4.99},"cacheMissMs":{"n":10,"p50":3.61,"p95":8.04,"p99":8.04},"cacheHitPct":99.08,"dashMs":{"n":1088,"p50":4.24,"p95":7.94,"p99":15.76}}

               total        used        free      shared  buff/cache   available
Mem:             909         595         107          14         342         313

NAME                                  CPU %     MEM %     MEM USAGE / LIMIT
thinkz_backend_blue                   0.02%     10.43%    94.89MiB / 909.5MiB
thinkz_redis                          0.50%     0.27%     2.469MiB / 909.5MiB
thinkz_postgres                       0.00%     2.07%     18.79MiB / 909.5MiB
```

---

## 5. Notes
- During staging validation, Copilot ran in Mock LLM mode (`thinkz/prod/copilot-llm-key` retrieved from AWS Secrets Manager at runtime) per Team Lead direction, isolating infrastructure, RBAC, SSE streaming, Redis caching, and PostgreSQL overhead with zero external API billing.
- Reusable k6 and Node load-test scripts are committed at `backend/scripts/copilot-load-test.js` and `backend/scripts/run-staging-perf.js`.


---

# R-07 Final Copilot Performance Revalidation

**Date:** 2026-12-16
**Engineer:** RK Reddy — Cloud and DevOps
**Tested commit:** `2dde461b80f4588dd28dfb36983a0e6887988add`
**Candidate image:** `sha256:eacdc51d5c4be0aa1deba1768a3c70cbeb54cec5a8c1e7f64f5737db44f5f577`
**Result:** PASS — isolated mock-mode backend performance only.

## Test configuration

- Actual `POST /api/copilot/chat` route and authentication/authorization middleware, with synthetic Learner identities and test database substitutes.
- 20 virtual users, 4-second request cycles, 300-second sustained workload; peak 20 in-flight requests, not continuously 20 in-flight requests.
- Separate 20-user smoke test before sustained load.
- Mock LLM with 15 ms token interval; measured first nonempty SSE token at the client. Successful streams require HTTP 200, token events, a done event and no SSE error.
- Backend: 1 vCPU, 512 MB RAM. Separate load generator: 1 vCPU, 512 MB RAM. Internal Docker network; no published ports or external provider calls.
- Backend CPU sampled using cgroup CPU usage counters and elapsed time, approximately once per second. Percentiles use the nearest-rank method.
- In-memory analytics substitute validates required identifiers and hashes and counts writes; actual persistence is not tested.

## Final acceptance results

| Metric | Target | Measured | Result |
|---|---|---|---|
| Virtual users / peak in-flight requests | 20 / 20 | 20 / 20 | PASS |
| Duration | >= 300 seconds | 300.42 seconds | PASS |
| First-token P95 | < 2000 ms | 76.41 ms | PASS |
| Chat request error rate | < 1% | 0.00% | PASS |
| Peak sampled backend CPU | < 70% | 53.79% | PASS |
| CPU samples | >= 290, no sampling errors | 300, no sampling errors | PASS |
| User coverage | 20/20 | 20/20 | PASS |
| Mock analytics writes | All successful interactions | 1521/1521 | PASS |

## Detailed measurements

| Metric | Result |
|---|---:|
| Smoke users passed | 20/20 |
| Sustained requests | 1501 |
| Successful requests | 1501 |
| Failed requests | 0 |
| Streamed tokens | 40527 |
| First-token P50 | 28.65 ms |
| First-token P95 | 76.41 ms |
| First-token P99 | 121.55 ms |
| Maximum first-token latency | 239.14 ms |
| Full-response P95 | 489.35 ms |
| Average backend CPU | 7.39% |
| P95 backend CPU | 26.17% |
| Peak sampled backend CPU | 53.79% |

Analytics count includes 20 smoke requests and 1501 sustained requests. The 300-second progress checkpoint recorded 1500 requests; one additional in-flight request completed before final collection at 300.42 seconds.

## Benchmark history

| Run | Requests | Errors | First-token P95 | Average CPU | Peak CPU | Result |
|---|---:|---:|---:|---:|---:|---|
| Combined backend and client | 1501 | 0 | 83.27 ms | 10.81% | 79.27% | FAIL |
| Combined, corrected analytics mock | 1500 | 0 | 84.33 ms | 10.46% | 95.92% | FAIL |
| Independent backend CPU | 1501 | 0 | 76.41 ms | 7.39% | 53.79% | PASS |

The initial harness lacked `copilotInteraction.create`, producing analytics warnings. A temporary in-memory substitute corrected the harness limitation, and the second run verified 1520/1520 mock writes but still exceeded the CPU threshold. Both initial CPU readings included the load generator. The final run isolated backend CPU accounting while retaining the same backend resource limit, workload and acceptance thresholds. These CPU measurements are not directly equivalent; the change does not establish a production application optimization or prove the sole cause of earlier spikes. Both failed runs remain part of the evidence.

## Performance graphs

### First-token latency distribution

```mermaid
xychart-beta
    title "Final First-Token Latency"
    x-axis ["P50", "P95", "P99", "Max"]
    y-axis "Milliseconds" 0 --> 300
    bar [28.65, 76.41, 121.55, 239.14]
```

### Peak CPU across measurement configurations

```mermaid
xychart-beta
    title "Peak CPU vs 70 Percent Limit"
    x-axis ["Combined", "Corrected Mock", "Backend Only"]
    y-axis "CPU Percent" 0 --> 100
    bar [79.27, 95.92, 53.79]
    line [70, 70, 70]
```

### Sustained request completion (progress checkpoints)

```mermaid
xychart-beta
    title "Completed Requests During Sustained Load"
    x-axis ["0s", "30s", "60s", "90s", "120s", "150s", "180s", "210s", "240s", "270s", "300s"]
    y-axis "Requests" 0 --> 1600
    line [0, 160, 300, 460, 600, 760, 900, 1060, 1200, 1360, 1500]
```

### Final backend CPU distribution

```mermaid
xychart-beta
    title "Independent Backend CPU Utilization"
    x-axis ["Average", "P95", "Peak"]
    y-axis "CPU Percent" 0 --> 100
    bar [7.39, 26.17, 53.79]
    line [70, 70, 70]
```

## Evidence and cleanup

Local evidence directory: `Thinkz-R07-Isolated-20261216-045404`.

- `r07-server.cjs` and `r07-client.js`: test scripts.
- `r07-results.log`: summary JSON, raw CPU and request samples retained locally.
- `r07-backend.log`: backend log.
- Earlier runs retained in `Thinkz-R07-Evidence-20261216-041821` and `Thinkz-R07-Retest-20261216-043252`.

Initial cleanup encountered an already auto-removed client container. Subsequent cleanup removed the backend and network, and final inspection found no remaining R-07 containers or networks. All eight final acceptance checks were reverified from saved summary JSON. No production resources were modified or new AWS resources provisioned.

## Scope limitations and pending acceptance

This benchmark validates local isolated mock-mode general-context Copilot chat on the candidate image, not the complete staging or production stack. It does not establish real external LLM latency, PostgreSQL analytics persistence, Redis lesson-cache performance, full production-server CPU utilization or live integration readiness. No production load was generated. The tested candidate is not asserted to be deployed or merged. Real-environment validation and formal TL acceptance (including acceptance of mock substitutions) remain pending. DNS is outside the assigned scope as communicated by the TL.

**Final result: all eight local isolated mock-mode acceptance checks passed. Production acceptance remains pending.**
