import { randomUUID } from "node:crypto";
import { APIError, CompressorError, JobFailedError, WaitTimeoutError } from "./errors";
import { buildMultipart, toUploadFile, type Uploadable } from "./internal/files";
import { HttpClient } from "./internal/http";
import { sleep } from "./internal/sleep";
import { Job } from "./job";
import type {
    Account,
    ClientOptions,
    FetchOptions,
    JobData,
    ProcessingOptions,
    RequestOptions,
    SubmitRequestOptions,
    UploadOptions,
    UploadRequestOptions,
    WaitOptions
} from "./types";
import { webhooks } from "./webhooks";

const DEFAULT_BASE_URL = "https://api.compressor.app";
const DEFAULT_MAX_RETRIES = 2;

/** The API can hold a synchronous upload or fetch for 10 minutes. */
const PROCESSING_TIMEOUT_MS = 630_000;
const DEFAULT_TIMEOUT_MS = 30_000;

const WAIT_INTERVAL_MS = 1000;
const WAIT_MAX_INTERVAL_MS = 5000;
const WAIT_BACKOFF = 1.5;
const WAIT_TIMEOUT_MS = 900_000;

interface Timeouts {
    processing: number;
    other: number;
}

/** Read the status and result of jobs. */
export class Jobs {
    readonly #http: HttpClient;
    readonly #timeouts: Timeouts;

    /** @internal */
    constructor(http: HttpClient, timeouts: Timeouts) {
        this.#http = http;
        this.#timeouts = timeouts;
    }

    /**
     * Returns a job in its current state. A failed job is returned, not
     * thrown: check `job.status`.
     */
    async get(id: string, requestOptions: RequestOptions = {}): Promise<Job> {
        if (typeof id !== "string" || id === "") {
            throw new TypeError("jobs.get: id is required");
        }

        checkRequestOptions(requestOptions);

        const data = await this.#http.request({
            method: "GET",
            path: `/v1/jobs/${encodeURIComponent(id)}`,
            timeout: requestOptions.timeout ?? this.#timeouts.other,
            maxRetries: requestOptions.maxRetries ?? this.#http.maxRetries,
            signal: requestOptions.signal
        });

        return new Job(data as JobData, this.#http.fetch);
    }

    /**
     * Polls a job until it is finished and returns it completed.
     *
     * @throws {JobFailedError} The job failed.
     * @throws {WaitTimeoutError} The job was still running after `timeout`.
     */
    async wait(id: string, options: WaitOptions = {}): Promise<Job> {
        if (typeof id !== "string" || id === "") {
            throw new TypeError("jobs.wait: id is required");
        }

        const timeout = options.timeout ?? WAIT_TIMEOUT_MS;
        let interval = options.interval ?? WAIT_INTERVAL_MS;

        checkDuration("jobs.wait: timeout", timeout);
        checkDuration("jobs.wait: interval", interval);

        const maxInterval = Math.max(WAIT_MAX_INTERVAL_MS, interval);
        const deadline = Date.now() + timeout;

        for (;;) {
            const remaining = deadline - Date.now();

            if (remaining <= 0) {
                throw new WaitTimeoutError(id, timeout);
            }

            await sleep(Math.min(interval, remaining), options.signal);

            const job = await this.get(id, { signal: options.signal });

            if (job.status === "completed") {
                return job;
            }

            if (job.status === "failed") {
                throw new JobFailedError(job);
            }

            interval = Math.min(maxInterval, interval * WAIT_BACKOFF);
        }
    }
}

/** Check an API key and the quota of its account. */
export class AccountResource {
    readonly #http: HttpClient;
    readonly #timeouts: Timeouts;

    /** @internal */
    constructor(http: HttpClient, timeouts: Timeouts) {
        this.#http = http;
        this.#timeouts = timeouts;
    }

    /** Returns the account and key of the API key, with what is left of the quota. */
    async get(requestOptions: RequestOptions = {}): Promise<Account> {
        checkRequestOptions(requestOptions);

        const data = await this.#http.request({
            method: "GET",
            path: "/v1/account",
            timeout: requestOptions.timeout ?? this.#timeouts.other,
            maxRetries: requestOptions.maxRetries ?? this.#http.maxRetries,
            signal: requestOptions.signal
        });

        return data as Account;
    }
}

/** The client of the Compressor API. */
export class Compressor {
    /** Webhook helpers. They need no client and no API key. */
    static readonly webhooks = webhooks;

    readonly jobs: Jobs;
    readonly account: AccountResource;

    readonly #http: HttpClient;
    readonly #timeouts: Timeouts;

