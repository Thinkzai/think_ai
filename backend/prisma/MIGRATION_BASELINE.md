# Prisma migration baseline

## What changed

The 19 migrations up to `20261222190000_analytics_indexes` were replaced by
one migration, `20260801000000_baseline`.

The old history could not replay on an empty database. Three early migrations
(`20260811095403_init`, `20260813053859_init_use_table`, `20261027090844_init`)
each created `Course`, `Batch`, `Enrollment` and `User`, so
`prisma migrate deploy` stopped at the third one with
`42P07 relation "Course" already exists`.

The baseline is generated from `prisma/schema.prisma` at team main `c79d1a27`.
It also keeps the two database objects that the schema file cannot describe,
both from the old `20261202020000_copilot_analytics_quality` migration:

- the `copilot_lesson_notes_updated` trigger and its `copilot_touch_lesson_notes()` function
- the `CopilotInteraction_rating_check` CHECK rule (`feedbackRating` is -1 or 1)

Newer migrations (for example PR #128's grading and live-session migrations, J5
`admin_mfa`, J15 `rbac_settings`) apply on top of the baseline unchanged.

`migrationBaseline.test.js` (in `npm run test:ci`) fails if two migrations ever
create the same table or enum again.

## A new, empty database

```bash
npx prisma migrate deploy
```

## An existing database with data (staging, production)

Do **not** run the baseline SQL on a database that already has tables. Mark it
as applied instead. Do every step on an isolated copy of the database first,
and take a backup before running anything against the real one.

1. **Make sure every table in the database is in `schema.prisma`.**
   Tables that exist only in the database must be added as models first, or
   step 2 will report them as `DROP TABLE`. `StudioRecording` (staging) is
   already in the schema and the baseline, taken from the thinkz_stage_qa
   table definition: same columns, primary key, unique `sessionId` and
   `objectKey`, and the foreign key to `LiveSession` (RESTRICT on delete). To get a model for one table, run `npx prisma db pull` against
   a copy, copy the generated model into `schema.prisma`, and discard the rest of
   the pulled file.

2. **Check what the database is missing (read-only):**

   ```bash
   DATABASE_URL=<database> npm run db:baseline-plan -- --out baseline-catchup.sql
   ```

   This writes the SQL that would bring the database up to the schema and
   changes nothing. It stops with exit code 1 and lists the lines if anything
   would lose or rewrite data (`DROP TABLE`, `DROP COLUMN`, column type changes,
   `SET NOT NULL`, `TRUNCATE`, `DELETE`). Fix `schema.prisma` and run it again
   until it reports no destructive statements. Review the file by eye as well.

   The file also contains `prisma/baseline-extras.sql`: the CopilotInteraction
   rating CHECK rule and the Lesson notes trigger and function. Prisma cannot
   see these, and an existing database never runs the baseline, so they are
   added here. That part only adds what is missing and is safe to run again.
   Databases that already applied an older catch-up file can run just
   `npx prisma db execute --file prisma/baseline-extras.sql --schema prisma/schema.prisma`.

3. **Apply the reviewed catch-up SQL** (always: it carries the rules above even
   when the tables already match):

   ```bash
   npx prisma db execute --file baseline-catchup.sql --schema prisma/schema.prisma
   ```

4. **Record the baseline as already applied:**

   ```bash
   npx prisma migrate resolve --applied 20260801000000_baseline
   ```

5. **Apply the migrations that come after the baseline:**

   ```bash
   npx prisma migrate deploy
   ```

6. **Confirm there is no drift** (the output should be an empty migration):

   ```bash
   npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel prisma/schema.prisma --script
   ```

## Developer databases that already ran the old migrations

Your `_prisma_migrations` table lists the old names, which no longer exist in
the folder. If your database already matches the schema, record the baseline
as applied and carry on:

```bash
npx prisma migrate resolve --applied 20260801000000_baseline
npx prisma migrate deploy
```

If it does not match, use steps 2–5 above, or start again from an empty local
database with `npx prisma migrate deploy`. Never run `prisma migrate reset`
against a shared database.

## Verified (local PostgreSQL)

- Empty database: `migrate deploy` applies the baseline; the diff against
  `schema.prisma` is empty; 54 tables, the trigger and the CHECK rule are present.
- Empty database: the baseline followed by PR #128's four migrations and the J5
  and J15 migrations, seven in total, applies in order without errors.
- Simulated staging (existing rows, six newer tables missing, an extra
  `StudioRecording` table with a row, no `_prisma_migrations`):
  `db:baseline-plan` stops on `DROP TABLE "StudioRecording"`. With the model
  added, steps 2–6 complete. The rows and the recording are kept, and the
  history shows the baseline.
- Simulated staging with the real `StudioRecording` definition from
  thinkz_stage_qa and a recording row: `db:baseline-plan` proposes no change
  to `StudioRecording` and no DROP statements; after steps 3–5 the diff
  against `schema.prisma` is empty and the recording row is unchanged.
