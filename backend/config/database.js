require("dotenv").config();

const { PrismaClient } = require("@prisma/client");

const prisma = new PrismaClient({
    log: process.env.PRISMA_LOG_QUERIES === "true"
        ? ["query", "info", "warn", "error"]
        : ["warn", "error"],
});

async function connectDB() {
    try {
        await prisma.$connect();
        console.log("✅ Prisma Connected Successfully");
    } catch (error) {
        console.error("❌ Prisma Connection Failed");
        console.error(error);
        // Socket-only verification does not require PostgreSQL. This opt-in
        // mode is intentionally disabled in normal development and production.
        if (process.env.ALLOW_DB_OFFLINE === "true") {
            console.warn("⚠️ Continuing without PostgreSQL because ALLOW_DB_OFFLINE=true");
            return;
        }
        process.exit(1);
    }
}

// Node test workers stub this client in memory; importing it must not start a
// real database connection or terminate the worker before those stubs run.
// Normal application startup still connects and fails fast on database errors.
if (!process.env.NODE_TEST_CONTEXT) connectDB();

module.exports = prisma;