    constructor(options: ClientOptions = {}) {
        const apiKey = options.apiKey ?? process.env.COMPRESSOR_API_KEY;

        if (typeof apiKey !== "string" || apiKey.trim() === "") {
            throw new CompressorError(
                "No API key. Pass { apiKey } to new Compressor() or set the COMPRESSOR_API_KEY environment variable."
            );
        }

        if (options.timeout !== undefined) {
            checkDuration("timeout", options.timeout);
        }

        if (options.maxRetries !== undefined) {
            checkRetries(options.maxRetries);
        }

        if (options.fetch !== undefined && typeof options.fetch !== "function") {
            throw new TypeError("fetch must be a function");
        }

        this.#timeouts = {
            processing: options.timeout ?? PROCESSING_TIMEOUT_MS,
            other: options.timeout ?? DEFAULT_TIMEOUT_MS
        };

        this.#http = new HttpClient({
            apiKey: apiKey.trim(),
            baseUrl: (options.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, ""),
            maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
            fetch: options.fetch
        });

        this.jobs = new Jobs(this.#http, this.#timeouts);
        this.account = new AccountResource(this.#http, this.#timeouts);
    }

    /**
     * Uploads a file and processes it.
     *
     * Returns the completed job, waiting for it when the API handles the file
     * asynchronously. With `async: true` or a `webhook` in the options the
     * `enqueued` job is returned at once.
     *
     * @param file A path, a `Buffer` or `Uint8Array`, a `Blob` or `File`, or
     *   a readable stream. A stream is read into memory before it is sent.
     */
    async upload(
        file: Uploadable,
        options?: UploadOptions,
        requestOptions: UploadRequestOptions = {}
    ): Promise<Job> {
        if (file === undefined || file === null) {
            throw new TypeError("upload: file is required");
        }

        checkOptions("upload", options);
        checkSubmitOptions(requestOptions);

        const source = await toUploadFile(file, requestOptions.filename);
        const { body, contentType } = buildMultipart(source, options);

        return this.#submit("/v1/upload", body, contentType, options, requestOptions);
    }

    /**
     * Processes a file the API downloads from a public URL.
     *
     * Returns the completed job, waiting for it when the API handles the file
     * asynchronously. With `async: true` or a `webhook` in the options the
     * `enqueued` job is returned at once.
     */
    async fetch(url: string, options?: FetchOptions, requestOptions: SubmitRequestOptions = {}): Promise<Job> {
        if (typeof url !== "string" || url.trim() === "") {
            throw new TypeError("fetch: url is required");
        }

        checkOptions("fetch", options);
        checkSubmitOptions(requestOptions);

        const body = JSON.stringify({ ...options, url });

        return this.#submit("/v1/fetch", body, "application/json", options, requestOptions);
    }

    async #submit(
        path: string,
        body: string | Blob,
        contentType: string,
        options: ProcessingOptions | undefined,
        requestOptions: SubmitRequestOptions
    ): Promise<Job> {
        // The caller asked for an asynchronous job: hand back what the API says.
        const detached = options?.async === true || (options?.webhook !== undefined && options.webhook !== null);
        const { signal } = requestOptions;

        let data: unknown;

        try {
            data = await this.#http.request({
                method: "POST",
                path,
                headers: {
                    "Content-Type": contentType,
                    // One key per call, sent again on every retry of it.
                    "Idempotency-Key": requestOptions.idempotencyKey ?? randomUUID()
                },
                body,
                timeout: requestOptions.timeout ?? this.#timeouts.processing,
                maxRetries: requestOptions.maxRetries ?? this.#http.maxRetries,
                signal
            });
        } catch (err) {
            // The synchronous wait ran out but the job goes on: its ID is the
            // ID of the error.
            if (
                !detached &&
                err instanceof APIError &&
                err.status === 504 &&
                err.code === "job_timeout" &&
                err.requestId
            ) {
                return this.jobs.wait(err.requestId, { signal });
            }

            throw err;
        }

        const job = new Job(data as JobData, this.#http.fetch);

        if (detached || job.status === "completed") {
            return job;
        }

        if (job.status === "failed") {
            throw new JobFailedError(job);
        }

        return this.jobs.wait(job.id, { signal });
    }
}

function checkOptions(method: string, options: unknown): void {
    if (options !== undefined && (typeof options !== "object" || options === null || Array.isArray(options))) {
        throw new TypeError(`${method}: options must be an object`);
    }
}

function checkRequestOptions(options: RequestOptions): void {
    if (typeof options !== "object" || options === null) {
        throw new TypeError("requestOptions must be an object");
    }

    if (options.timeout !== undefined) {
        checkDuration("timeout", options.timeout);
    }

    if (options.maxRetries !== undefined) {
        checkRetries(options.maxRetries);
    }
}

function checkSubmitOptions(options: SubmitRequestOptions): void {
    checkRequestOptions(options);

    const key = options.idempotencyKey;

    if (key !== undefined && (typeof key !== "string" || key.trim() === "" || key.length > 255)) {
        throw new TypeError("idempotencyKey must be a string of 1 to 255 characters");
    }
}

function checkDuration(name: string, value: number): void {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        throw new TypeError(`${name} must be a positive number of milliseconds`);
    }
}

function checkRetries(value: number): void {
    if (!Number.isInteger(value) || value < 0) {
        throw new TypeError("maxRetries must be a non-negative integer");
    }
}
