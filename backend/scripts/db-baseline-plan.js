#!/usr/bin/env node
/*
 * Safe catch-up plan for an existing database that has no Prisma migration
 * history (for example staging). It never changes the database.
 *
 * It asks Prisma what SQL would make the database match prisma/schema.prisma,
 * writes that SQL to a file for review, and stops with exit code 1 if any of
 * it would delete or rewrite existing data (DROP TABLE, DROP COLUMN, column
 * type changes, ...). Tables that exist only in the database, such as
 * "StudioRecording", show up as DROP TABLE: add them to schema.prisma first.
 *
 * Usage (DATABASE_URL points at the database to check, e.g. a staging copy):
 *   node scripts/db-baseline-plan.js [--out baseline-catchup.sql]
 *
 * See prisma/MIGRATION_BASELINE.md.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const BASELINE = "20260801000000_baseline";
const root = path.join(__dirname, "..");
const schema = path.join(root, "prisma", "schema.prisma");
// CHECK rule, trigger and function that schema.prisma cannot describe. Prisma's
// diff never shows them, so they are always appended (the file is re-runnable).
const EXTRAS = path.join(root, "prisma", "baseline-extras.sql");

// Statements that would lose or rewrite existing data.
const DESTRUCTIVE = [
  { re: /^\s*DROP TABLE\b/i, why: "deletes a table and all its rows" },
  { re: /^\s*DROP TYPE\b/i, why: "deletes an enum type" },
  { re: /\bDROP COLUMN\b/i, why: "deletes a column and its data" },
  { re: /\bALTER COLUMN\b.*\bTYPE\b/i, why: "changes a column type (data may be cast or lost)" },
  { re: /\bSET NOT NULL\b/i, why: "fails if existing rows hold NULL" },
  { re: /^\s*TRUNCATE\b/i, why: "deletes all rows" },
  { re: /^\s*DELETE FROM\b/i, why: "deletes rows" },
];

function parseArgs(argv) {
  const args = { out: "baseline-catchup.sql" };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--out") args.out = argv[++i];
  }
  return args;
}

// "CREATE TABLE "X" (" and "ALTER TABLE "X" ADD COLUMN ..." lines, for the summary.
function summarise(sql) {
  const lines = sql.split(/\r?\n/);
  const created = lines.map((l) => l.match(/^CREATE TABLE "([^"]+)"/)).filter(Boolean).map((m) => m[1]);
  const altered = [...new Set(lines.map((l) => l.match(/^ALTER TABLE "([^"]+)" ADD COLUMN/)).filter(Boolean).map((m) => m[1]))];
  const risky = [];
  lines.forEach((line, index) => {
    for (const rule of DESTRUCTIVE) {
      if (rule.re.test(line)) risky.push({ line: index + 1, text: line.trim(), why: rule.why });
    }
  });
  return { created, altered, risky };
}

function main() {
  if (!process.env.DATABASE_URL) {
    console.error("DATABASE_URL is not set. Point it at the database to check (a staging copy first).");
    process.exit(2);
  }
  const args = parseArgs(process.argv.slice(2));
  // The project's own Prisma CLI (never downloads a different version).
  const prismaCli = require.resolve("prisma/build/index.js", { paths: [root] });

  let sql;
  try {
    sql = execFileSync(
      process.execPath,
      [prismaCli, "migrate", "diff", "--from-url", process.env.DATABASE_URL, "--to-schema-datamodel", schema, "--script"],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    console.error("prisma migrate diff failed:", (error.stderr || error.message).toString().trim());
    process.exit(2);
  }

  const outFile = path.resolve(process.cwd(), args.out);
  const { created, altered, risky } = summarise(sql);
  const empty = /This is an empty migration/.test(sql) || !sql.trim();
  fs.writeFileSync(outFile, withExtras(empty ? "" : sql));

  console.log(`Catch-up SQL written to ${outFile} (nothing has been run).`);
  if (empty) console.log("Tables and columns already match schema.prisma.");
  if (created.length) console.log(`New tables (${created.length}): ${created.join(", ")}`);
  if (altered.length) console.log(`Tables gaining columns (${altered.length}): ${altered.join(", ")}`);
  console.log("Also included: CopilotInteraction rating CHECK rule, Lesson notes trigger and function (prisma/baseline-extras.sql; added only where missing).");

  if (risky.length) {
    console.log(`\nSTOP: ${risky.length} statement(s) would lose or rewrite existing data:`);
    for (const r of risky) console.log(`  line ${r.line}: ${r.text}\n           -> ${r.why}`);
    console.log("\nFix schema.prisma (for example add the missing model with `npx prisma db pull`),");
    console.log("then run this check again. Do not apply the file while this list is not empty.");
    process.exit(1);
  }

  console.log("\nNo destructive statements. Next steps (staging copy first, then staging):");
  console.log(`  1. npx prisma db execute --file ${args.out} --schema prisma/schema.prisma`);
  console.log(`  2. npx prisma migrate resolve --applied ${BASELINE}`);
  console.log(`  3. npx prisma migrate deploy`);
}

/** Catch-up SQL = Prisma's table/column diff + the re-runnable extras. */
function withExtras(diffSql) {
  const extras = fs.readFileSync(EXTRAS, "utf8");
  const parts = [];
  if (diffSql.trim()) parts.push("-- Tables and columns (prisma migrate diff)\n" + diffSql.trim());
  parts.push(extras.trim());
  return parts.join("\n\n") + "\n";
}

if (require.main === module) main();

module.exports = { summarise, withExtras, DESTRUCTIVE, BASELINE, EXTRAS };
