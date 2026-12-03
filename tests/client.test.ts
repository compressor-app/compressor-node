import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import DefaultExport, {
    Compressor,
    CompressorError,
    ConnectionError,
    TimeoutError,
    VERSION,
    webhooks
} from "../src/index";
import { sleep } from "../src/internal/sleep";
import { RESULT, Stub, fastSleep } from "./helpers";

vi.mock("../src/internal/sleep", () => ({ sleep: vi.fn() }));

const stub = new Stub();

const ACCOUNT = {
    id: "5b0f6a57-1c07-4d43-9d5c-0a3f6a1f8f0e",
    account: { id: "h1XcZFhCJT", max_file_size: 128000000 },
    key: { name: "Production", prefix: "ME59Z5a6" },
    quota: { limit: 50000000000, used: 1873201442, remaining: 48126798558, resets_at: 1767225600 }
};

beforeAll(() => stub.start());
afterAll(() => stub.stop());

beforeEach(() => {
    stub.reset();
    vi.mocked(sleep).mockReset().mockImplementation(fastSleep);
});

afterEach(() => {
    vi.unstubAllEnvs();
});

describe("construction", () => {
    it("has a default export, a named export and static webhooks", () => {
        expect(DefaultExport).toBe(Compressor);
        expect(Compressor.webhooks).toBe(webhooks);
    });

    it("fails without an API key", () => {
        vi.stubEnv("COMPRESSOR_API_KEY", "");

        expect(() => new Compressor()).toThrow(CompressorError);
        expect(() => new Compressor()).toThrow(/COMPRESSOR_API_KEY/);
    });

    it("rejects invalid settings", () => {
        expect(() => new Compressor({ apiKey: "k", timeout: 0 })).toThrow(TypeError);
        expect(() => new Compressor({ apiKey: "k", maxRetries: -1 })).toThrow(TypeError);
    });

    it("keeps its version in step with package.json", () => {
        const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

        expect(VERSION).toBe(pkg.version);
    });
});

describe("requests", () => {
    it("sends the API key as a bearer token, with a User-Agent", async () => {
        stub.enqueue({ json: ACCOUNT });

        const client = new Compressor({ apiKey: "key-from-options", baseUrl: stub.url });
        const account = await client.account.get();

        expect(account).toEqual(ACCOUNT);
        expect(account.account.max_file_size).toBe(128000000);

        const [request] = stub.requests;

        expect(request?.method).toBe("GET");
        expect(request?.path).toBe("/v1/account");
        expect(request?.headers.authorization).toBe("Bearer key-from-options");
        expect(request?.headers["user-agent"]).toBe(`compressor-node/${VERSION} (node/${process.versions.node})`);
        expect(request?.headers["idempotency-key"]).toBeUndefined();
    });

    it("falls back to COMPRESSOR_API_KEY", async () => {
        vi.stubEnv("COMPRESSOR_API_KEY", "key-from-env");
        stub.enqueue({ json: ACCOUNT });

        await new Compressor({ baseUrl: stub.url }).account.get();

        expect(stub.requests[0]?.headers.authorization).toBe("Bearer key-from-env");
    });

    it("tolerates a trailing slash in the base URL", async () => {
        stub.enqueue({ json: ACCOUNT });

        await new Compressor({ apiKey: "k", baseUrl: `${stub.url}/` }).account.get();

        expect(stub.requests[0]?.path).toBe("/v1/account");
    });

    it("uses an injected fetch", async () => {
        const calls: Array<{ url: string; init: RequestInit | undefined }> = [];

        const client = new Compressor({
            apiKey: "k",
            fetch: async (input, init) => {
                calls.push({ url: String(input), init });

                return new Response(JSON.stringify(RESULT), { status: 200 });
            }
        });

        const job = await client.fetch("https://example.com/a.png");

        expect(job.status).toBe("completed");
        expect(calls).toHaveLength(1);
        expect(calls[0]?.url).toBe("https://api.compressor.app/v1/fetch");
        expect(calls[0]?.init).not.toHaveProperty("dispatcher");
    });
});

describe("timeouts and network failures", () => {
    it("throws TimeoutError when the client timeout runs out", async () => {
        stub.enqueue({ json: ACCOUNT, delay: 300 });

        const client = new Compressor({ apiKey: "k", baseUrl: stub.url, timeout: 30, maxRetries: 0 });
        const error = await client.account.get().catch((err: unknown) => err);

        expect(error).toBeInstanceOf(TimeoutError);
        expect(error).toBeInstanceOf(ConnectionError);
        expect(error).toBeInstanceOf(CompressorError);
    });

    it("applies a per-request timeout to upload and fetch", async () => {
        stub.enqueue({ json: RESULT, delay: 300 });

        const client = new Compressor({ apiKey: "k", baseUrl: stub.url, maxRetries: 0 });

        await expect(client.fetch("https://example.com/a.png", {}, { timeout: 30 })).rejects.toBeInstanceOf(
            TimeoutError
        );
    });

    it("retries a timeout", async () => {
        stub.enqueue({ json: ACCOUNT, delay: 300 }, { json: ACCOUNT });

        const client = new Compressor({ apiKey: "k", baseUrl: stub.url, timeout: 100, maxRetries: 1 });

        await expect(client.account.get()).resolves.toEqual(ACCOUNT);
        expect(stub.requests).toHaveLength(2);
    });

    it("throws ConnectionError when the server cannot be reached, after retrying", async () => {
        const client = new Compressor({ apiKey: "k", baseUrl: "http://127.0.0.1:1", maxRetries: 2 });
        const error = await client.account.get().catch((err: unknown) => err);

        expect(error).toBeInstanceOf(ConnectionError);
        expect(error).not.toBeInstanceOf(TimeoutError);
        expect(vi.mocked(sleep)).toHaveBeenCalledTimes(2);
    });

    it("stops when the caller's signal aborts, without retrying", async () => {
        const controller = new AbortController();

        // Abort once the request has reached the server, then keep it waiting.
        stub.enqueue(() => {
            controller.abort();

            return { json: ACCOUNT, delay: 50 };
        });

        const client = new Compressor({ apiKey: "k", baseUrl: stub.url });

        await expect(client.account.get({ signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
        expect(stub.requests).toHaveLength(1);
        expect(vi.mocked(sleep)).not.toHaveBeenCalled();
    });
});
