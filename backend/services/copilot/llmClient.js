/*
 * OpenAI Chat Completions streaming client for the copilot.
 *
 * streamChat() is an async generator yielding:
 *   { type: "token", text }                         for each content delta
 *   { type: "usage", promptTokens, completionTokens } once, at the end (if sent)
 *
 * Environment:
 *   OPENAI_API_KEY / COPILOT_SECRET_ID  key source (see config/secrets.js)
 *   COPILOT_MODEL                       default "gpt-4o-mini"
 *   OPENAI_BASE_URL                     default "https://api.openai.com/v1"
 *   COPILOT_TIMEOUT_MS                  default 60000
 *   COPILOT_PROVIDER                    "openai" (default) or "mock" (J-02:
 *                                       deterministic local generator, no key)
 */
const { getSecret, SecretConfigError } = require("../../config/secrets");

class CopilotError extends Error {
    constructor(status, code, message) {
        super(message);
        this.name = "CopilotError";
        this.status = status;
        this.code = code;
    }
}

const isMock = () => String(process.env.COPILOT_PROVIDER || "").trim().toLowerCase() === "mock";

function config() {
    const timeout = Number(process.env.COPILOT_TIMEOUT_MS);
    return {
        provider: isMock() ? "mock" : "openai",
        model: isMock() ? require("./mockLlm").MODEL : process.env.COPILOT_MODEL || "gpt-4o-mini",
        baseUrl: (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, ""),
        timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : 60000,
    };
}

async function resolveKey() {
    let key;
    try {
        key = await getSecret("OPENAI_API_KEY");
    } catch (error) {
        console.error("[copilot] could not read the provider key:", error.message);
        if (error instanceof SecretConfigError) {
            throw new CopilotError(503, "COPILOT_NOT_CONFIGURED", "Copilot is not configured on this server.");
        }
        throw new CopilotError(502, "COPILOT_SECRET_UNAVAILABLE", "Copilot is temporarily unavailable.");
    }
    if (!key) throw new CopilotError(503, "COPILOT_NOT_CONFIGURED", "Copilot is not configured on this server.");
    return key;
}

function mapProviderError(status, detail) {
    console.error(`[copilot] provider error HTTP ${status}: ${String(detail || "").slice(0, 300)}`);
    if (status === 401 || status === 403) {
        return new CopilotError(502, "COPILOT_PROVIDER_AUTH", "Copilot is temporarily unavailable.");
    }
    if (status === 429) return new CopilotError(503, "COPILOT_PROVIDER_BUSY", "Copilot is busy. Please try again shortly.");
    return new CopilotError(502, "COPILOT_PROVIDER_ERROR", "Copilot is temporarily unavailable.");
}

/**
 * @param {{ messages: {role:string,content:string}[], maxTokens?: number,
 *           temperature?: number, signal?: AbortSignal, modelOverride?: string }} options
 */
async function* streamChat({ messages, maxTokens = 600, temperature = 0.3, signal, modelOverride }) {
    if (modelOverride !== undefined && (typeof modelOverride !== 'string' || !modelOverride.trim() || modelOverride.length > 200)) {
        throw new TypeError('Invalid model override.');
    }
    if (isMock()) {
        yield* require("./mockLlm").mockStream({ messages, signal });
        if (signal?.aborted) throw new CopilotError(499, "CLIENT_CLOSED", "Request cancelled.");
        return;
    }
    const { model: defaultModel, baseUrl, timeoutMs } = config();
    // The override is supplied by trusted server-side configuration, never
    // directly from a client request. Keep it scoped to this invocation.
    const model = modelOverride === undefined ? defaultModel : modelOverride.trim();
    const key = await resolveKey();

    if (key.startsWith("mock-")) {
        if (process.env.NODE_ENV === "production") {
            throw new CopilotError(503, "COPILOT_NOT_CONFIGURED", "Configure a real Copilot provider before using this feature in production.");
        }
        yield* require("./mockLlm").mockStream({ messages, signal });
        if (signal?.aborted) throw new CopilotError(499, "CLIENT_CLOSED", "Request cancelled.");
        return;
    }

    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

    let response;
    try {
        response = await fetch(`${baseUrl}/chat/completions`, {
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: JSON.stringify({
                model,
                messages,
                max_tokens: maxTokens,
                temperature,
                stream: true,
                stream_options: { include_usage: true },
            }),
            signal: combined,
        });
    } catch (error) {
        if (signal?.aborted) throw new CopilotError(499, "CLIENT_CLOSED", "Request cancelled.");
        if (timeoutSignal.aborted) throw new CopilotError(504, "COPILOT_TIMEOUT", "Copilot took too long to respond.");
        console.error("[copilot] could not reach provider:", error.message);
        throw new CopilotError(502, "COPILOT_PROVIDER_UNREACHABLE", "Copilot is temporarily unavailable.");
    }

    if (!response.ok) {
        let detail = "";
        try { detail = (await response.json())?.error?.message; } catch { /* ignore */ }
        throw mapProviderError(response.status, detail);
    }

    const decoder = new TextDecoder();
    let buffer = "";
    let usage = null;
    try {
        for await (const chunk of response.body) {
            buffer += decoder.decode(chunk, { stream: true });
            let newline;
            while ((newline = buffer.indexOf("\n")) !== -1) {
                const line = buffer.slice(0, newline).trim();
                buffer = buffer.slice(newline + 1);
                if (!line.startsWith("data:")) continue;
                const data = line.slice(5).trim();
                if (data === "[DONE]") continue;
                let event;
                try { event = JSON.parse(data); } catch { continue; }
                const text = event.choices?.[0]?.delta?.content;
                if (text) yield { type: "token", text };
                if (event.usage) usage = event.usage;
            }
        }
    } catch (error) {
        if (signal?.aborted) throw new CopilotError(499, "CLIENT_CLOSED", "Request cancelled.");
        if (timeoutSignal.aborted) throw new CopilotError(504, "COPILOT_TIMEOUT", "Copilot took too long to respond.");
        throw new CopilotError(502, "COPILOT_PROVIDER_ERROR", "Copilot stream was interrupted.");
    }

    if (usage) {
        yield { type: "usage", promptTokens: usage.prompt_tokens ?? null, completionTokens: usage.completion_tokens ?? null };
    }
}

module.exports = { streamChat, CopilotError, config };
