/**
 * HTTP transport helpers for Bilibili requests: browser-consistent headers,
 * reverse-proxy-safe URL construction (preserving WBI `%20` signing encoding),
 * single transient-socket retry, TLS interception diagnostics, and
 * caller-isolated Promise coalescing.
 */
import { BilibiliError } from './types.ts';
/** Default browser-identifying User-Agent header. */
export declare const BILIBILI_DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
/**
 * The headers a real browser sends to bilibili beside its user agent.
 *
 * Risk control fingerprints the whole header set, not only the user agent: a
 * request carrying `user-agent` alone answers `-412` ("request was banned") or
 * an empty result page even when a valid SESSDATA cookie is attached. Measured
 * on 2026-10-27 against `/x/web-interface/wbi/search/type`: UA only -> 0 rows,
 * UA plus these headers -> 20 rows.
 */
export declare const BILIBILI_BROWSER_HEADERS: Readonly<Record<string, string>>;
/**
 * Build the browser-consistent header set for one request.
 * @param userAgent - the configured or default user agent.
 * @param extra - per-call headers merged last (for example `accept`).
 * @returns a fresh header record every request may mutate.
 */
export declare function browserHeaders(userAgent: string, extra?: Readonly<Record<string, string>>): Record<string, string>;
/**
 * Join baseUrl and an API path while preserving any reverse-proxy path prefix
 * (e.g. `https://proxy.example/bili` + `/x/web-interface/view`).
 * For WBI-signed requests (`w_rid` present), spaces are encoded as `%20` via
 * `encodeURIComponent` so the wire query matches the signature byte-for-byte.
 */
export declare function buildApiUrl(baseUrl: string, path: string, params: Readonly<Record<string, string | number>>): URL;
/** TLS certificate verification codes emitted when a proxy/antivirus re-signs HTTPS. */
export declare const TLS_INTERCEPTION_CODES: ReadonlySet<string>;
/** Slice text to at most maxChars UTF-16 code units without splitting a surrogate pair. */
export declare function safeSlice(text: string, maxChars: number): string;
/** Safely cancel an unread response body without leaking unhandled rejections. */
export declare function cancelBody(response: Response): void;
/**
 * Convert a transport-layer failure into a structured BilibiliError, surfacing
 * TLS middlebox interception as `BILIBILI_TLS_UNTRUSTED` and appending the
 * underlying error code (e.g. `[ECONNREFUSED]`) on general network failures.
 */
export declare function requestFailure(cause: unknown, target: string | URL, label?: string): BilibiliError;
/**
 * Execute one idempotent GET with a per-attempt timeout and one short backoff
 * retry on transient socket failures. Caller cancellation aborts immediately.
 */
export declare function fetchWithRetry(url: string | URL, init: Omit<RequestInit, 'signal'>, timeoutMs: number, signal?: AbortSignal): Promise<Response>;
/**
 * Coalesce concurrent async calls into a single shared execution while
 * decoupling the underlying AbortSignal from any individual caller:
 * - aborting one caller rejects only that caller immediately without
 *   cancelling sibling callers sharing the in-flight request;
 * - the underlying AbortController is aborted only when every active waiter
 *   has aborted, and the slot is cleared immediately so subsequent callers
 *   start a fresh request.
 */
export declare class CoalescedTask<T> {
    private inflight;
    /** Whether an in-flight shared execution is currently active. */
    get active(): boolean;
    run(factory: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T>;
}
/**
 * Bounded in-memory LRU cache with per-entry TTL.
 * Accessing an unexpired entry refreshes its recency to the tail of the Map.
 */
export declare class TtlLruCache<K, V> {
    private readonly entries;
    private readonly maxEntries;
    private readonly ttlMs;
    private readonly now;
    constructor(maxEntries: number, ttlMs: number, now?: () => number);
    get size(): number;
    get(key: K): V | undefined;
    set(key: K, value: V): void;
    delete(key: K): boolean;
    clear(): void;
}
/**
 * Per-key Promise coalescing that preserves CoalescedTask's caller-isolated
 * AbortSignal semantics and cleans up idle key slots automatically.
 */
export declare class KeyedCoalescedTasks<K, V> {
    private readonly tasks;
    run(key: K, factory: (signal: AbortSignal) => Promise<V>, signal?: AbortSignal): Promise<V>;
}
