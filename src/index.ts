import { Compressor } from "./client";

export { Compressor, Jobs, AccountResource } from "./client";
export { Job } from "./job";
export { webhooks } from "./webhooks";
export { VERSION } from "./version";

export {
    CompressorError,
    APIError,
    BadRequestError,
    AuthenticationError,
    QuotaExceededError,
    PermissionDeniedError,
    NotFoundError,
    ConflictError,
    FileTooLargeError,
    UnsupportedMediaError,
    UnprocessableEntityError,
    ValidationError,
    RateLimitError,
    InternalServerError,
    ConnectionError,
    TimeoutError,
    JobFailedError,
    WaitTimeoutError,
    WebhookVerificationError
} from "./errors";

export type { Uploadable } from "./internal/files";

export type {
    Account,
    AudioOptions,
    ClientOptions,
    CompressionLevel,
    DocumentOptions,
    FetchLike,
    FetchOptions,
    FieldError,
    FileInfo,
    FileType,
    ImageOptions,
    ImageResize,
    JobData,
    JobError,
    JobStatus,
    ProcessingOptions,
    RequestOptions,
    StoreOptions,
    SubmitRequestOptions,
    UploadOptions,
    UploadRequestOptions,
    VideoOptions,
    VideoResize,
    WaitOptions,
    WebhookOptions
} from "./types";

export default Compressor;
