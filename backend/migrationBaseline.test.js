// Guards the Prisma migration history so a fresh database can always replay it.
// Background: three early "init" migrations each created "Course", "Batch",
// "Enrollment" and "User", so `prisma migrate deploy` failed on an empty
// database (42P07 relation "Course" already exists). They were replaced by
// 20260801000000_baseline; see prisma/MIGRATION_BASELINE.md.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { summarise, BASELINE } = require("./scripts/db-baseline-plan");

const dir = path.join(__dirname, "prisma", "migrations");
const migrations = fs
  .readdirSync(dir, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();
const sqlOf = (name) => fs.readFileSync(path.join(dir, name, "migration.sql"), "utf8");
// SQL with comments removed, so explanations in headers don't count.
const code = (sql) => sql.replace(/--.*$/gm, "");

test("TC-BASE-01: the baseline is the first migration", () => {
  assert.equal(migrations[0], BASELINE);
  assert.ok(fs.existsSync(path.join(dir, BASELINE, "migration.sql")));
});

test("TC-BASE-02: no two migrations create the same table (replay-safe)", () => {
  const owner = new Map();
  for (const name of migrations) {
    for (const m of code(sqlOf(name)).matchAll(/CREATE TABLE\s+(IF NOT EXISTS\s+)?"([^"]+)"/gi)) {
      const [, ifNotExists, table] = m;
      if (owner.has(table) && !ifNotExists) {
        assert.fail(`"${table}" is created by ${owner.get(table)} and again by ${name}`);
      }
      if (!owner.has(table)) owner.set(table, name);
    }
  }
  assert.ok(owner.size >= 50, `expected the baseline to create the full schema, got ${owner.size} tables`);
});

test("TC-BASE-03: no two migrations create the same enum", () => {
  const seen = new Map();
  for (const name of migrations) {
    for (const m of code(sqlOf(name)).matchAll(/^\s*CREATE TYPE\s+"([^"]+)"/gim)) {
      assert.ok(!seen.has(m[1]), `enum "${m[1]}" is created by ${seen.get(m[1])} and again by ${name}`);
      seen.set(m[1], name);
    }
  }
});

test("TC-BASE-04: the baseline keeps the trigger and CHECK rule the schema cannot describe", () => {
  const sql = sqlOf(BASELINE);
  assert.match(sql, /CREATE TRIGGER copilot_lesson_notes_updated/);
  assert.match(sql, /FUNCTION copilot_touch_lesson_notes\(\)/);
  assert.match(sql, /"CopilotInteraction_rating_check" CHECK \("feedbackRating" IN \(-1, 1\)\)/);
});

test("TC-BASE-05: the baseline never drops anything", () => {
  assert.doesNotMatch(code(sqlOf(BASELINE)).replace(/DROP TRIGGER IF EXISTS[^;]+;/g, ""), /\bDROP\b/i);
});

test("TC-BASE-06: every model in schema.prisma has a table in the migrations", () => {
  const schema = fs.readFileSync(path.join(__dirname, "prisma", "schema.prisma"), "utf8");
  const all = migrations.map((n) => code(sqlOf(n))).join("\n");
  for (const m of schema.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^\}/gm)) {
    const mapped = m[2].match(/@@map\("([^"]+)"\)/);
    const table = mapped ? mapped[1] : m[1];
    assert.match(all, new RegExp(`CREATE TABLE\\s+(IF NOT EXISTS\\s+)?"${table}"`), `no migration creates "${table}"`);
  }
});

