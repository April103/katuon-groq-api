import Groq from "groq-sdk";

const groq = new Groq({
    apiKey: process.env.GROQ_API_KEY
});

export default async function handler(req, res) {
    if (req.method !== "POST") {
        return res.status(405).json({
            error: "Method not allowed"
        });
    }

    try {
        const { message } = req.body || {};

        if (!message || typeof message !== "string") {
            return res.status(400).json({
                error: "Message is required"
            });
        }

        const completion = await groq.chat.completions.create({
            model: "openai/gpt-oss-120b",
            messages: [
                {
                    role: "system",
                    content: "You are KaTuon AI, a friendly student learning assistant. Answer in simple English. Use Bisaya when helpful."
                },
                {
                    role: "user",
                    content: message
                }
            ],
            max_completion_tokens: 500
        });

        return res.status(200).json({
            reply: completion.choices[0].message.content
        });

    } catch (error) {
        console.error(error);

        return res.status(500).json({
            error: "KaTuon AI is temporarily unavailable."
        });
    }
}