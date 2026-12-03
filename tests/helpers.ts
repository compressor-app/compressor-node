import http from "node:http";
import type { AddressInfo } from "node:net";

export interface Recorded {
    method: string;
    path: string;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
    json(): unknown;
}

export interface Reply {
    status?: number;
    json?: unknown;
    body?: string | Buffer;
    headers?: Record<string, string>;
    /** Milliseconds to wait before answering. */
    delay?: number;
}

export type Handler = Reply | ((request: Recorded) => Reply | Promise<Reply>);

/** A local HTTP server that answers from a queue and records what it was sent. */
export class Stub {
    readonly requests: Recorded[] = [];
    url = "";

    #queue: Handler[] = [];
    #routes = new Map<string, Handler>();
    #server: http.Server;

    constructor() {
        this.#server = http.createServer((req, res) => {
            const chunks: Buffer[] = [];

            req.on("data", (chunk: Buffer) => chunks.push(chunk));
            req.on("end", () => {
                const body = Buffer.concat(chunks);
                const recorded: Recorded = {
                    method: req.method ?? "",
                    path: req.url ?? "",
                    headers: req.headers,
                    body,
                    json: () => JSON.parse(body.toString("utf8"))
                };

                this.requests.push(recorded);
                void this.#answer(recorded, res);
            });
        });
    }

    async #answer(recorded: Recorded, res: http.ServerResponse): Promise<void> {
        const handler = this.#routes.get(recorded.path) ?? this.#queue.shift();

        const reply: Reply =
            handler === undefined
                ? { status: 599, json: { success: false, status: 599, code: "unexpected_request", message: "Nothing queued" } }
                : typeof handler === "function"
                  ? await handler(recorded)
                  : handler;

        if (reply.delay) {
            await new Promise((resolve) => setTimeout(resolve, reply.delay));
        }

        const payload = reply.json !== undefined ? JSON.stringify(reply.json) : (reply.body ?? "");

        res.writeHead(reply.status ?? 200, {
            ...(reply.json !== undefined ? { "Content-Type": "application/json; charset=utf-8" } : {}),
            ...reply.headers
        });
        res.end(payload);
    }

    /** Answers for the next requests, in order. */
    enqueue(...handlers: Handler[]): void {
        this.#queue.push(...handlers);
    }

    /** A fixed answer for one path, whatever is queued. */
    route(path: string, handler: Handler): void {
        this.#routes.set(path, handler);
    }

    reset(): void {
        this.requests.length = 0;
        this.#queue = [];
        this.#routes.clear();
    }

    async start(): Promise<void> {
        await new Promise<void>((resolve) => this.#server.listen(0, "127.0.0.1", resolve));
        this.url = `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
    }

    async stop(): Promise<void> {
        this.#server.closeAllConnections();
        await new Promise((resolve) => this.#server.close(resolve));
    }
}

export const JOB_ID = "38a8bb5e-7b50-4a22-a0a6-b9602fccb225";

export const RESULT = {
    id: JOB_ID,
    url: "https://api.compressor.app/d/1765712100/38a8bb5e-7b50-4a22-a0a6-b9602fccb225/image.jpeg",
    input: {
        name: "image.jpg",
        type: "image",
        format: "jpeg",
        mime: "image/jpeg",
        size: 588603,
        sha1: "aad2a74bc3c322b2a1db120ed0d8804c1b23e9bb"
    },
    output: {
        name: "image.jpeg",
        type: "image",
        format: "jpeg",
        mime: "image/jpeg",
        size: 257042,
        sha1: "0fa123704be4c84af340f3f6ede800ba254344c2"
    }
};

export const COMPLETED = { ...RESULT, status: "completed" };
export const ENQUEUED = { id: JOB_ID, status: "enqueued" };
export const PROCESSING = { id: JOB_ID, status: "processing" };

export const FAILED = {
    id: JOB_ID,
    status: "failed",
    error: { code: "processing_failed", message: "The file could not be processed." }
};

export function apiError(status: number, code: string, extra: Record<string, unknown> = {}): Reply {
    return {
        status,
        json: {
            success: false,
            status,
            code,
            id: "0c3a7bf4-9986-4f4a-bb72-155e9111c5de",
            message: `Error ${code}`,
            ...extra
        }
    };
}

/** Parses a recorded multipart request the way a server would. */
export function parseForm(request: Recorded): Promise<FormData> {
    return new Request("http://stub.invalid/", {
        method: "POST",
        headers: { "content-type": String(request.headers["content-type"]) },
        body: request.body
    }).formData();
}

/**
 * A stand-in for the SDK's sleep: records the delay that was asked for but
 * waits 2 ms at most, so retries and polling run fast.
 */
export async function fastSleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) {
        throw signal.reason;
    }

    await new Promise((resolve) => setTimeout(resolve, Math.min(ms, 2)));
}
