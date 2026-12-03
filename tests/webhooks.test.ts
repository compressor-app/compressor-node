import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Compressor, CompressorError, Job, WebhookVerificationError, webhooks } from "../src/index";
import { COMPLETED, FAILED } from "./helpers";

const SECRET = "whsec_test_secret";
const now = (): number => Math.floor(Date.now() / 1000);

function sign(payload: string | Buffer, timestamp: number, secret = SECRET): string {
    const signature = createHmac("sha256", secret).update(`${timestamp}.`).update(payload).digest("hex");

    return `t=${timestamp},v1=${signature}`;
}

describe("webhooks.verify", () => {
    const payload = JSON.stringify(COMPLETED);

    it("returns the job for a valid delivery", () => {
        const job = Compressor.webhooks.verify(payload, sign(payload, now()), SECRET);

        expect(job).toBeInstanceOf(Job);
        expect(job).toMatchObject(COMPLETED);
        expect(job.savedBytes).toBe(331561);
    });

    it("accepts the payload as bytes and returns failed jobs too", () => {
        const body = Buffer.from(JSON.stringify(FAILED), "utf8");
        const job = webhooks.verify(body, sign(body, now()), SECRET);

        expect(job.status).toBe("failed");
        expect(job.error).toEqual(FAILED.error);
        expect(webhooks.verify(new Uint8Array(body), sign(body, now()), SECRET).id).toBe(FAILED.id);
    });

    it("verifies the exact bytes, not a re-serialized body", () => {
        const spaced = `{ "id": "${COMPLETED.id}",  "status": "enqueued" }`;

        expect(webhooks.verify(spaced, sign(spaced, now()), SECRET).status).toBe("enqueued");
        expect(() => webhooks.verify(JSON.stringify(JSON.parse(spaced)), sign(spaced, now()), SECRET)).toThrow(
            WebhookVerificationError
        );
    });

    it("rejects a wrong signature", () => {
        const header = sign(payload, now(), "another-secret");

        expect(() => webhooks.verify(payload, header, SECRET)).toThrow(WebhookVerificationError);
        expect(() => webhooks.verify(payload, header, SECRET)).toThrow(CompressorError);
        expect(() => webhooks.verify(`${payload} `, sign(payload, now()), SECRET)).toThrow(/does not match/);
        expect(() => webhooks.verify(payload, `t=${now()},v1=${"0".repeat(64)}`, SECRET)).toThrow(/does not match/);
    });

    it("rejects a signature made for another timestamp", () => {
        const [, v1] = sign(payload, now() - 10).split(",");

        expect(() => webhooks.verify(payload, `t=${now()},${v1}`, SECRET)).toThrow(/does not match/);
    });

    it("rejects a stale or future timestamp", () => {
        expect(() => webhooks.verify(payload, sign(payload, now() - 301), SECRET)).toThrow(/tolerance/);
        expect(() => webhooks.verify(payload, sign(payload, now() + 400), SECRET)).toThrow(WebhookVerificationError);
        expect(() => webhooks.verify(payload, sign(payload, now() - 200), SECRET)).not.toThrow();
    });

    it("honours a custom tolerance", () => {
        expect(() => webhooks.verify(payload, sign(payload, now() - 30), SECRET, 10)).toThrow(/tolerance/);
        expect(() => webhooks.verify(payload, sign(payload, now() - 3000), SECRET, 3600)).not.toThrow();
    });

    it.each([
        ["an empty header", ""],
        ["a missing header", undefined],
        ["no timestamp", `v1=${"a".repeat(64)}`],
        ["no signature", `t=${now()}`],
        ["a timestamp that is not a number", `t=yesterday,v1=${"a".repeat(64)}`],
        ["a signature that is not hex", `t=${now()},v1=not-hex`],
        ["a short signature", `t=${now()},v1=abcd`],
        ["garbage", "garbage"]
    ])("rejects %s", (_name, header) => {
        expect(() => webhooks.verify(payload, header, SECRET)).toThrow(WebhookVerificationError);
    });

    it("rejects a signed payload that is not a job", () => {
        expect(() => webhooks.verify("not json", sign("not json", now()), SECRET)).toThrow(WebhookVerificationError);
        expect(() => webhooks.verify("[]", sign("[]", now()), SECRET)).toThrow(WebhookVerificationError);
    });

    it("requires a secret", () => {
        expect(() => webhooks.verify(payload, sign(payload, now()), "")).toThrow(TypeError);
    });
});
