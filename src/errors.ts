import type { Job } from "./job";
import type { FieldError } from "./types";

/** The base class of every error this SDK throws. */
export class CompressorError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = new.target.name;
    }
}

/** The API answered with an error status. */
export class APIError extends CompressorError {
    /** The HTTP status code. */
    readonly status: number;
    /** The stable, machine-readable error code, such as `validation_failed`. */
    readonly code: string | null;
    /** The request ID. Quote it when contacting support. */
    readonly requestId: string | null;
    /** The parsed response body, or its text when it is not JSON. */
    readonly body: unknown;

    constructor(status: number, body: unknown, requestId: string | null = null) {
        const fields = isRecord(body) ? body : {};
        const message = typeof fields.message === "string" && fields.message ? fields.message : `HTTP ${status}`;

        super(message);

        this.status = status;
        this.code = typeof fields.code === "string" ? fields.code : null;
        this.requestId = typeof fields.id === "string" ? fields.id : requestId;
        this.body = body;
    }
}

/** 400 */
export class BadRequestError extends APIError {}
/** 401 */
export class AuthenticationError extends APIError {}
/** 402: the monthly quota is used up. */
export class QuotaExceededError extends APIError {}
/** 403 */
export class PermissionDeniedError extends APIError {}
/** 404 */
export class NotFoundError extends APIError {}
/** 409 */
export class ConflictError extends APIError {}
/** 413 */
export class FileTooLargeError extends APIError {}
/** 415 */
export class UnsupportedMediaError extends APIError {}
/** 422 */
export class UnprocessableEntityError extends APIError {}

/** 422 with the code `validation_failed`. */
export class ValidationError extends UnprocessableEntityError {
    /** One entry per invalid or unknown parameter. */
    readonly errors: FieldError[];

    constructor(status: number, body: unknown, requestId: string | null = null) {
        super(status, body, requestId);

        const errors = isRecord(body) && Array.isArray(body.errors) ? body.errors : [];

        this.errors = errors.filter(isRecord).map((entry) => ({
            field: String(entry.field ?? ""),
            message: String(entry.message ?? "")
        }));
    }
}

/** 429 */
export class RateLimitError extends APIError {
    /** Seconds to wait, from the `Retry-After` header, or `null` without one. */
    readonly retryAfter: number | null;

    constructor(status: number, body: unknown, requestId: string | null = null, retryAfter: number | null = null) {
        super(status, body, requestId);
        this.retryAfter = retryAfter;
    }
}

/** 500 and above */
export class InternalServerError extends APIError {}

/** The request did not get a response: DNS, connection or other network failure. */
export class ConnectionError extends CompressorError {}

/** The request did not finish within its timeout. */
export class TimeoutError extends ConnectionError {}

/** The job ended with the status `failed`. */
export class JobFailedError extends CompressorError {
    readonly job: Job;
    readonly code: string;

    constructor(job: Job) {
        super(job.error?.message || `Job ${job.id} failed`);
        this.job = job;
        this.code = job.error?.code ?? "processing_failed";
    }
}

/** `jobs.wait` gave up before the job finished. The job may still finish later. */
export class WaitTimeoutError extends CompressorError {
    readonly jobId: string;

    constructor(jobId: string, timeout: number) {
        super(`Job ${jobId} did not finish within ${timeout} ms`);
        this.jobId = jobId;
    }
}

/** A webhook delivery could not be verified. */
export class WebhookVerificationError extends CompressorError {}

/** Seconds from a `Retry-After` header: a number of seconds or an HTTP date. */
export function parseRetryAfter(value: string | null): number | null {
    if (value === null || value.trim() === "") {
        return null;
    }

    const seconds = Number(value);

    if (Number.isFinite(seconds)) {
        return Math.max(0, seconds);
    }

    const date = Date.parse(value);

    return Number.isNaN(date) ? null : Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

/** Builds the error class that matches an HTTP status. */
export function errorFromResponse(status: number, body: unknown, headers: Headers): APIError {
    const requestId = headers.get("x-request-id");

    switch (status) {
        case 400:
            return new BadRequestError(status, body, requestId);
        case 401:
            return new AuthenticationError(status, body, requestId);
        case 402:
            return new QuotaExceededError(status, body, requestId);
        case 403:
            return new PermissionDeniedError(status, body, requestId);
        case 404:
            return new NotFoundError(status, body, requestId);
        case 409:
            return new ConflictError(status, body, requestId);
        case 413:
            return new FileTooLargeError(status, body, requestId);
        case 415:
            return new UnsupportedMediaError(status, body, requestId);
        case 422:
            return isRecord(body) && body.code === "validation_failed"
                ? new ValidationError(status, body, requestId)
                : new UnprocessableEntityError(status, body, requestId);
        case 429:
            return new RateLimitError(status, body, requestId, parseRetryAfter(headers.get("retry-after")));
        default:
            return status >= 500
                ? new InternalServerError(status, body, requestId)
                : new APIError(status, body, requestId);
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
