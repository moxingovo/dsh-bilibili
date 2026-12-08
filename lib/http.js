/**
 * HTTP transport helpers for Bilibili requests: browser-consistent headers,
 * reverse-proxy-safe URL construction (preserving WBI `%20` signing encoding),
 * single transient-socket retry, and caller-isolated Promise coalescing.
 */
/** Default browser-identifying User-Agent header. */
export const BILIBILI_DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
/**
 * The headers a real browser sends to bilibili beside its user agent.
 *
 * Risk control fingerprints the whole header set, not only the user agent: a
 * request carrying `user-agent` alone answers `-412` ("request was banned") or
 * an empty result page even when a valid SESSDATA cookie is attached. Measured
 * on 2026-10-27 against `/x/web-interface/wbi/search/type`: UA only -> 0 rows,
 * UA plus these headers -> 20 rows.
 */
export const BILIBILI_BROWSER_HEADERS = {
    referer: 'https://www.bilibili.com/',
    origin: 'https://www.bilibili.com',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'sec-ch-ua': '"Chromium";v="126", "Not:A-Brand";v="24"',
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': '"Windows"',
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-site',
};
/**
 * Build the browser-consistent header set for one request.
 * @param userAgent - the configured or default user agent.
 * @param extra - per-call headers merged last (for example `accept`).
 * @returns a fresh header record every request may mutate.
 */
export function browserHeaders(userAgent, extra = {}) {
    return { 'user-agent': userAgent, ...BILIBILI_BROWSER_HEADERS, ...extra };
}
/**
 * Join baseUrl and an API path while preserving any reverse-proxy path prefix
 * (e.g. `https://proxy.example/bili` + `/x/web-interface/view`).
 * For WBI-signed requests (`w_rid` present), spaces are encoded as `%20` via
 * `encodeURIComponent` so the wire query matches the signature byte-for-byte.
 */
export function buildApiUrl(baseUrl, path, params) {
    const normalizedBase = baseUrl.replace(/\/+$/, '');
    const normalizedPath = path.startsWith('/') ? path : '/' + path;
    const url = new URL(normalizedBase + normalizedPath);
    if (Object.prototype.hasOwnProperty.call(params, 'w_rid')) {
        const encoded = Object.entries(params)
            .map(([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(String(value)))
            .join('&');
        if (encoded.length > 0)
            url.search = '?' + encoded;
    }
    else {
        for (const [key, value] of Object.entries(params))
            url.searchParams.set(key, String(value));
    }
    return url;
}
const RETRYABLE_NETWORK_CODES = new Set([
    'ECONNRESET',
    'ETIMEDOUT',
    'EPIPE',
    'UND_ERR_SOCKET',
    'UND_ERR_CONNECT_TIMEOUT',
]);
function networkCauseCode(cause) {
    if (typeof cause !== 'object' || cause === null)
        return undefined;
    const wrapped = cause;
    const inner = typeof wrapped.cause === 'object' && wrapped.cause !== null ? wrapped.cause : undefined;
    const code = inner?.code ?? wrapped.code;
    return typeof code === 'string' && code.length > 0 ? code : undefined;
}
function sleep(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted === true) {
            reject(signal.reason);
            return;
        }
        const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
        }, ms);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal?.reason);
        };
        signal?.addEventListener('abort', onAbort, { once: true });
    });
}
/**
 * Execute one idempotent GET with a per-attempt timeout and one short backoff
 * retry on transient socket failures. Caller cancellation aborts immediately.
 */
export async function fetchWithRetry(url, init, timeoutMs, signal) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
        const signals = [];
        if (signal !== undefined)
            signals.push(signal);
        signals.push(AbortSignal.timeout(timeoutMs));
        try {
            return await fetch(url, { ...init, signal: AbortSignal.any(signals) });
        }
        catch (cause) {
            if (signal?.aborted === true)
                throw cause;
            lastError = cause;
            const code = networkCauseCode(cause);
            if (attempt === 0 && code !== undefined && RETRYABLE_NETWORK_CODES.has(code)) {
                await sleep(300, signal);
                continue;
            }
            throw cause;
        }
    }
    throw lastError;
}
/**
 * Coalesce concurrent async calls into a single shared execution while
 * decoupling the underlying AbortSignal from any individual caller:
 * - aborting one caller rejects only that caller immediately without
 *   cancelling sibling callers sharing the in-flight request;
 * - the underlying AbortController is aborted only when every active waiter
 *   has aborted, and the slot is cleared immediately so subsequent callers
 *   start a fresh request.
 */
export class CoalescedTask {
    inflight;
    run(factory, signal) {
        if (signal?.aborted === true) {
            return Promise.reject(signal.reason);
        }
        let state = this.inflight;
        if (state === undefined) {
            const controller = new AbortController();
            const promise = (async () => factory(controller.signal))();
            state = { promise, controller, waiters: 0 };
            this.inflight = state;
            const current = state;
            // Clear slot on settlement and swallow orphan rejections when all callers abort early.
            const cleanup = () => {
                if (this.inflight === current)
                    this.inflight = undefined;
            };
            promise.then(cleanup, cleanup);
        }
        const active = state;
        active.waiters += 1;
        return new Promise((resolve, reject) => {
            let settled = false;
            const releaseWaiter = () => {
                if (settled)
                    return;
                settled = true;
                active.waiters -= 1;
            };
            const onAbort = () => {
                if (settled)
                    return;
                releaseWaiter();
                if (active.waiters === 0) {
                    if (this.inflight === active)
                        this.inflight = undefined;
                    active.controller.abort(signal?.reason);
                }
                reject(signal?.reason);
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            active.promise.then((value) => {
                signal?.removeEventListener('abort', onAbort);
                if (settled)
                    return;
                releaseWaiter();
                resolve(value);
            }, (error) => {
                signal?.removeEventListener('abort', onAbort);
                if (settled)
                    return;
                releaseWaiter();
                reject(error);
            });
        });
    }
}
//# sourceMappingURL=http.js.map