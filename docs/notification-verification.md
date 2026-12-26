# RT11 notification verification

The standard unit and socket tests use mocked database operations. To verify actual
PostgreSQL persistence, use a disposable local database named `thinkz_rt11_test`.
Do not use staging, production, or an existing application database.

Install backend dependencies and generate the Prisma client for this worktree.
Set `NOTIFICATIONS_TEST_DATABASE_URL` privately to that dedicated local database,
and set `NOTIFICATIONS_ISOLATED_DB_TEST=1`. From `backend`, run:

```powershell
npm.cmd run test:notifications:db
```

The runner accepts only localhost and the database name above. It creates a random
schema, applies the notification migration to that schema, checks user isolation,
read state and preferences across a Prisma reconnection, and drops only the schema
it created. If cleanup is interrupted, remove only the `rt11_test_` schema named
in the database after checking that it is the one created for this test.

This is not a substitute for Android and staging verification. Test the unread
badge, pagination, mark-one and mark-all, a real-time toast, preference persistence,
reconnect behavior and account isolation with two authorized test accounts. Capture
the required screen recording using test data. The socket endpoint requires the
same authenticated LMS identity and database access as the notification API.
