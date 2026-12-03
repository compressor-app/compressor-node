// Request and response types of the Compressor API.
//
// They mirror the API description (https://compressor.app/openapi.yaml)
// field for field. Response data keeps the API's own names (max_file_size,
// sha1, resets_at), so what you read in the API docs is what you get here.

/** How aggressively a file is compressed. `high` is the default. */
export type CompressionLevel = "medium" | "high" | "ultra";

export interface ImageResize {
    /** `auto` (default) fits within the frame, `cover` crops, `contain` pads. */
    mode?: "auto" | "cover" | "contain";
    /** Target width in pixels, 1 to 3840. */
    width?: number;
    /** Target height in pixels, 1 to 2160. */
    height?: number;
    /** The part of the image kept when cropping. Only in `cover` mode. */
    gravity?:
        | "center"
        | "top-left"
        | "top"
        | "top-right"
        | "right"
        | "bottom-right"
        | "bottom"
        | "bottom-left"
        | "left";
    /** A hex color, `auto` or `blur`. Only in `contain` mode. */
    background?: string;
}

/** Options for image inputs. */
export interface ImageOptions {
    compression?: CompressionLevel;
    resize?: ImageResize;
    output?: {
        /** Convert the image to this format. */
        format?: "jpeg" | "png" | "webp" | "avif";
    };
}

export interface VideoResize {
    /** `auto` (default), `cover`, `contain` or `exact`. */
    mode?: "auto" | "cover" | "contain" | "exact";
    /** Target width in pixels. */
    width?: number;
    /** Target height in pixels. */
    height?: number;
    /** The padding color as a hex value. Only in `contain` mode. */
    background?: string;
    /** Allow the video to be enlarged beyond its source resolution. */
    upscale?: boolean;
}

/** Options for video inputs. */
export interface VideoOptions {
    compression?: CompressionLevel;
    resize?: VideoResize;
    /** `mp4` takes the codecs `h264` and `av1`; `webm` takes `vp8` and `vp9`. */
    output?: {
        format?: "mp4" | "webm";
        codec?: "h264" | "av1" | "vp8" | "vp9";
    };
}

/** Options for audio inputs. */
export interface AudioOptions {
    compression?: CompressionLevel;
    output?: {
        format?: "mp3" | "opus";
    };
}

/** Options for document inputs. */
export interface DocumentOptions {
    compression?: CompressionLevel;
    output?: {
        /** Convert the document to PDF. */
        format?: "pdf";
    };
}

/** Where to send the result. A request with a webhook is always asynchronous. */
export interface WebhookOptions {
    /** A public `https` URL. */
    url: string;
}

/** Write the result to your own storage through a storage connector. */
export interface StoreOptions {
    /** The ID of the storage connector, exactly 10 characters. */
    id: string;
    /** The target bucket. For Azure Blob Storage, the name of the container. */
    bucket: string;
    /** The destination path of the object, without a leading slash. */
    path?: string;
    /** The region of the bucket (Amazon S3, DigitalOcean Spaces, Backblaze B2). */
    region?: string;
    /** Access permissions of the object. The values depend on the provider. */
    acl?: string;
    /** The storage class. Amazon S3 only. */
    class?:
        | "standard"
        | "reduced-redundancy"
        | "standard-ia"
        | "onezone-ia"
        | "intelligent-tiering"
        | "glacier"
        | "deep-archive";
    /** HTTP headers to store with the object, such as `Cache-Control`. */
    headers?: Record<string, string>;
    /** Custom metadata to store with the object. */
    metadata?: Record<string, string>;
    /** Object tags. Amazon S3 only. */
    tags?: Record<string, string>;
}

/**
 * What to do with the file. Every property is optional. Only the object that
 * matches the detected type of the file is used.
 */
export interface ProcessingOptions {
    image?: ImageOptions;
    video?: VideoOptions;
    audio?: AudioOptions;
    document?: DocumentOptions;
    store?: StoreOptions;
    webhook?: WebhookOptions;
    /** Process the job asynchronously: the call returns an `enqueued` job at once. */
    async?: boolean;
}

