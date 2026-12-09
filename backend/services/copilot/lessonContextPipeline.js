const { collectQualitySignals, assessContextQuality } = require("./contextQuality");

const MAX_CONTEXT_BYTES = 3999;
const TRUNCATED = "\n[...truncated]";
const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_LOCAL_ENTRIES = 128;

const keyFor = (id, updatedAt) => `copilot:lesson-context:v2:${id}:${new Date(updatedAt ?? 0).getTime()}`;

// For a byte-based tokenizer one UTF-8 byte is a conservative upper bound
// of one token. Split on code points so no chunk contains broken Unicode.
function chunkText(text, limit = MAX_CONTEXT_BYTES) {
    const chunks = [];
    let chunk = "";
    let size = 0;
    for (const character of text) {
        const bytes = Buffer.byteLength(character);
        if (size + bytes > limit) {
            chunks.push(chunk);
            chunk = "";
            size = 0;
        }
        chunk += character;
        size += bytes;
    }
    if (chunk) chunks.push(chunk);
    return chunks;
}

function prefixByBytes(text, limit) {
    let bytes = 0;
    let end = 0;
    for (const character of text) {
        bytes += Buffer.byteLength(character);
        if (bytes > limit) break;
        end += character.length;
    }
    return text.slice(0, end);
}

function capContext(text) {
    if (Buffer.byteLength(text) <= MAX_CONTEXT_BYTES) return text;
    return prefixByBytes(text, MAX_CONTEXT_BYTES - Buffer.byteLength(TRUNCATED)) + TRUNCATED;
}

function buildContextSections(lesson) {
    const module = lesson.module;
    const questions = (module?.assessments ?? []).flatMap((assessment) =>
        assessment.questions.map((question) => question.questionText)
    );
    return [
        [
            `Course: ${module?.course?.title || "Unknown course"}`,
            `Module: ${module?.title || "Unknown module"}`,
            `Lesson: ${lesson.title}`,
            lesson.description && `Summary: ${lesson.description}`,
        ].filter(Boolean).join("\n"),
        lesson.content && `Lesson notes:\n${lesson.content}`,
        lesson.transcript && `Lesson transcript:\n${lesson.transcript}`,
        questions.length && `Assessment questions:\n${questions.join("\n")}`,
    ].filter(Boolean).map((section) => chunkText(section));
}

function renderContext(sections) {
    let remaining = MAX_CONTEXT_BYTES - (sections.length - 1) * 2;
    return sections.map((chunks, index) => {
        const share = Math.floor(remaining / (sections.length - index));
        const first = chunks[0];
        const section = chunks.length > 1 || Buffer.byteLength(first) > share
            ? prefixByBytes(first, share - Buffer.byteLength(TRUNCATED)) + TRUNCATED
            : first;
        remaining -= Buffer.byteLength(section);
        return section;
    }).join("\n\n");
}

function createRedisCache() {
    let client;
    let connection;
    function getClient() {
        if (!process.env.REDIS_URL || client) return client;
        const { createClient } = require("@redis/client");
        client = createClient({
            url: process.env.REDIS_URL,
            disableOfflineQueue: true,
            socket: { connectTimeout: 1500, reconnectStrategy: (attempt) => attempt < 2 ? 100 * (attempt + 1) : false },
        });
        client.on("error", () => { /* The local cache remains available. */ });
        connection = client.connect().catch(() => { client = undefined; });
        return client;
    }
    return {
        async get(key) {
            const redis = getClient();
            if (!redis?.isReady) return null;
            const { commandOptions } = require("@redis/client");
            const value = await redis.get(commandOptions({ signal: AbortSignal.timeout(100) }), key);
            return value ? JSON.parse(value) : null;
        },
        async set(key, sections, ttlMs) {
            const redis = getClient();
            if (!redis) return;
            if (!redis.isReady) await connection;
            const { commandOptions } = require("@redis/client");
            if (redis.isReady) {
                await redis.set(commandOptions({ signal: AbortSignal.timeout(100) }), key, JSON.stringify(sections), { PX: ttlMs });
            }
        },
    };
}

