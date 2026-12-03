// Node's built-in fetch gives up when a response has sent no headers for 300
// seconds, whatever AbortSignal the caller passes. A synchronous upload or
// fetch can be held by the API for 10 minutes, so requests made with the
// built-in fetch go through a dispatcher without those two limits; the
// SDK's own timeout (an AbortSignal) is the only one that applies.
//
// Node does not export the Agent class of its bundled HTTP client, so the
// class is taken from the global dispatcher. If that is not a plain Agent
// (a proxy agent, a mock, a different runtime) nothing is changed.

const GLOBAL_DISPATCHER = Symbol.for("undici.globalDispatcher.1");

let cached: object | null | undefined;

export function longRequestDispatcher(): object | null {
    if (cached !== undefined) {
        return cached;
    }

    cached = null;

    try {
        const current = (globalThis as Record<symbol, unknown>)[GLOBAL_DISPATCHER];
        const Agent = (current as { constructor?: unknown } | undefined)?.constructor;

        if (typeof Agent === "function" && Agent.name === "Agent") {
            cached = new (Agent as new (options: object) => object)({
                headersTimeout: 0,
                bodyTimeout: 0
            });
        }
    } catch {
        cached = null;
    }

    return cached;
}
