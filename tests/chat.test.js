import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatHandler } from "../api/chat.js";

function createResponse() {
    return {
        statusCode: undefined,
        headers: {},
        body: undefined,
        setHeader(name, value) {
            this.headers[name] = value;
        },
        status(code) {
            this.statusCode = code;
            return this;
        },
        end() {
            this.ended = true;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };
}

function createRequest(method, body, origin) {
    return {
        method,
        body,
        headers: origin === undefined ? {} : { origin }
    };
}

test("answers allowed Cordova OPTIONS preflights without calling Groq", async () => {
    let called = false;
    const response = createResponse();
    await createChatHandler(() => {
        called = true;
        throw new Error("Groq must not be called for preflight");
    })(createRequest("OPTIONS", undefined, "https://localhost"), response);

    assert.equal(response.statusCode, 204);
    assert.equal(response.ended, true);
    assert.equal(response.body, undefined);
    assert.equal(response.headers["Access-Control-Allow-Origin"], "https://localhost");
    assert.equal(response.headers["Access-Control-Allow-Methods"], "POST, OPTIONS");
    assert.equal(response.headers["Access-Control-Allow-Headers"], "Content-Type");
    assert.equal(response.headers.Vary, "Origin");
    assert.equal(called, false);
});

test("rejects untrusted and null origins without granting CORS access", async (t) => {
    for (const origin of ["https://attacker.example", "null"]) {
        await t.test(origin, async () => {
            let called = false;
            const response = createResponse();
            await createChatHandler(() => {
                called = true;
                throw new Error("Groq must not be called for a rejected origin");
            })(createRequest("OPTIONS", undefined, origin), response);

            assert.equal(response.statusCode, 403);
            assert.deepEqual(response.body, { error: "Origin not allowed." });
            assert.equal(response.headers["Access-Control-Allow-Origin"], undefined);
            assert.equal(response.headers.Vary, "Origin");
            assert.equal(called, false);
        });
    }
});

test("rejects methods other than POST and OPTIONS", async () => {
    const response = createResponse();
    await createChatHandler()(createRequest("GET"), response);

    assert.equal(response.statusCode, 405);
    assert.equal(response.headers.Allow, "POST, OPTIONS");
});

test("rejects untrusted origins on normal POST requests before calling Groq", async () => {
    let called = false;
    const response = createResponse();
    await createChatHandler(() => {
        called = true;
        throw new Error("Groq must not be called for a rejected origin");
    })(createRequest("POST", { message: "Hi" }, "https://attacker.example"), response);

    assert.equal(response.statusCode, 403);
    assert.deepEqual(response.body, { error: "Origin not allowed." });
    assert.equal(response.headers["Access-Control-Allow-Origin"], undefined);
    assert.equal(called, false);
});

test("validates messages without calling Groq", async () => {
    let called = false;
    const handler = createChatHandler(() => {
        called = true;
        throw new Error("Groq must not be called for invalid input");
    });

    for (const body of [undefined, {}, { message: "  " }, { message: 12 }, { message: "x".repeat(8001) }]) {
        const response = createResponse();
        await handler(createRequest("POST", body), response);
        assert.ok(response.statusCode === 400 || response.statusCode === 413);
    }

    assert.equal(called, false);
});

test("returns the assistant reply and uses the requested model", async () => {
    let request;
    const handler = createChatHandler(() => ({
        chat: {
            completions: {
                async create(options) {
                    request = options;
                    return { choices: [{ message: { content: "Hello!" } }] };
                }
            }
        }
    }));
    const response = createResponse();

    await handler(createRequest("POST", { message: "  Hi  " }, "https://localhost"), response);

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { reply: "Hello!" });
    assert.equal(response.headers["Access-Control-Allow-Origin"], "https://localhost");
    assert.equal(response.headers.Vary, "Origin");
    assert.equal(response.headers["Access-Control-Allow-Methods"], "POST, OPTIONS");
    assert.equal(response.headers["Access-Control-Allow-Headers"], "Content-Type");
    assert.equal(request.model, "openai/gpt-oss-120b");
    assert.equal(request.messages[1].content, "Hi");
});

test("maps upstream failures to safe responses", async (t) => {
    const cases = [
        {
            name: "timeout",
            getClient: () => ({
                chat: { completions: { create: async () => { throw Object.assign(new Error(), { name: "APIConnectionTimeoutError" }); } } }
            }),
            status: 504,
            body: { error: "AI service timed out. Please try again." }
        },
        {
            name: "rate limit",
            getClient: () => ({
                chat: { completions: { create: async () => { throw Object.assign(new Error(), { status: 429 }); } } }
            }),
            status: 429,
            body: { error: "AI service is busy. Please try again shortly." }
        },
        {
            name: "upstream error",
            getClient: () => ({
                chat: { completions: { create: async () => { throw Object.assign(new Error("sensitive upstream detail"), { status: 500 }); } } }
            }),
            status: 502,
            body: { error: "Unable to generate a response right now." }
        }
    ];

    for (const item of cases) {
        await t.test(item.name, async () => {
            const response = createResponse();
            await createChatHandler(item.getClient)(createRequest("POST", { message: "Help me study" }), response);
            assert.equal(response.statusCode, item.status);
            assert.deepEqual(response.body, item.body);
        });
    }

    await t.test("missing API key", async () => {
        const originalApiKey = process.env.GROQ_API_KEY;
        delete process.env.GROQ_API_KEY;

        try {
            const response = createResponse();
            await createChatHandler()(createRequest("POST", { message: "Help me study" }), response);
            assert.equal(response.statusCode, 503);
            assert.deepEqual(response.body, { error: "AI service is not configured." });
        } finally {
            if (originalApiKey === undefined) {
                delete process.env.GROQ_API_KEY;
            } else {
                process.env.GROQ_API_KEY = originalApiKey;
            }
        }
    });
});
