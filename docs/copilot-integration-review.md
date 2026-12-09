# Copilot integration review

Adds lesson context preparation, transcript-based summaries, learner recommendations and study plans, coding hints, lesson quality inspection and interaction feedback infrastructure.

## Deployment
Apply the four new Prisma migrations and regenerate Prisma Client before switching backend traffic. Configure the existing server-side provider credentials and Redis connection. Set COPILOT_ANALYTICS_HASH_KEY for stable pseudonymous interaction hashes. Existing user relationships remain in the database.

## Acceptance still required
Verify company learner and admin permissions, transcript content, hosted video playback, physical-device offline replay, recommendations, study plans and quality inspection after deployment. This PR does not include a YouTube downloader or transcript extraction service. A lesson transcript must be populated by the content workflow.

The usage endpoint currently aggregates recorded chat interactions. Existing hint and instructor-generation audit logging is preserved separately. Coverage gate results and device acceptance must be reviewed before merging.
