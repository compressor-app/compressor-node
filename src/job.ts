import { createWriteStream } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { CompressorError, ConnectionError, errorFromResponse } from "./errors";
import type { FetchLike, FileInfo, JobData, JobError, JobStatus } from "./types";

/** A processing job: the result of `upload`, `fetch`, `jobs.get` and `jobs.wait`. */
export class Job {
    readonly id: string;
    readonly status: JobStatus;
    /** Where the processed file can be downloaded. `null` until the job is completed. */
    readonly url: string | null;
    readonly input: FileInfo | null;
    readonly output: FileInfo | null;
    /** Why the job failed. `null` unless the status is `failed`. */
    readonly error: JobError | null;

    readonly #fetch: FetchLike;

    constructor(data: JobData, fetch?: FetchLike) {
        this.id = data.id;
        // A synchronous result has no status: it is a finished job.
        this.status = data.status ?? "completed";
        this.url = data.url ?? null;
        this.input = data.input ?? null;
        this.output = data.output ?? null;
        this.error = data.error ?? null;
        this.#fetch = fetch ?? ((input, init) => globalThis.fetch(input, init));
    }

    /** Bytes saved: the input size minus the output size. `null` until completed. */
    get savedBytes(): number | null {
        if (this.status !== "completed" || !this.input || !this.output) {
            return null;
        }

        return this.input.size - this.output.size;
    }

    /** Share of the input size that was saved, in percent with one decimal. `null` until completed. */
    get savedPercent(): number | null {
        const saved = this.savedBytes;

        if (saved === null || !this.input) {
            return null;
        }

        return this.input.size > 0 ? Math.round((saved / this.input.size) * 1000) / 10 : 0;
    }

    /** Streams the processed file to `path` and returns the path. */
    async download(path: string): Promise<string> {
        if (typeof path !== "string" || path === "") {
            throw new TypeError("download: path is required");
        }

        const response = await this.#open();

        if (response.body) {
            await pipeline(Readable.fromWeb(response.body as WebReadableStream), createWriteStream(path));
        } else {
            await pipeline(Readable.from([]), createWriteStream(path));
        }

        return path;
    }

    /** Downloads the processed file into memory. */
    async toBuffer(): Promise<Buffer> {
        const response = await this.#open();

        try {
            return Buffer.from(await response.arrayBuffer());
        } catch (err) {
            throw new ConnectionError(`Connection error: ${message(err)}`, { cause: err });
        }
    }

    // The URL is a signed storage link, so the API key is not sent.
    async #open(): Promise<Response> {
        if (this.status !== "completed" || !this.url) {
            throw new CompressorError(
                `Job ${this.id} has no file to download: its status is "${this.status}", not "completed"`
            );
        }

        let response: Response;

        try {
            response = await this.#fetch(this.url);
        } catch (err) {
            throw new ConnectionError(`Connection error: ${message(err)}`, { cause: err });
        }

        if (!response.ok) {
            const text = await response.text().catch(() => "");

            let body: unknown = text;

            try {
                body = JSON.parse(text);
            } catch {
                // Not JSON: keep the text.
            }

            throw errorFromResponse(response.status, body, response.headers);
        }

        return response;
    }
}

function message(err: unknown): string {
    if (!(err instanceof Error)) {
        return String(err);
    }

    return err.cause instanceof Error && err.cause.message ? err.cause.message : err.message;
}
