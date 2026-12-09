const DAY_MS = 86400000;
const COMMON_WORDS = new Set("about after apply before choose correct could does explain following how into lesson most should that their there these they this those using what when where which while with would your".split(" "));

function seconds(time) {
    return time.replace(",", ".").split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

function transcriptCoverage(transcript, duration) {
    if (!transcript || !(duration > 0)) return null;
    const pattern = /^(\s*(?:\d{1,3}:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d{1,3}:)?\d{2}:\d{2}[.,]\d{3})[^\r\n]*\r?\n[^\r\n]+/gm;
    const ranges = [...transcript.matchAll(pattern)].map(([, start, end]) =>
        [Math.min(duration, seconds(start)), Math.min(duration, seconds(end))]
    ).filter(([start, end]) => end > start).sort(([left], [right]) => left - right);
    if (!ranges.length) return null;
    let seen = 0;
    let previousEnd = 0;
    for (const [start, end] of ranges) {
        seen += Math.max(0, end - Math.max(start, previousEnd));
        previousEnd = Math.max(previousEnd, end);
    }
    return 100 * seen / duration;
}

function words(value) {
    return (String(value ?? "").toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
        .filter((word) => !COMMON_WORDS.has(word));
}

function collectQualitySignals(lesson) {
    const terms = new Set(words([lesson.title, lesson.description, lesson.content, lesson.transcript].filter(Boolean).join(" ")));
    const questions = (lesson.module?.assessments ?? []).flatMap((assessment) => assessment.questions);
    return {
        coverage: transcriptCoverage(lesson.transcript, lesson.durationSeconds || 60 * Number(lesson.duration)),
        notesUpdatedAt: lesson.content?.trim() ? lesson.notesUpdatedAt : null,
        questionCount: questions.length,
        alignedCount: questions.filter(({ questionText }) => words(questionText).some((word) => terms.has(word))).length,
    };
}

function assessContextQuality(signals, now = Date.now()) {
    const notesAgeMs = signals.notesUpdatedAt ? now - new Date(signals.notesUpdatedAt).getTime() : Infinity;
    const issues = [];
    if (!(signals.coverage > 90)) issues.push("Add or correct timed captions covering more than 90% of the video.");
    if (!(notesAgeMs >= 0 && notesAgeMs < 30 * DAY_MS)) issues.push("Add or review lesson notes and save the updated content.");
    if (!signals.questionCount || signals.alignedCount !== signals.questionCount) {
        issues.push("Review assessment questions for terminology and concepts taught in this lesson.");
    }
    return {
        score: Math.round(100 * (3 - issues.length) / 3),
        flagged: issues.length > 0,
        transcriptCoverage: signals.coverage,
        issues,
    };
}

module.exports = { transcriptCoverage, collectQualitySignals, assessContextQuality };
