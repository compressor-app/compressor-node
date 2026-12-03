import { createHmac, timingSafeEqual } from "node:crypto";
import { WebhookVerificationError } from "./errors";
import { Job } from "./job";
import type { JobData } from "./types";

/** The default tolerance for the age of a delivery, in seconds. */
const DEFAULT_TOLERANCE = 300;

/**
 * Verifies the signature of a webhook delivery and returns its payload.
 *
 * @param payload The raw request body, exactly as received. Do not parse and
 *   re-serialize it: the signature is computed over the original bytes.
 * @param signatureHeader The value of the `Compressor-Signature` header.
 * @param secret The webhook signing secret of the account.
 * @param tolerance How far the timestamp of the delivery may be from now, in
 *   seconds. Defaults to 300.
 * @throws {WebhookVerificationError} The header is malformed, the signature
 *   does not match, or the timestamp is outside the tolerance.
 */
export function verify(
    payload: string | Uint8Array,
    signatureHeader: string | null | undefined,
    secret: string,
    tolerance: number = DEFAULT_TOLERANCE
): Job {
    if (typeof secret !== "string" || secret === "") {
        throw new TypeError("webhooks.verify: secret is required");
    }

    if (typeof payload !== "string" && !(payload instanceof Uint8Array)) {
        throw new TypeError("webhooks.verify: payload must be the raw request body, as a string or bytes");
    }

    const { timestamp, signatures } = parseHeader(signatureHeader);
    const body = typeof payload === "string" ? Buffer.from(payload, "utf8") : payload;
    const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest();

    const matches = signatures.some((signature) => {
        const given = Buffer.from(signature, "hex");

        return given.length === expected.length && timingSafeEqual(given, expected);
    });

    if (!matches) {
        throw new WebhookVerificationError("The webhook signature does not match the payload");
    }

    const age = Math.abs(Date.now() / 1000 - timestamp);

    if (age > tolerance) {
        throw new WebhookVerificationError(
            `The webhook timestamp is outside the tolerance of ${tolerance} seconds`
        );
    }

    let data: unknown;

    try {
        data = JSON.parse(Buffer.from(body).toString("utf8"));
    } catch {
        throw new WebhookVerificationError("The webhook payload is not valid JSON");
    }

    if (typeof data !== "object" || data === null || typeof (data as JobData).id !== "string") {
        throw new WebhookVerificationError("The webhook payload is not a job");
    }

    return new Job(data as JobData);
}

function parseHeader(header: string | null | undefined): { timestamp: number; signatures: string[] } {
    if (typeof header !== "string" || header === "") {
        throw new WebhookVerificationError("The Compressor-Signature header is missing");
    }

    let timestamp: number | null = null;
    const signatures: string[] = [];

    for (const item of header.split(",")) {
        const separator = item.indexOf("=");
        const key = item.slice(0, separator).trim();
        const value = item.slice(separator + 1).trim();

        if (separator === -1) {
            continue;
        }

        if (key === "t" && /^\d+$/.test(value)) {
            timestamp = Number(value);
        } else if (key === "v1" && /^[0-9a-fA-F]{64}$/.test(value)) {
            signatures.push(value);
        }
    }

    if (timestamp === null || signatures.length === 0) {
        throw new WebhookVerificationError(
            "The Compressor-Signature header is malformed: expected t=<unix seconds>,v1=<hex signature>"
        );
    }

    return { timestamp, signatures };
}

/** Webhook helpers. They need no client and no API key. */
export const webhooks = { verify } as const;
