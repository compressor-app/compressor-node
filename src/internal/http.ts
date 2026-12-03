import { APIError, ConnectionError, TimeoutError, errorFromResponse, parseRetryAfter } from "../errors";
import type { FetchLike } from "../types";
import { VERSION } from "../version";
import { longRequestDispatcher } from "./dispatcher";
import { sleep } from "./sleep";

const RETRYABLE_STATUSES = new Set([408, 409, 429, 500, 502, 503]);

/** A 409 or 429 that asks for a longer wait than this is thrown, not retried. */
const MAX_RETRY_AFTER_SECONDS = 60;

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 8000;

export interface HttpRequest {
    method: "GET" | "POST";
    path: string;
    headers?: Record<string, string>;
    /** Must be readable more than once: it is sent again on a retry. */
    body?: string | Blob;
    timeout: number;
    maxRetries: number;
    signal?: AbortSignal;
}

export interface HttpClientOptions {
    apiKey: string;
    baseUrl: string;
    maxRetries: number;
    fetch?: FetchLike;
}

/** Sends authenticated requests to the API, with timeouts and retries. */
export class HttpClient {
    readonly maxRetries: number;
    /** The fetch to use for requests outside the API, such as downloads. */
    readonly fetch: FetchLike;

    readonly #apiKey: string;
    readonly #baseUrl: string;
    readonly #dispatcher: object | null;

    constructor(options: HttpClientOptions) {
        this.#apiKey = options.apiKey;
        this.#baseUrl = options.baseUrl;
        this.maxRetries = options.maxRetries;
        this.fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
        this.#dispatcher = options.fetch ? null : longRequestDispatcher();
    }

    /** Returns the parsed JSON body of a 2xx response, or throws. */
    async request(request: HttpRequest): Promise<unknown> {
        for (let attempt = 0; ; attempt++) {
            const canRetry = attempt < request.maxRetries;

            let response: { status: number; headers: Headers; body: unknown };

            try {
                response = await this.#send(request);
            } catch (err) {
                if (!(err instanceof ConnectionError) || !canRetry) {
                    throw err;
                }

                await sleep(backoff(attempt), request.signal);
                continue;
            }

            if (response.status >= 200 && response.status < 300) {
                if (typeof response.body !== "object" || response.body === null) {
                    throw new APIError(response.status, response.body, response.headers.get("x-request-id"));
                }

                return response.body;
            }

            const error = errorFromResponse(response.status, response.body, response.headers);

            if (!canRetry || !RETRYABLE_STATUSES.has(response.status)) {
                throw error;
            }

            let delay = backoff(attempt);

            // A 409 or 429 says how long to wait.
            const retryAfter =
                response.status === 409 || response.status === 429
                    ? parseRetryAfter(response.headers.get("retry-after"))
                    : null;

            if (retryAfter !== null) {
                if (retryAfter > MAX_RETRY_AFTER_SECONDS) {
                    throw error;
                }

                delay = retryAfter * 1000;
            }

            await sleep(delay, request.signal);
        }
    }

    async #send(request: HttpRequest): Promise<{ status: number; headers: Headers; body: unknown }> {
        const { signal } = request;

        if (signal?.aborted) {
            throw signal.reason;
        }

        const controller = new AbortController();
        const onAbort = (): void => controller.abort(signal?.reason);

        let timedOut = false;

        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, request.timeout);

        signal?.addEventListener("abort", onAbort, { once: true });

        try {
            const init: Record<string, unknown> = {
                method: request.method,
                headers: {
                    Accept: "application/json",
                    Authorization: `Bearer ${this.#apiKey}`,
                    "User-Agent": USER_AGENT,
                    ...request.headers
                },
                body: request.body,
                signal: controller.signal
            };

            if (this.#dispatcher) {
                init.dispatcher = this.#dispatcher;
            }

            const response = await this.fetch(this.#baseUrl + request.path, init as RequestInit);

            // The timeout covers reading the body too.
            const text = await response.text();

            return { status: response.status, headers: response.headers, body: parseBody(text) };
        } catch (err) {
            if (signal?.aborted) {
                throw signal.reason;
            }

            if (timedOut) {
                throw new TimeoutError(`Request timed out after ${request.timeout} ms`, { cause: err });
            }

            throw new ConnectionError(`Connection error: ${describe(err)}`, { cause: err });
        } finally {
            clearTimeout(timer);
            signal?.removeEventListener("abort", onAbort);
        }
    }
}

export const USER_AGENT = `compressor-node/${VERSION} (node/${process.versions.node})`;

/** 0.5 s doubled on every attempt, capped at 8 s, minus up to a quarter of jitter. */
function backoff(attempt: number): number {
    const delay = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt);

    return Math.round(delay * (1 - Math.random() * 0.25));
}

function parseBody(text: string): unknown {
    if (text === "") {
        return null;
    }

    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

function describe(err: unknown): string {
    if (!(err instanceof Error)) {
        return String(err);
    }

    // The built-in fetch reports "fetch failed" and keeps the reason in `cause`.
    const cause = err.cause;

    return cause instanceof Error && cause.message ? cause.message : err.message;
}
