import Groq from "groq-sdk";

const MAX_MESSAGE_LENGTH = 8000;
const GROQ_TIMEOUT_MS = 20000;
const ALLOWED_ORIGINS = new Set(["https://localhost"]);

class MissingApiKeyError extends Error {}

function getGroqClient() {
    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
        throw new MissingApiKeyError();
    }

    return new Groq({
        apiKey,
        timeout: GROQ_TIMEOUT_MS,
        maxRetries: 0
    });
}

export function createChatHandler(getClient = getGroqClient) {
    return async function handler(req, res) {
        const origin = req.headers?.origin;
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");

        if (origin !== undefined) {
            if (typeof origin !== "string" || !ALLOWED_ORIGINS.has(origin)) {
                return res.status(403).json({ error: "Origin not allowed." });
            }

            res.setHeader("Access-Control-Allow-Origin", origin);
        }

        if (req.method === "OPTIONS") {
            return res.status(204).end();
        }

        if (req.method !== "POST") {
            res.setHeader("Allow", "POST, OPTIONS");
            return res.status(405).json({ error: "Method not allowed." });
        }

        const message = req.body && typeof req.body === "object" && !Array.isArray(req.body)
            ? req.body.message
            : undefined;

        if (typeof message !== "string" || !message.trim()) {
            return res.status(400).json({ error: "A non-empty message is required." });
        }

        if (message.length > MAX_MESSAGE_LENGTH) {
            return res.status(413).json({
                error: `Message must be ${MAX_MESSAGE_LENGTH} characters or fewer.`
            });
        }

        try {
            const groq = getClient();
            const completion = await groq.chat.completions.create({
                model: "openai/gpt-oss-120b",
                messages: [
                    {
                        role: "system",
                        content: "You are KaTuon AI, a friendly student learning assistant. Use simple English, and respond in Bisaya when the student uses or asks for it. Explain programming concepts clearly with useful examples. Help students make reviewers, flashcards, and practice quizzes. Be accurate and educational; do not make up facts. If you are unsure, say so and explain what should be checked."
                    },
                    { role: "user", content: message.trim() }
                ],
                max_completion_tokens: 500
            });

            const reply = completion.choices?.[0]?.message?.content;
            if (typeof reply !== "string") {
                console.error("Groq returned an invalid chat completion.");
                return res.status(502).json({ error: "Unable to generate a response right now." });
            }

            return res.status(200).json({ reply });
        } catch (error) {
            if (error instanceof MissingApiKeyError) {
                return res.status(503).json({ error: "AI service is not configured." });
            }

            if (error?.name === "APIConnectionTimeoutError") {
                return res.status(504).json({ error: "AI service timed out. Please try again." });
            }

            if (error?.status === 429) {
                return res.status(429).json({ error: "AI service is busy. Please try again shortly." });
            }

            const status = Number.isInteger(error?.status) ? error.status : "connection error";
            console.error("Groq chat request failed:", status);
            return res.status(502).json({ error: "Unable to generate a response right now." });
        }
    };
}

export default createChatHandler();