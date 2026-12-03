import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    APIError,
    AuthenticationError,
    BadRequestError,
    Compressor,
    CompressorError,
    ConflictError,
    FileTooLargeError,
    InternalServerError,
    NotFoundError,
    PermissionDeniedError,
    QuotaExceededError,
    RateLimitError,
    UnprocessableEntityError,
    UnsupportedMediaError,
    ValidationError
} from "../src/index";
import { sleep } from "../src/internal/sleep";
import { RESULT, Stub, apiError, fastSleep } from "./helpers";

vi.mock("../src/internal/sleep", () => ({ sleep: vi.fn() }));

const stub = new Stub();
const delays = (): number[] => vi.mocked(sleep).mock.calls.map(([ms]) => ms);

let client: Compressor;

beforeAll(async () => {
    await stub.start();
    client = new Compressor({ apiKey: "k", baseUrl: stub.url });
});

afterAll(() => stub.stop());

beforeEach(() => {
    stub.reset();
    vi.mocked(sleep).mockReset().mockImplementation(fastSleep);
});

describe("error classes", () => {
    const cases: Array<[number, string, new (...args: never[]) => APIError]> = [
        [400, "url_required", BadRequestError],
        [401, "invalid_api_key", AuthenticationError],
        [402, "quota_exceeded", QuotaExceededError],
        [403, "api_access_not_included", PermissionDeniedError],
        [404, "job_not_found", NotFoundError],
        [409, "idempotency_in_progress", ConflictError],
        [413, "file_too_large", FileTooLargeError],
        [415, "unsupported_format", UnsupportedMediaError],
        [422, "fetch_failed", UnprocessableEntityError],
        [422, "validation_failed", ValidationError],
        [429, "rate_limit_exceeded", RateLimitError],
        [500, "internal_error", InternalServerError],
        [502, "bad_gateway", InternalServerError],
        [418, "teapot", APIError]
    ];

    it.each(cases)("maps %i %s", async (status, code, expected) => {
        const reply = apiError(status, code);

        stub.enqueue({ ...reply, headers: { "X-Request-Id": "0c3a7bf4-9986-4f4a-bb72-155e9111c5de" } });

        const quiet = new Compressor({ apiKey: "k", baseUrl: stub.url, maxRetries: 0 });
        const error = await quiet.fetch("https://example.com/a.png").catch((err: unknown) => err);

        expect(error).toBeInstanceOf(expected);
        expect(error).toBeInstanceOf(APIError);
        expect(error).toBeInstanceOf(CompressorError);
        expect((error as APIError).constructor).toBe(expected);
        expect(error).toMatchObject({
            name: expected.name,
            status,
            code,
            message: `Error ${code}`,
            requestId: "0c3a7bf4-9986-4f4a-bb72-155e9111c5de",
            body: reply.json
        });
    });

    it("gives ValidationError its errors and keeps extra fields in the body", async () => {
        const errors = [
            { field: "image.resize", message: "Both 'width' and 'height' must be specified" },
            { field: "image.quality", message: "Unknown parameter" }
        ];

        stub.enqueue(apiError(422, "validation_failed", { errors }), apiError(422, "fetch_failed", { upstream_status: 404 }));

        const error = await client.fetch("https://example.com/a.png").catch((err: unknown) => err);

        expect(error).toBeInstanceOf(ValidationError);
        expect(error).toBeInstanceOf(UnprocessableEntityError);
        expect((error as ValidationError).errors).toEqual(errors);

        const other = await client.fetch("https://example.com/a.png").catch((err: unknown) => err);

        expect(other).not.toBeInstanceOf(ValidationError);
        expect((other as APIError).body).toMatchObject({ upstream_status: 404 });
    });

    it("gives RateLimitError the Retry-After seconds", async () => {
        stub.enqueue({ ...apiError(429, "rate_limit_exceeded"), headers: { "Retry-After": "778" } });

        const error = await client.account.get().catch((err: unknown) => err);

        expect(error).toBeInstanceOf(RateLimitError);
        expect((error as RateLimitError).retryAfter).toBe(778);
        // More than 60 seconds: thrown at once, not retried.
        expect(stub.requests).toHaveLength(1);
        expect(delays()).toEqual([]);
    });

    it("falls back to the X-Request-Id header and the status for a body that is not JSON", async () => {
        stub.enqueue({ status: 404, body: "not here", headers: { "X-Request-Id": "req-1" } });

        const error = await client.account.get().catch((err: unknown) => err);

        expect(error).toBeInstanceOf(NotFoundError);
        expect(error).toMatchObject({ message: "HTTP 404", code: null, requestId: "req-1", body: "not here" });
    });
});

