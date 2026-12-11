# Compressor Node.js SDK

[![npm](https://img.shields.io/npm/v/@compressor-app/sdk.svg)](https://www.npmjs.com/package/@compressor-app/sdk) [![CI](https://github.com/compressor-app/compressor-node/actions/workflows/ci.yml/badge.svg)](https://github.com/compressor-app/compressor-node/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

The official Node.js and TypeScript SDK for the [Compressor API](https://compressor.app/docs/api/getting-started).
Compress, convert and resize images, video, audio, documents and other files.

[Overview and recipes](https://compressor.app/integrations/nodejs) · [Documentation](https://compressor.app/docs/api/getting-started) · [SDK guide](https://compressor.app/docs/api/sdks) · [OpenAPI description](https://compressor.app/openapi.yaml) · [API keys](https://app.compressor.app) · [Help](https://compressor.app/help)

## Install

```sh
npm install @compressor-app/sdk
```

## Quick start

```ts
import { Compressor } from "@compressor-app/sdk";

const compressor = new Compressor({ apiKey: "your-api-key" });

const job = await compressor.upload("photo.jpg", {
    image: { compression: "ultra" }
});

await job.download("photo.min.jpg");

console.log(`Saved ${job.savedBytes} bytes (${job.savedPercent}%)`);
```

The API key can also come from the environment variable `COMPRESSOR_API_KEY`:

```ts
const compressor = new Compressor();
```

CommonJS works the same way:

```js
const { Compressor } = require("@compressor-app/sdk");
```

## Upload a file

`upload(file, options?, requestOptions?)` sends a file and returns the finished job.

`file` can be:

- a path (`"video.mp4"`): the file is read from disk as it is sent, not loaded into memory;
- a `Buffer` or `Uint8Array`;
- a `Blob` or `File`;
- a Node.js `Readable` or a web `ReadableStream`: the stream is read into memory before it is sent.

```ts
import { createReadStream } from "node:fs";

// From a path, resized to cover 640×480
const job = await compressor.upload("photo.jpg", {
    image: {
        resize: { mode: "cover", width: 640, height: 480 },
        output: { format: "webp" }
    }
});

// From bytes: give the file a name
await compressor.upload(buffer, { document: { compression: "high" } }, { filename: "report.pdf" });

// From a stream
await compressor.upload(createReadStream("audio.wav"), { audio: { output: { format: "opus" } } });
```

The file name sent to the API is taken from the path, the `File` or the file
stream. For other inputs it is `file` unless you pass `filename`.

`options` is the settings object of the API, unchanged: `image`, `video`,
`audio`, `document`, `store`, `webhook` and `async`. It is fully typed. See the
[API documentation](https://compressor.app/docs/api/getting-started) for every setting.

## Fetch a file from a URL

`fetch(url, options?, requestOptions?)` asks the API to download a file from a
public URL and process it.

```ts
const job = await compressor.fetch("https://www.example.com/video.mp4", {
    video: {
        resize: { mode: "cover", width: 1280, height: 720 },
        output: { format: "webm", codec: "vp9" }
    }
});
```

Headers the API should send to the origin go in `options.headers`:

```ts
await compressor.fetch("https://www.example.com/private/asset.jpg", {
    headers: { "x-api-token": "abc123" }
});
```

## The job

`upload`, `fetch`, `jobs.get` and `jobs.wait` return a `Job`:

| Property | |
| --- | --- |
| `id` | The job ID. |
| `status` | `enqueued`, `processing`, `completed` or `failed`. |
| `url` | Where the processed file can be downloaded. `null` until completed. |
| `input`, `output` | The file before and after: `name`, `type`, `format`, `mime`, `size`, `sha1`. `null` until completed. |
| `error` | `{ code, message }` for a failed job, otherwise `null`. |
| `savedBytes` | `input.size - output.size`. `null` until completed. |
| `savedPercent` | The same in percent, with one decimal. `null` until completed. |

| Method | |
| --- | --- |
| `download(path)` | Streams the processed file to `path` and returns the path. |
| `toBuffer()` | Downloads the processed file into a `Buffer`. |

Both methods need a completed job and throw a `CompressorError` otherwise.
Unless you use a storage connector (`store`), the `url` works for 2 hours.

Response data keeps the names of the API (`max_file_size`, `sha1`, `resets_at`).

## When `upload` and `fetch` wait

By default both methods return a completed job. The API answers small files
directly. For a file larger than 32 MB, or a job that takes longer than the API
holds the connection, the SDK polls the job for you and returns it once it is
completed. If the job fails, it throws `JobFailedError`.

If you set `async: true` or a `webhook`, the methods return at once with an
`enqueued` job and never poll.

## Asynchronous jobs

```ts
const job = await compressor.upload("video.mov", { async: true });

console.log(job.id, job.status); // "38a8bb5e-…", "enqueued"

// Later, or in another process:
const current = await compressor.jobs.get(job.id); // any status; never throws for a failed job
const done = await compressor.jobs.wait(job.id);   // polls until completed

await done.download("video.mp4");
```

`jobs.wait(id, { interval, timeout, signal })` polls first after 1 second, then
backs off to at most 5 seconds. After 15 minutes it throws `WaitTimeoutError`;
the job keeps running and can be waited for again. `interval` (the first delay)
and `timeout` are in milliseconds.

## Webhooks

Give the request a `webhook` and the API posts the result to your URL when the
job is finished:

```ts
const job = await compressor.fetch("https://www.example.com/image.png", {
    image: { output: { format: "avif" } },
    webhook: { url: "https://example.com/webhooks/compressor" }
});
```

Verify every delivery with the webhook signing secret of your account (on the
API Keys page of the dashboard). Verification needs the raw request body,
exactly as received, and neither a client nor an API key:

```ts
import express from "express";
import { Compressor, WebhookVerificationError } from "@compressor-app/sdk";

const app = express();

app.post("/webhooks/compressor", express.raw({ type: "application/json" }), (req, res) => {
    let job;

    try {
        job = Compressor.webhooks.verify(
            req.body, // a Buffer: the raw body
            req.get("Compressor-Signature"),
            process.env.COMPRESSOR_WEBHOOK_SECRET
        );
    } catch (err) {
        if (err instanceof WebhookVerificationError) {
            return res.status(400).send("Invalid signature");
        }

        throw err;
    }

    if (job.status === "completed") {
        console.log("Finished", job.id, job.url);
    } else {
        console.log("Failed", job.id, job.error?.code);
    }

    res.sendStatus(204);
});
```

`verify(payload, signatureHeader, secret, tolerance = 300)` returns the payload
as a `Job`. It throws `WebhookVerificationError` when the header is malformed,
the signature does not match, or the timestamp is more than `tolerance` seconds
away from now. The same function is exported by name:

```ts
import { webhooks } from "@compressor-app/sdk";

const job = webhooks.verify(rawBody, signatureHeader, secret);
```

A delivery can arrive more than once. Use the `Compressor-Delivery` header or
the job `id` to ignore duplicates.

## Account

```ts
const account = await compressor.account.get();

console.log(account.account.max_file_size, account.quota?.remaining);
```

## Errors

A call returns a value or throws. Every error extends `CompressorError`.

| Error | When |
| --- | --- |
| `APIError` | The API answered with an error. Has `status`, `code`, `message`, `requestId` and `body`. |
| `BadRequestError` | 400 |
| `AuthenticationError` | 401 |
| `QuotaExceededError` | 402: the monthly quota is used up |
| `PermissionDeniedError` | 403 |
| `NotFoundError` | 404 |
| `ConflictError` | 409 |
| `FileTooLargeError` | 413 |
| `UnsupportedMediaError` | 415 |
| `UnprocessableEntityError` | 422 |
| `ValidationError` | 422 with the code `validation_failed`. Has `errors: [{ field, message }]`. Extends `UnprocessableEntityError`. |
| `RateLimitError` | 429. Has `retryAfter` in seconds. |
| `InternalServerError` | 500 and above |
| `ConnectionError` | The request got no response. |
| `TimeoutError` | The request ran into its timeout. Extends `ConnectionError`. |
| `JobFailedError` | The job failed. Has `job`, `code` and `message`. |
| `WaitTimeoutError` | `jobs.wait` gave up. Has `jobId`. |
| `WebhookVerificationError` | A webhook delivery could not be verified. |

The classes from `BadRequestError` to `InternalServerError` extend `APIError`.
An error status without a class of its own is thrown as a plain `APIError`.

```ts
import { Compressor, ValidationError, RateLimitError, APIError } from "@compressor-app/sdk";

try {
    await compressor.upload("photo.jpg", { image: { resize: { mode: "cover", width: 640 } } });
} catch (err) {
    if (err instanceof ValidationError) {
        for (const { field, message } of err.errors) {
            console.error(`${field}: ${message}`);
        }
    } else if (err instanceof RateLimitError) {
        console.error(`Rate limited. Retry in ${err.retryAfter} seconds.`);
    } else if (err instanceof APIError) {
        console.error(err.status, err.code, err.message, err.requestId);
    } else {
        throw err;
    }
}
```

Branch on `code`, not on `message`: codes are stable, messages may change.

`ConnectionError` and `TimeoutError` are classes of this package. Node.js has no
built-in classes with these names, so import them from `@compressor-app/sdk`.

Wrong arguments, such as a missing file or an empty URL, throw a `TypeError`.
A path that cannot be read throws the error of `node:fs` (for example `ENOENT`).
A request cancelled through `signal` rejects with the reason of the signal.

## Retries

Requests are retried up to 2 times on network errors, timeouts and the HTTP
statuses 408, 409, 429, 500, 502 and 503. The delay starts at 0.5 seconds and
doubles with every attempt, with jitter, up to 8 seconds. After a 409 or 429 with a `Retry-After` header the SDK waits that long instead; if it is more than 60 seconds the error is thrown without a retry.

Other 4xx statuses are not retried. A `504 job_timeout` is not retried either:
the job is still running, so the SDK polls it.

```ts
const compressor = new Compressor({ maxRetries: 5 });

await compressor.upload("photo.jpg", {}, { maxRetries: 0 }); // for one call
```

## Idempotency

Every `upload` and `fetch` carries an `Idempotency-Key` header. The SDK
generates a UUID for each call and sends the same one on every retry of that
call, so a retry never runs or bills a second job. To make your own repeats of
a call safe as well, pass a key:

```ts
await compressor.fetch("https://www.example.com/image.png", {}, { idempotencyKey: "order-1234" });
```

A key is 1 to 255 characters. The API remembers it for 24 hours.

## Timeouts

Timeouts are in milliseconds. `upload` and `fetch` wait up to 630,000 ms
(10.5 minutes) for a response, because the API can hold a synchronous request
for 10 minutes. Every other call waits up to 30,000 ms.

```ts
const compressor = new Compressor({ timeout: 60_000 }); // replaces both defaults

await compressor.upload("video.mov", {}, { timeout: 120_000 }); // for one call
```

The timeout applies to each attempt. To cancel a call yourself, pass an
`AbortSignal`; it also cancels the polling that may follow:

```ts
await compressor.upload("video.mov", {}, { signal: AbortSignal.timeout(300_000) });
```

The built-in `fetch` of Node.js stops waiting for a response after 5 minutes of
silence. The SDK lifts that limit for its own requests so that the timeouts
above apply. It cannot do so when you pass your own `fetch`, or when the
process uses a custom global dispatcher such as a proxy agent. In those cases
use `async: true` with `jobs.wait` for jobs that may run longer than 5 minutes.

## Configuration

```ts
const compressor = new Compressor({
    apiKey: "your-api-key",                // default: process.env.COMPRESSOR_API_KEY
    baseUrl: "https://api.compressor.app", // the default
    timeout: 60_000,                       // milliseconds; default 630,000 for upload/fetch, 30,000 otherwise
    maxRetries: 2,                         // the default
    fetch: customFetch                     // default: the built-in fetch
});
```

The third argument of `upload` and `fetch`, and the last of `jobs.get` and
`account.get`, sets options for one call:

| Option | |
| --- | --- |
| `timeout` | Milliseconds. |
| `maxRetries` | |
| `signal` | An `AbortSignal`. |
| `idempotencyKey` | `upload` and `fetch` only. |
| `filename` | `upload` only. |

## Requirements

- Node.js 20 or later.
- No runtime dependencies.
- Ships ESM and CommonJS builds with TypeScript declarations.

## API documentation

The SDK follows the API one to one, so the API documentation is also the reference for every option:

| Topic | Page |
| --- | --- |
| Uploading a file | [File Upload](https://compressor.app/docs/api/requests/file-upload) |
| Processing a file from a URL | [File Fetch](https://compressor.app/docs/api/requests/file-fetch) |
| Results and errors | [Response Format](https://compressor.app/docs/api/responses/response-format) |
| Background jobs | [Async Processing](https://compressor.app/docs/api/async-workflows/async-processing), [Polling](https://compressor.app/docs/api/async-workflows/polling) |
| Webhooks and signatures | [Webhooks](https://compressor.app/docs/api/async-workflows/webhooks) |
| Images, video, audio, documents | [Images](https://compressor.app/docs/api/processing/images), [Video](https://compressor.app/docs/api/processing/video), [Audio](https://compressor.app/docs/api/processing/audio), [Documents](https://compressor.app/docs/api/processing/documents) |
| Saving results to your own bucket | [External Storage](https://compressor.app/docs/api/storage) |

## Other SDKs

- [Python](https://github.com/compressor-app/compressor-python)
- [PHP](https://github.com/compressor-app/compressor-php)
- [Go](https://github.com/compressor-app/compressor-go)
- [Ruby](https://github.com/compressor-app/compressor-ruby)

Any other language can call the API directly; see the [documentation](https://compressor.app/docs/api/getting-started) or generate a client from the [OpenAPI description](https://compressor.app/openapi.yaml).

## Support

Questions and bug reports are welcome in this repository's issues, or through the [Help Center](https://compressor.app/help). When reporting a failed request, include the request ID from the error.

## License

MIT. See [LICENSE](LICENSE).
