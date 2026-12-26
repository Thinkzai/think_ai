// Runs the notification persistence test in a disposable schema on a dedicated local database.
const { Client } = require('pg');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  if (process.env.NOTIFICATIONS_ISOLATED_DB_TEST !== '1') throw new Error('Set NOTIFICATIONS_ISOLATED_DB_TEST=1 to run this test.');
  const url = new URL(process.env.NOTIFICATIONS_TEST_DATABASE_URL || '');
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname) || url.pathname !== '/thinkz_rt11_test') {
    throw new Error('Use a dedicated local PostgreSQL database named thinkz_rt11_test.');
  }
  url.searchParams.delete('schema');
  const schema = `rt11_test_${crypto.randomBytes(8).toString('hex')}`;
  if (!/^rt11_test_[0-9a-f]{16}$/.test(schema)) throw new Error('Invalid temporary schema name.');
  const db = new Client({ connectionString: url.toString(), connectionTimeoutMillis: 10000 });
  await db.connect();
  let created = false;
  try {
    await db.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    await db.query(`SET search_path TO "${schema}"`);
    await db.query(`CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'INACTIVE');
      CREATE TABLE "User" (
        "id" SERIAL PRIMARY KEY, "email" TEXT NOT NULL UNIQUE, "password" TEXT NOT NULL DEFAULT '',
        "name" TEXT, "role" TEXT NOT NULL DEFAULT 'Learner', "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
        "emailVerifiedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT INTO "User" ("id", "email", "name") VALUES
        (1, 'rt11-one@example.test', 'Test One'), (2, 'rt11-two@example.test', 'Test Two');`);
    const migration = fs.readFileSync(path.join(__dirname, '../prisma/migrations/20261222150000_user_notifications/migration.sql'), 'utf8');
    await db.query(migration);
    const isolated = new URL(url);
    isolated.searchParams.set('schema', schema);
    const env = { ...process.env, DATABASE_URL: isolated.toString(), NOTIFICATIONS_DB_TEST_ACTIVE: '1' };
    const result = spawnSync(process.execPath, ['--test', 'test/notificationPersistence.database.test.js'], {
      cwd: path.join(__dirname, '..'), env, stdio: 'inherit', timeout: 180000,
    });
    if (result.error || result.status !== 0) throw new Error('Notification persistence test failed.');
  } finally {
    if (created) await db.query(`DROP SCHEMA "${schema}" CASCADE`);
    await db.end();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