describe("retries", () => {
    it("retries a 503 and sends the same Idempotency-Key on both attempts", async () => {
        stub.enqueue(apiError(503, "unavailable"), { json: RESULT });

        const job = await client.upload(Buffer.from("abc"), { image: { compression: "high" } });

        expect(job.status).toBe("completed");
        expect(stub.requests).toHaveLength(2);

        const [first, second] = stub.requests;

        expect(first!.headers["idempotency-key"]).toBeTruthy();
        expect(second!.headers["idempotency-key"]).toBe(first!.headers["idempotency-key"]);
        expect(second!.body.equals(first!.body)).toBe(true);

        expect(delays()).toHaveLength(1);
        expect(delays()[0]).toBeGreaterThanOrEqual(375);
        expect(delays()[0]).toBeLessThanOrEqual(500);
    });

    it("uses a new Idempotency-Key for every call", async () => {
        stub.enqueue({ json: RESULT }, { json: RESULT });

        await client.fetch("https://example.com/a.png");
        await client.fetch("https://example.com/a.png");

        expect(stub.requests[0]!.headers["idempotency-key"]).not.toBe(stub.requests[1]!.headers["idempotency-key"]);
    });

    it.each([408, 409, 500, 502])("retries a %i", async (status) => {
        stub.enqueue(apiError(status, "temporary"), { json: RESULT });

        await expect(client.fetch("https://example.com/a.png")).resolves.toMatchObject({ status: "completed" });
        expect(stub.requests).toHaveLength(2);
    });

    it("backs off exponentially and gives up after maxRetries", async () => {
        stub.enqueue(apiError(503, "a"), apiError(503, "b"), apiError(503, "c"), apiError(503, "d"));

        const patient = new Compressor({ apiKey: "k", baseUrl: stub.url, maxRetries: 3 });
        const error = await patient.account.get().catch((err: unknown) => err);

        expect(error).toBeInstanceOf(InternalServerError);
        expect(error).toMatchObject({ code: "d" });
        expect(stub.requests).toHaveLength(4);

        const [first, second, third] = delays();

        expect(delays()).toHaveLength(3);
        expect(first).toBeGreaterThanOrEqual(375);
        expect(first).toBeLessThanOrEqual(500);
        expect(second).toBeGreaterThanOrEqual(750);
        expect(second).toBeLessThanOrEqual(1000);
        expect(third).toBeGreaterThanOrEqual(1500);
        expect(third).toBeLessThanOrEqual(2000);
    });

    it("honours maxRetries per request", async () => {
        stub.enqueue(apiError(503, "a"), { json: RESULT });

        await expect(client.fetch("https://example.com/a.png", {}, { maxRetries: 0 })).rejects.toBeInstanceOf(
            InternalServerError
        );
        expect(stub.requests).toHaveLength(1);
    });

    it("waits for Retry-After on a 429", async () => {
        stub.enqueue({ ...apiError(429, "rate_limit_exceeded"), headers: { "Retry-After": "3" } }, { json: RESULT });

        await client.fetch("https://example.com/a.png");

        expect(stub.requests).toHaveLength(2);
        expect(delays()).toEqual([3000]);
    });

    it("waits for Retry-After on a 409", async () => {
        stub.enqueue(
            { ...apiError(409, "idempotency_in_progress"), headers: { "Retry-After": "5" } },
            { json: RESULT }
        );

        const job = await client.fetch("https://example.com/a.png");

        expect(job.status).toBe("completed");
        expect(stub.requests).toHaveLength(2);
        expect(stub.requests[1]!.headers["idempotency-key"]).toBe(stub.requests[0]!.headers["idempotency-key"]);
        expect(delays()).toEqual([5000]);
    });

    it("does not retry a 409 whose Retry-After is more than 60 seconds", async () => {
        stub.enqueue({ ...apiError(409, "idempotency_in_progress"), headers: { "Retry-After": "61" } });

        await expect(client.fetch("https://example.com/a.png")).rejects.toBeInstanceOf(ConflictError);
        expect(stub.requests).toHaveLength(1);
        expect(delays()).toEqual([]);
    });

    it.each([400, 401, 402, 403, 404, 413, 415, 422])("does not retry a %i", async (status) => {
        stub.enqueue(apiError(status, status === 422 ? "validation_failed" : "nope"), { json: RESULT });

        await expect(client.fetch("https://example.com/a.png")).rejects.toBeInstanceOf(APIError);
        expect(stub.requests).toHaveLength(1);
        expect(delays()).toEqual([]);
    });
});