/** The options of `upload`. */
export type UploadOptions = ProcessingOptions;

/** The options of `fetch`: the processing options plus headers for the origin. */
export interface FetchOptions extends ProcessingOptions {
    /** HTTP headers the API sends when it downloads the file. */
    headers?: Record<string, string>;
}

/** The kind of file, detected from its content. */
export type FileType =
    | "image"
    | "video"
    | "audio"
    | "document"
    | "webfile"
    | "archive"
    | "app"
    | "ebook";

/** A file, before or after processing. */
export interface FileInfo {
    name: string;
    type: FileType;
    /** The detected format in lower case, such as `jpeg`, `mp4` or `pdf`. */
    format: string;
    mime: string | null;
    /** The size in bytes. */
    size: number;
    /** The SHA-1 hash of the content, hex-encoded. */
    sha1: string;
}

export type JobStatus = "enqueued" | "processing" | "completed" | "failed";

/** Why a job failed. */
export interface JobError {
    code: string;
    message: string;
}

/** A job as the API returns it. `status` is missing on a synchronous result. */
export interface JobData {
    id: string;
    status?: JobStatus;
    url?: string | null;
    input?: FileInfo | null;
    output?: FileInfo | null;
    error?: JobError | null;
}

/** The account and key a request was authenticated with. */
export interface Account {
    /** The ID of the request. */
    id: string;
    account: {
        id: string;
        /** The largest file the plan accepts, in bytes, or `null` for the API default. */
        max_file_size: number | null;
    };
    key: {
        name: string;
        /** The first 8 characters of the key. */
        prefix: string;
    };
    /** This month's quota in bytes of input. `null` for accounts billed by usage. */
    quota: {
        limit: number;
        used: number;
        remaining: number;
        /** When the quota resets, as a Unix timestamp in seconds. */
        resets_at: number | null;
    } | null;
}

/** One invalid or unknown parameter of a `validation_failed` error. */
export interface FieldError {
    /** The path of the parameter, with dots between levels. */
    field: string;
    message: string;
}

/** The `fetch` implementation the client uses. */
export type FetchLike = typeof globalThis.fetch;

export interface ClientOptions {
    /** The API key. Defaults to the environment variable `COMPRESSOR_API_KEY`. */
    apiKey?: string;
    /** Defaults to `https://api.compressor.app`. */
    baseUrl?: string;
    /**
     * Request timeout in milliseconds. By default `upload` and `fetch` wait
     * up to 630,000 ms and every other call 30,000 ms; a value here replaces
     * both.
     */
    timeout?: number;
    /** How many times a failed request is retried. Defaults to 2. */
    maxRetries?: number;
    /** A custom `fetch` implementation. Defaults to the built-in `fetch`. */
    fetch?: FetchLike;
}

export interface RequestOptions {
    /** Timeout of this request in milliseconds. */
    timeout?: number;
    /** How many times this request is retried. */
    maxRetries?: number;
    /** Cancels the request, and any wait for the job that follows it. */
    signal?: AbortSignal;
}

export interface SubmitRequestOptions extends RequestOptions {
    /**
     * The `Idempotency-Key` to send, 1 to 255 characters. By default a UUID
     * is generated for each call and reused on its retries.
     */
    idempotencyKey?: string;
}

export interface UploadRequestOptions extends SubmitRequestOptions {
    /** The file name to send, overriding the one taken from the input. */
    filename?: string;
}

export interface WaitOptions {
    /**
     * Milliseconds before the first poll. Defaults to 1,000. Later polls back
     * off to at most 5,000 ms (or `interval`, when that is larger).
     */
    interval?: number;
    /** Give up after this many milliseconds. Defaults to 900,000 (15 minutes). */
    timeout?: number;
    /** Cancels the wait. */
    signal?: AbortSignal;
}