function createLessonContextPipeline({ prisma, cache = createRedisCache(), ttlMs = CACHE_TTL_MS, onError = console.warn }) {
    const local = new Map();
    const pending = new Set();
    const inFlight = new Map();
    let worker;
    let generation = 0;

    function render(entry) {
        const transcriptSection = entry.sections.find((chunks) => chunks[0]?.startsWith("Lesson transcript:\n"));
        const transcript = transcriptSection?.join("").slice("Lesson transcript:\n".length).trim() || "";
        return {
            context: renderContext(entry.sections), quality: assessContextQuality(entry.qualitySignals),
            transcript: capContext(transcript),
            transcriptTruncated: Buffer.byteLength(transcript) > MAX_CONTEXT_BYTES,
        };
    }

    async function readDetails(id, updatedAt) {
        const key = keyFor(id, updatedAt);
        const entry = local.get(key);
        if (entry?.expiresAt > Date.now()) return render(entry);
        local.delete(key);
        try {
            const cached = await cache.get(key);
            return cached ? render(cached) : null;
        } catch {
            return null;
        }
    }

    async function extract(id, jobGeneration) {
        const lesson = await prisma.lesson.findUnique({
            where: { id },
            select: {
                title: true,
                description: true,
                content: true,
                transcript: true,
                durationSeconds: true,
                duration: true,
                notesUpdatedAt: true,
                updatedAt: true,
                module: {
                    select: {
                        title: true,
                        course: { select: { title: true } },
                        assessments: {
                            where: { status: "ACTIVE" },
                            orderBy: { id: "asc" },
                            select: {
                                questions: {
                                    orderBy: [{ order: "asc" }, { id: "asc" }],
                                    select: { questionText: true },
                                },
                            },
                        },
                    },
                },
            },
        });
        if (!lesson || generation !== jobGeneration) return null;
        const key = keyFor(id, lesson.updatedAt);
        const entry = { sections: buildContextSections(lesson), qualitySignals: collectQualitySignals(lesson) };
        if (local.size >= MAX_LOCAL_ENTRIES) local.delete(local.keys().next().value);
        local.set(key, { ...entry, expiresAt: Date.now() + ttlMs });
        Promise.resolve().then(() => cache.set(key, entry, ttlMs)).catch((error) => {
            onError("[copilot] Lesson context cache write failed:", error.code || error.name);
        });
        return render(entry);
    }

    function prepare(id) {
        if (inFlight.has(id)) return inFlight.get(id);
        const job = extract(id, generation).finally(() => {
            if (inFlight.get(id) === job) inFlight.delete(id);
        });
        inFlight.set(id, job);
        return job;
    }

    function schedule(id) {
        pending.add(Number(id));
        if (worker) return worker;
        worker = new Promise((resolve) => setImmediate(resolve)).then(async () => {
            while (pending.size) {
                const next = pending.values().next().value;
                pending.delete(next);
                try {
                    await prepare(next);
                } catch (error) {
                    onError("[copilot] Lesson context preparation failed:", error.code || error.name);
                }
            }
        }).finally(() => { worker = undefined; });
        return worker;
    }

    function invalidate(id) {
        inFlight.delete(Number(id));
        const prefix = `copilot:lesson-context:v2:${Number(id)}:`;
        for (const key of local.keys()) {
            if (key.startsWith(prefix)) local.delete(key);
        }
        // A successful lesson edit changes updatedAt, so readers immediately
        // switch to a new Redis key. The obsolete key expires through its TTL.
    }

    function reset() {
        generation += 1;
        pending.clear();
        inFlight.clear();
        local.clear();
    }

    return {
        read: async (id, updatedAt) => (await readDetails(id, updatedAt))?.context ?? null,
        readDetails, prepare, schedule, invalidate, reset, size: () => local.size,
    };
}

module.exports = { capContext, chunkText, createLessonContextPipeline, MAX_CONTEXT_BYTES };