test("TC-BASE-07: the staging plan flags data-losing SQL and passes safe SQL", () => {
  const risky = summarise([
    'CREATE TABLE "AuthToken" ("id" SERIAL NOT NULL);',
    'ALTER TABLE "User" ADD COLUMN "status" TEXT;',
    'DROP TABLE "StudioRecording";',
    'ALTER TABLE "Lesson" DROP COLUMN "notes";',
    'ALTER TABLE "Course" ALTER COLUMN "price" TYPE INTEGER;',
    'ALTER TABLE "Course" ALTER COLUMN "title" SET NOT NULL;',
  ].join("\n"));
  assert.deepEqual(risky.created, ["AuthToken"]);
  assert.deepEqual(risky.altered, ["User"]);
  assert.deepEqual(risky.risky.map((r) => r.line), [3, 4, 5, 6]);

  const safe = summarise('CREATE TABLE "X" ("id" INT);\nCREATE INDEX "X_id_idx" ON "X"("id");');
  assert.equal(safe.risky.length, 0);
});

test("TC-BASE-08: StudioRecording matches the staging table, so staging keeps its recordings", () => {
  const schema = fs.readFileSync(path.join(__dirname, "prisma", "schema.prisma"), "utf8");
  const model = schema.match(/^model StudioRecording \{([\s\S]*?)^\}/m);
  assert.ok(model, "StudioRecording model is in schema.prisma");
  for (const field of [/id\s+String\s+@id/, /sessionId\s+String\s+@unique/, /room\s+String\s/, /objectKey\s+String\s+@unique/,
    /objectVersion\s+String\?/, /status\s+String\s+@default\("REQUESTED"\)/, /sizeBytes\s+BigInt\?/, /createdAt\s+DateTime\s+@default\(now\(\)\)/, /readyAt\s+DateTime\?/]) {
    assert.match(model[1], field);
  }
  assert.match(model[1], /onDelete: Restrict, onUpdate: Cascade/);

  const baseline = code(sqlOf(BASELINE));
  assert.match(baseline, /CREATE TABLE "StudioRecording"/);
  assert.match(baseline, /"sizeBytes" BIGINT/);
  assert.match(baseline, /CREATE UNIQUE INDEX "StudioRecording_sessionId_key"/);
  assert.match(baseline, /CREATE UNIQUE INDEX "StudioRecording_objectKey_key"/);
  assert.match(baseline, /"StudioRecording_sessionId_fkey" FOREIGN KEY \("sessionId"\) REFERENCES "LiveSession"\("id"\) ON DELETE RESTRICT ON UPDATE CASCADE/);
});

test("TC-BASE-09: existing databases get the CHECK rule, trigger and function through the catch-up SQL", () => {
  const { withExtras, EXTRAS } = require("./scripts/db-baseline-plan");
  const extras = fs.readFileSync(EXTRAS, "utf8");
  const fnBody = (sql) => sql.match(/FUNCTION copilot_touch_lesson_notes\(\)[\s\S]*?\$\$;/)[0].replace(/\s+/g, " ");
  // Same function as the baseline (new databases), so both paths behave alike.
  assert.equal(fnBody(extras), fnBody(sqlOf(BASELINE)));
  assert.match(extras, /"CopilotInteraction_rating_check" CHECK \("feedbackRating" IN \(-1, 1\)\)/);
  assert.match(extras, /CREATE TRIGGER copilot_lesson_notes_updated BEFORE INSERT OR UPDATE OF "content"/);
  // Re-runnable and never destructive.
  assert.match(extras, /CREATE OR REPLACE FUNCTION/);
  assert.match(extras, /DROP TRIGGER IF EXISTS copilot_lesson_notes_updated/);
  assert.match(extras, /pg_get_constraintdef\(oid\) LIKE '%"feedbackRating"%'/);
  assert.equal(summarise(extras).risky.length, 0);
  // Always appended, even when tables and columns already match.
  const onlyExtras = withExtras("");
  assert.match(onlyExtras, /copilot_lesson_notes_updated/);
  const both = withExtras('CREATE TABLE "AuthToken" ("id" SERIAL NOT NULL);');
  assert.ok(both.indexOf('CREATE TABLE "AuthToken"') < both.indexOf("copilot_touch_lesson_notes"));
});
