import { mkdtempSync, rmSync, writeFileSync, createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Compressor, InternalServerError, JobFailedError } from "../src/index";
import { sleep } from "../src/internal/sleep";
import { COMPLETED, ENQUEUED, FAILED, JOB_ID, PROCESSING, RESULT, Stub, apiError, fastSleep, parseForm } from "./helpers";

vi.mock("../src/internal/sleep", () => ({ sleep: vi.fn() }));

const stub = new Stub();
const dir = mkdtempSync(join(tmpdir(), "compressor-node-"));
const file = join(dir, "photo.png");
const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0d, 0x0a, 0x2d, 0x2d]);

let client: Compressor;

beforeAll(async () => {
    writeFileSync(file, bytes);
    await stub.start();
    client = new Compressor({ apiKey: "k", baseUrl: stub.url });
});

afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    await stub.stop();
});

beforeEach(() => {
    stub.reset();
    vi.mocked(sleep).mockReset().mockImplementation(fastSleep);
});

async function sentFile(): Promise<{ name: string; content: Buffer }> {
    const form = await parseForm(stub.requests[0]!);
    const part = form.get("file") as File;

    return { name: part.name, content: Buffer.from(await part.arrayBuffer()) };
}

describe("upload", () => {
    it("sends the file and the options as multipart/form-data", async () => {
        stub.enqueue({ json: RESULT });

        const options = { image: { compression: "ultra", resize: { mode: "cover", width: 640, height: 480 } } } as const;
        const job = await client.upload(file, options);

        expect(job.status).toBe("completed");

        const request = stub.requests[0]!;

        expect(request.method).toBe("POST");
        expect(request.path).toBe("/v1/upload");
        expect(request.headers["content-type"]).toMatch(/^multipart\/form-data; boundary=/);
        expect(request.headers["content-length"]).toBe(String(request.body.length));
        expect(request.headers["idempotency-key"]).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
        );

        // The options travel as a JSON part: Content-Type application/json
        // and no file name, so the API reads it as a field, not as a file.
        const raw = request.body.toString("latin1");

        expect(raw).toContain(
            `Content-Disposition: form-data; name="data"\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(options)}\r\n`
        );
        expect(raw).toContain(
            'Content-Disposition: form-data; name="file"; filename="photo.png"\r\nContent-Type: application/octet-stream\r\n\r\n'
        );

        const form = await parseForm(request);

        expect([...form.keys()].sort()).toEqual(["data", "file"]);
        expect(typeof form.get("data")).toBe("string");
        expect(JSON.parse(form.get("data") as string)).toEqual(options);
        expect(await sentFile()).toEqual({ name: "photo.png", content: bytes });
    });

    it("leaves the data part out when there are no options", async () => {
        stub.enqueue({ json: RESULT });

        await client.upload(file);

        const form = await parseForm(stub.requests[0]!);

        expect([...form.keys()]).toEqual(["file"]);
    });

    it("accepts a Buffer and a Uint8Array", async () => {
        stub.enqueue({ json: RESULT }, { json: RESULT });

        await client.upload(bytes);
        expect(await sentFile()).toEqual({ name: "file", content: bytes });

        stub.requests.length = 0;

        await client.upload(new Uint8Array(bytes), undefined, { filename: "bytes.png" });
        expect(await sentFile()).toEqual({ name: "bytes.png", content: bytes });
    });

    it("accepts a Blob and a File", async () => {
        stub.enqueue({ json: RESULT }, { json: RESULT });

        await client.upload(new Blob([bytes]));
        expect(await sentFile()).toEqual({ name: "file", content: bytes });

        stub.requests.length = 0;

        await client.upload(new File([bytes], "from-file.png"));
        expect(await sentFile()).toEqual({ name: "from-file.png", content: bytes });
    });

    it("accepts a Node stream and takes the name of a file stream", async () => {
        stub.enqueue({ json: RESULT }, { json: RESULT });

        await client.upload(createReadStream(file));
        expect(await sentFile()).toEqual({ name: "photo.png", content: bytes });

        stub.requests.length = 0;

        await client.upload(Readable.from([bytes.subarray(0, 4), bytes.subarray(4)]));
        expect(await sentFile()).toEqual({ name: "file", content: bytes });
    });

    it("accepts a web ReadableStream", async () => {
        stub.enqueue({ json: RESULT });

        await client.upload(new Blob([bytes]).stream(), undefined, { filename: "streamed.png" });

        expect(await sentFile()).toEqual({ name: "streamed.png", content: bytes });
    });

    it("escapes quotes and line breaks in the file name", async () => {
        stub.enqueue({ json: RESULT });

        await client.upload(bytes, undefined, { filename: 'a"b\r\nc.png' });

        expect(stub.requests[0]!.body.toString("latin1")).toContain('filename="a%22b%0D%0Ac.png"');
    });

    it("rejects a missing or unsupported file with a TypeError", async () => {
        await expect(client.upload(undefined as never)).rejects.toBeInstanceOf(TypeError);
        await expect(client.upload("")).rejects.toBeInstanceOf(TypeError);
        await expect(client.upload(42 as never)).rejects.toBeInstanceOf(TypeError);
        await expect(client.upload(join(dir, "missing.png"))).rejects.toMatchObject({ code: "ENOENT" });
        expect(stub.requests).toHaveLength(0);
    });
});

