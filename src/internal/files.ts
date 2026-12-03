import { randomUUID } from "node:crypto";
import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

/** Everything `upload` accepts as a file. */
export type Uploadable =
    | string
    | Uint8Array
    | ArrayBuffer
    | Blob
    | Readable
    | WebReadableStream<Uint8Array>
    | ReadableStream<Uint8Array>;

type Part = string | Blob | Uint8Array | ArrayBuffer;

export interface UploadFile {
    blob: Blob;
    filename: string;
}

/**
 * Turns the input into a Blob and a file name.
 *
 * A path becomes a Blob backed by the file on disk, so it is not read into
 * memory. A stream is read to its end and kept in memory, which lets the
 * request be retried like any other.
 */
export async function toUploadFile(file: Uploadable, filename?: string): Promise<UploadFile> {
    if (typeof file === "string") {
        if (file === "") {
            throw new TypeError("upload: the file path is empty");
        }

        // openAsBlob reports a missing file differently from one Node version
        // to the next; stat fails first, with the usual ENOENT.
        await stat(file);

        return { blob: await openAsBlob(file), filename: filename || basename(file) || "file" };
    }

    if (file instanceof Blob) {
        const name = "name" in file && typeof file.name === "string" ? file.name : "";

        return { blob: file, filename: filename || name || "file" };
    }

    if (file instanceof Uint8Array || file instanceof ArrayBuffer) {
        return { blob: new Blob([file as Part]), filename: filename || "file" };
    }

    if (file instanceof Readable) {
        const chunks: Uint8Array[] = [];

        for await (const chunk of file) {
            chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : (chunk as Uint8Array));
        }

        // A stream from fs.createReadStream knows the path it reads.
        const path = (file as { path?: unknown }).path;
        const name = typeof path === "string" ? basename(path) : "";

        return { blob: new Blob(chunks as Part[]), filename: filename || name || "file" };
    }

    if (typeof ReadableStream !== "undefined" && file instanceof ReadableStream) {
        return { blob: await new Response(file as never).blob(), filename: filename || "file" };
    }

    throw new TypeError(
        "upload: file must be a path, a Buffer or Uint8Array, a Blob or File, or a readable stream"
    );
}

export interface MultipartBody {
    body: Blob;
    contentType: string;
}

/**
 * Builds the multipart/form-data body of POST /v1/upload.
 *
 * The body is put together by hand because the options must travel as a
 * part with `Content-Type: application/json` and no file name. FormData
 * cannot express that: a Blob appended to it is always sent with a file
 * name, and the API then counts it as a second file.
 *
 * The result is a Blob, so its length is known and it can be sent again on
 * a retry. A file-backed Blob inside it is still read from disk on demand.
 */
export function buildMultipart(file: UploadFile, data?: object): MultipartBody {
    const boundary = `----compressor-${randomUUID()}`;
    const parts: Part[] = [];

    if (data !== undefined) {
        parts.push(
            `--${boundary}\r\n` +
                'Content-Disposition: form-data; name="data"\r\n' +
                "Content-Type: application/json\r\n\r\n" +
                `${JSON.stringify(data)}\r\n`
        );
    }

    parts.push(
        `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="file"; filename="${escapeQuoted(file.filename)}"\r\n` +
            "Content-Type: application/octet-stream\r\n\r\n",
        file.blob,
        `\r\n--${boundary}--\r\n`
    );

    return {
        body: new Blob(parts),
        contentType: `multipart/form-data; boundary=${boundary}`
    };
}

// The escaping browsers use for names in multipart/form-data.
function escapeQuoted(value: string): string {
    return value.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");
}
