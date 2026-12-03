import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    Compressor,
    CompressorError,
    Job,
    JobFailedError,
    NotFoundError,
    WaitTimeoutError
} from "../src/index";
import { sleep } from "../src/internal/sleep";
import { COMPLETED, ENQUEUED, FAILED, JOB_ID, PROCESSING, Stub, apiError, fastSleep } from "./helpers";

vi.mock("../src/internal/sleep", () => ({ sleep: vi.fn() }));

const stub = new Stub();
const dir = mkdtempSync(join(tmpdir(), "compressor-node-"));
const content = Buffer.from("compressed bytes \u0000\u0001\u0002");
const delays = (): number[] => vi.mocked(sleep).mock.calls.map(([ms]) => ms);

let client: Compressor;

beforeAll(async () => {
    await stub.start();
    client = new Compressor({ apiKey: "secret-key", baseUrl: stub.url });
});

afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    await stub.stop();
});

beforeEach(() => {
    stub.reset();
    vi.mocked(sleep).mockReset().mockImplementation(fastSleep);
});

describe("jobs.get", () => {
    it("returns the job", async () => {
        stub.enqueue({ json: COMPLETED });

        const job = await client.jobs.get(JOB_ID);

        expect(job).toBeInstanceOf(Job);
        expect(job).toMatchObject({ ...COMPLETED, error: null });
        expect(stub.requests[0]).toMatchObject({ method: "GET", path: `/v1/jobs/${JOB_ID}` });
    });

    it("returns a failed job instead of throwing", async () => {
        stub.enqueue({ json: FAILED });

        const job = await client.jobs.get(JOB_ID);

        expect(job.status).toBe("failed");
        expect(job.error).toEqual(FAILED.error);
        expect(job.url).toBeNull();
        expect(job.savedBytes).toBeNull();
    });

    it("throws NotFoundError for an unknown job and TypeError for no id", async () => {
        stub.enqueue(apiError(404, "job_not_found"));

        await expect(client.jobs.get(JOB_ID)).rejects.toBeInstanceOf(NotFoundError);
        await expect(client.jobs.get("")).rejects.toBeInstanceOf(TypeError);
    });
});

describe("jobs.wait", () => {
    it("polls until the job is completed, backing off to 5 seconds", async () => {
        stub.enqueue(
            { json: ENQUEUED },
            { json: PROCESSING },
            { json: PROCESSING },
            { json: PROCESSING },
            { json: PROCESSING },
            { json: PROCESSING },
            { json: COMPLETED }
        );

        const job = await client.jobs.wait(JOB_ID);

        expect(job.status).toBe("completed");
        expect(stub.requests).toHaveLength(7);
        expect(delays()).toEqual([1000, 1500, 2250, 3375, 5000, 5000, 5000]);
    });

    it("starts from the given interval", async () => {
        stub.enqueue({ json: PROCESSING }, { json: COMPLETED });

        await client.jobs.wait(JOB_ID, { interval: 200 });

        expect(delays()).toEqual([200, 300]);
    });

    it("throws JobFailedError for a failed job", async () => {
        stub.enqueue({ json: PROCESSING }, { json: FAILED });

        const error = await client.jobs.wait(JOB_ID).catch((err: unknown) => err);

        expect(error).toBeInstanceOf(JobFailedError);
        expect(error).toBeInstanceOf(CompressorError);
        expect(error).toMatchObject({ code: "processing_failed", message: FAILED.error.message });
        expect((error as JobFailedError).job.id).toBe(JOB_ID);
    });

    it("throws WaitTimeoutError when the job is still running after the timeout", async () => {
        stub.route(`/v1/jobs/${JOB_ID}`, { json: PROCESSING });

        const error = await client.jobs.wait(JOB_ID, { interval: 5, timeout: 40 }).catch((err: unknown) => err);

        expect(error).toBeInstanceOf(WaitTimeoutError);
        expect((error as WaitTimeoutError).jobId).toBe(JOB_ID);
        expect(stub.requests.length).toBeGreaterThan(1);
    });

    it("stops when the signal aborts", async () => {
        // Hold the wait in its first delay until the signal fires.
        vi.mocked(sleep).mockImplementation(
            (_ms, signal) =>
                new Promise((_resolve, reject) => {
                    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
                })
        );

        const controller = new AbortController();
        const pending = client.jobs.wait(JOB_ID, { signal: controller.signal });

        setTimeout(() => controller.abort(), 10);

        await expect(pending).rejects.toMatchObject({ name: "AbortError" });
        expect(stub.requests).toHaveLength(0);
    });
});

describe("Job", () => {
    const completed = (): Job => new Job({ ...COMPLETED, url: `${stub.url}/d/file.jpeg` } as never);

    it("downloads the file to a path, without the API key", async () => {
        stub.route("/d/file.jpeg", { body: content, headers: { "Content-Type": "image/jpeg" } });
        stub.enqueue({ json: { ...COMPLETED, url: `${stub.url}/d/file.jpeg` } });

        const job = await client.jobs.get(JOB_ID);
        const target = join(dir, "out.jpeg");

        await expect(job.download(target)).resolves.toBe(target);
        expect(readFileSync(target).equals(content)).toBe(true);

        const request = stub.requests.find((entry) => entry.path === "/d/file.jpeg");

        expect(request?.method).toBe("GET");
        expect(request?.headers.authorization).toBeUndefined();
    });

    it("returns the file as a Buffer", async () => {
        stub.route("/d/file.jpeg", { body: content });

        const buffer = await completed().toBuffer();

        expect(Buffer.isBuffer(buffer)).toBe(true);
        expect(buffer.equals(content)).toBe(true);
    });

    it("refuses to download a job that is not completed", async () => {
        const job = new Job({ id: JOB_ID, status: "processing" });

        await expect(job.download(join(dir, "never.bin"))).rejects.toThrow(/status is "processing"/);
        await expect(job.toBuffer()).rejects.toBeInstanceOf(CompressorError);
        expect(stub.requests).toHaveLength(0);
    });

    it("throws the matching error when the link has expired", async () => {
        stub.route("/d/file.jpeg", { status: 404, body: "Not Found" });

        await expect(completed().download(join(dir, "expired.bin"))).rejects.toBeInstanceOf(NotFoundError);
    });

    it("computes the savings", () => {
        const job = new Job({
            id: JOB_ID,
            input: { ...COMPLETED.input, size: 3000 },
            output: { ...COMPLETED.output, size: 1999 }
        } as never);

        expect(job.status).toBe("completed");
        expect(job.savedBytes).toBe(1001);
        expect(job.savedPercent).toBe(33.4);
    });
});