describe("fetch", () => {
    it("sends the URL and the options as JSON", async () => {
        stub.enqueue({ json: RESULT });

        const job = await client.fetch("https://www.example.com/image.png", {
            headers: { "x-api-token": "abc123" },
            image: { output: { format: "avif" } }
        });

        expect(job.status).toBe("completed");

        const request = stub.requests[0]!;

        expect(request.method).toBe("POST");
        expect(request.path).toBe("/v1/fetch");
        expect(request.headers["content-type"]).toBe("application/json");
        expect(request.headers["idempotency-key"]).toBeTruthy();
        expect(request.json()).toEqual({
            url: "https://www.example.com/image.png",
            headers: { "x-api-token": "abc123" },
            image: { output: { format: "avif" } }
        });
    });

    it("rejects an empty URL with a TypeError", async () => {
        await expect(client.fetch("")).rejects.toBeInstanceOf(TypeError);
        await expect(client.fetch(undefined as never)).rejects.toBeInstanceOf(TypeError);
        expect(stub.requests).toHaveLength(0);
    });

    it("sends the caller's idempotency key", async () => {
        stub.enqueue({ json: RESULT });

        await client.fetch("https://example.com/a.png", undefined, { idempotencyKey: "order-1234" });

        expect(stub.requests[0]!.headers["idempotency-key"]).toBe("order-1234");
        await expect(
            client.fetch("https://example.com/a.png", undefined, { idempotencyKey: "x".repeat(256) })
        ).rejects.toBeInstanceOf(TypeError);
    });
});

describe("waiting for the result", () => {
    it("returns a 200 as a completed job", async () => {
        stub.enqueue({ json: RESULT });

        const job = await client.upload(bytes);

        expect(job).toMatchObject({ ...RESULT, status: "completed", error: null });
        expect(job.savedBytes).toBe(331561);
        expect(job.savedPercent).toBe(56.3);
        expect(stub.requests).toHaveLength(1);
    });

    it("returns a 202 as it is when the caller set async", async () => {
        stub.enqueue({ status: 202, json: ENQUEUED });

        const job = await client.upload(bytes, { async: true });

        expect(job).toMatchObject({ id: JOB_ID, status: "enqueued", url: null, input: null, output: null });
        expect(job.savedBytes).toBeNull();
        expect(job.savedPercent).toBeNull();
        expect(stub.requests).toHaveLength(1);
        expect(vi.mocked(sleep)).not.toHaveBeenCalled();
    });

    it("returns a 202 as it is when the caller set a webhook", async () => {
        stub.enqueue({ status: 202, json: ENQUEUED });

        const job = await client.fetch("https://example.com/a.png", {
            webhook: { url: "https://example.com/hooks/compressor" }
        });

        expect(job.status).toBe("enqueued");
        expect(stub.requests).toHaveLength(1);
    });

    it("polls a 202 the caller did not ask for until the job is completed", async () => {
        stub.enqueue({ status: 202, json: ENQUEUED }, { json: ENQUEUED }, { json: PROCESSING }, { json: COMPLETED });

        const job = await client.upload(bytes);

        expect(job.status).toBe("completed");
        expect(job.url).toBe(RESULT.url);
        expect(stub.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
            "POST /v1/upload",
            `GET /v1/jobs/${JOB_ID}`,
            `GET /v1/jobs/${JOB_ID}`,
            `GET /v1/jobs/${JOB_ID}`
        ]);
        // First poll after 1 s, then backing off.
        expect(vi.mocked(sleep).mock.calls.map(([ms]) => ms)).toEqual([1000, 1500, 2250]);
    });

    it("polls after a 504 job_timeout, using the id of the error", async () => {
        stub.enqueue(apiError(504, "job_timeout", { id: JOB_ID }), { json: PROCESSING }, { json: COMPLETED });

        const job = await client.fetch("https://example.com/video.mp4");

        expect(job.status).toBe("completed");
        expect(stub.requests.map((request) => `${request.method} ${request.path}`)).toEqual([
            "POST /v1/fetch",
            `GET /v1/jobs/${JOB_ID}`,
            `GET /v1/jobs/${JOB_ID}`
        ]);
    });

    it("does not retry or poll a 504 that is not a job timeout", async () => {
        stub.enqueue({ status: 504, body: "<html>Gateway Timeout</html>" });

        const error = await client.fetch("https://example.com/video.mp4").catch((err: unknown) => err);

        expect(error).toBeInstanceOf(InternalServerError);
        expect(error).toMatchObject({ status: 504, code: null, body: "<html>Gateway Timeout</html>" });
        expect(stub.requests).toHaveLength(1);
    });

    it("throws JobFailedError when the polled job fails", async () => {
        stub.enqueue({ status: 202, json: ENQUEUED }, { json: FAILED });

        const error = await client.upload(bytes).catch((err: unknown) => err);

        expect(error).toBeInstanceOf(JobFailedError);
        expect(error).toMatchObject({ code: "processing_failed", message: FAILED.error.message });
        expect((error as JobFailedError).job).toMatchObject({ id: JOB_ID, status: "failed" });
    });
});
