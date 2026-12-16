# TC-015: Five-touchpoint Copilot acceptance record

Status: **BLOCKED / NOT ACCEPTED**. This is a preparation and local preflight record, not evidence of a live or complete end-to-end pass.

## Acceptance scope

Run the following sequence in one integrated staging environment with approved test accounts and representative data. Record the environment and build/commit IDs, date, device/browser, test accounts by role (no passwords), timestamps, observed results, errors, and evidence links. Do not record tokens, keys, or learner private data.

1. **Course-player chat:** Open an enrolled lesson, play video, ask about the lesson, and verify streamed responses, correct lesson and playback position context, video continuity, and time to first token.
2. **Code hint:** Open a coding challenge, request a hint using code, error output and question context, and check inline guidance and timing. Confirm no complete solution is exposed and rate limit behavior is correct.
3. **Forum summary:** Open an eligible thread with more than ten visible replies, request the summary, confirm AI attribution and relevant content. Request it again to verify the cache hit, timing and configured one-hour TTL in Redis. Do not wait an hour during the main sequence; verify TTL with an authorized isolated diagnostic or observed TTL.
4. **Dashboard recommendation:** Check exactly three personalized suggestions, their assessment/progress/Copilot-history basis, the "Why this?" explanation and dashboard load timing. Record the integrated implementation and data used.
5. **Instructor generation:** Using an instructor account, generate a draft, review it before saving, edit and regenerate it, and check the AI-drafted tag and saved draft.

Observe browser/device console or logs throughout. Record all errors and actual timings; compare them to the applicable approved limits. The separate TC-016 20-user performance validation is assigned to RK Reddy and is not established by an individual functional run.

## Environment readiness

- Local TCP check found no backend listening at `localhost:5000` and no PostgreSQL listener at `localhost:5432` during this preflight.
- The Redis URL supplied by the team uses an internal Docker hostname; it is not reachable from this workstation. `backend/scripts/verify-forum-summary-redis.js` is available as an isolated fixture-based diagnostic to run in an approved environment; it does not prove the deployed route or a real model response.
- The latest local checkout includes a generic mobile course recommendations rail; the required Copilot-based three-item recommendation and "Why this?" workflow have not been located in this checkout. Confirm Patan's integrated implementation and deployment before acceptance.
- Real AI provider/model configuration, an approved integrated staging URL/build and suitable learner and instructor access have not been verified in this session.

## Local preflight

Focused web component tests cover chat, stream parsing, code hint, forum summary and instructor draft with mocked backends. On 16 December 2026, five focused web test files passed: 27 tests covering these four available touchpoints and stream parsing. Four focused backend test files passed: 72 tests covering Copilot API, forum summary service and route, and private drafts. These runs used mocked services and test fixtures. They do not establish the five-step integrated flow, real AI quality, Redis latency, device behavior, or production SLA compliance.

| Required evidence | Result |
| --- | --- |
| Continuous five-touchpoint integrated flow | NOT RUN |
| Real provider responses across all five steps | NOT VERIFIED |
| Redis one-hour expiry and cache hit under 100 ms | NOT VERIFIED |
| Recommendation inputs, explanation and dashboard timing | NOT VERIFIED |
| Applicable timing and console checks | NOT VERIFIED |
| Documented acceptance and team sign-off | PENDING |

## Inputs to complete the run

- Integrated staging URL and deployed build/commit containing TC-007, TC-008, TC-009, TC-010 and TC-011; identify the dashboard recommendation location.
- Approved learner and instructor test accounts, an enrolled lesson with playable video, a coding challenge, and a forum thread with more than ten visible replies.
- Real provider/model configured on the backend and a route to Redis verification from its Docker network.
- A representative assessment/progress/history fixture for the recommendation; approved timing/SLA measurement procedure.

No credentials should be included in this report. Do not mark TC-015 complete until the five-touchpoint flow and its required evidence have been verified.

## Real model local readiness (16 December 2026)

The repository's OpenAI-compatible client defaults to `gpt-4o-mini` and supports a server-side model override. The presentation checkout's backend environment selects mock mode; neither a real provider key nor a Secrets Manager ID is configured in its local backend environment. The updated follow-up checkout has no backend `.env`. This process has no provider key, Secrets Manager ID or AWS credentials configured, and local ports 5000, 5432, 6379 and 8081 were unreachable during the check. No secrets were printed or changed. The team's actual staging provider/model and secret access were not checked. The TC-015 real-model flow remains NOT RUN.

## Patan integration update

On 16 December 2026 the GitHub Actions run https://github.com/Thinkzai/think_ai/actions/runs/49549618084 was inspected. It is for merge commit `9eeff48104681c686758f46ff4eee1de8e6b372d`, merging https://github.com/Thinkzai/think_ai/pull/104 into `Thinkzai/think_ai:main` on 15 December. The PR description reports learner recommendations along with Copilot context and mobile learning flows. The run is marked failed: Copilot Integration Tests failed, Backend Quality and Frontend Quality succeeded, and Backend Docker Build was skipped. The public page does not show the detailed failure log without GitHub sign-in; the cause is not established. The PR description lists database migrations, deployment, company account and device acceptance as pending. The local follow-up checkout was based on older commit `3c180f5` and has uncommitted work; the merged recommendation code has not been fetched or integrated here. GitHub was reachable through the browser, while terminal Git access failed DNS resolution. Deployed availability, recommendation acceptance criteria and full TC-015 remain unverified.

## TC-007 local integration follow-up

The mobile `LessonCopilot` and its tests were carried from shared main into the follow-up checkout. The course player now supplies the current lesson ID and playback position without explicitly pausing the player. The local Copilot socket validates the mobile `videoTimestamp` and passes whole seconds to the model context. Focused local results: 14 mobile lesson chat tests, five course-player tests including a mocked no-pause check, 25 backend socket tests, and mobile TypeScript passed. The first course-player run timed out on one test; the rerun with a longer timeout passed. Mocked tests do not verify real provider output, actual device video continuity, live deployment, or end-to-end TC-007 acceptance.
