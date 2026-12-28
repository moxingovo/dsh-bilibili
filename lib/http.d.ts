/**
 * HTTP transport helpers for Bilibili requests: browser-consistent headers,
 * reverse-proxy-safe URL construction (preserving WBI `%20` signing encoding),
 * single transient-socket retry, TLS interception diagnostics, and
 * caller-isolated Promise coalescing.
 */
import { BilibiliError } from './types.ts';
/** Maximum response bytes for image CDN fetches (16 MiB). */
export declare const BILIBILI_IMAGE_MAX_BYTES: number;
/** Maximum response bytes for subtitle CDN JSON fetches (10 MiB). */
export declare const BILIBILI_SUBTITLE_MAX_BYTES: number;
/** Maximum response bytes for API JSON/XML/Protobuf fetches (20 MiB). */
export declare const BILIBILI_API_RESPONSE_MAX_BYTES: number;
/** Official Bilibili media/CDN domain suffixes permitted for image, subtitle, and stream fetches. */
export declare const BILIBILI_ALLOWED_MEDIA_HOST_SUFFIXES: readonly string[];
/** Overseas Bilibili Akamai mirror node pattern (avoids trusting arbitrary multi-tenant *.akamaized.net hosts). */
export declare const BILIBILI_ALLOWED_AKAMAI_HOST_PATTERN: RegExp;
/** Expand a leading `~`, `~/`, or `~\` path prefix to the current user's home directory. */
export declare function expandHomePath(filePath: string): string;
/** Options controlling media/CDN URL validation (explicit test switch for local mock servers). */
export interface MediaUrlCheckOptions {
    /** Explicit test-only switch allowing non-allowlisted HTTP(S) hosts (never enables non-HTTP schemes). */
    readonly allowUntrustedMediaHosts?: boolean;
    /** Additional trusted media domain suffixes (exact match or subdomain). */
    readonly allowedMediaHosts?: readonly string[];
}
/** Default browser-identifying User-Agent header. */
export declare const BILIBILI_DEFAULT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";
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
/** Return true when hostname points to a local loopback interface (localhost, 127.0.0.0/8, ::1). */
export declare function isLoopbackHostname(hostname: string): boolean;
/**
 * Only attach credentials (Cookie / Authorization) to HTTPS URLs, or explicit
 * local HTTP loopback URLs used by local test/proxy servers.
 */
export declare function isCredentialSafeUrl(url: URL): boolean;
/**
 * Normalize and validate one custom `allowedMediaHosts` domain suffix:
 * strips optional leading `*.` / `.` and trailing `.`, and rejects single-label
 * TLDs (e.g. `com`), wildcards in the middle, IP literals, and private hosts.
 */
export declare function normalizeAllowedMediaHost(rawSuffix: string): string | undefined;
/**
 * Validate a Bilibili media/subtitle/stream URL against SSRF and protocol downgrade:
 * - Normalizes protocol-relative `//...` to `https://...`;
 * - Rejects embedded userinfo, IP literals, and loopback/private/link-local hostnames;
 * - Requires hostname to match official Bilibili media/CDN domains (or explicit `allowedMediaHosts`);
 * - Automatically upgrades default-port `http:` URLs on allowlisted hosts to `https:` (refusing non-default `http:` ports and non-HTTP schemes).
 * Pass `{ allowUntrustedMediaHosts: true }` only in local tests.
 */
export declare function assertAllowedMediaUrl(rawUrl: string, options?: MediaUrlCheckOptions): URL;
/**
 * Stream a Response body into a Uint8Array while enforcing a hard byte ceiling
 * (checks Content-Length upfront and cancels the underlying stream immediately
 * upon overflow).
 */
export declare function readResponseBytesWithLimit(response: Response, maxBytes: number, target: string | URL, label: string, signal?: AbortSignal): Promise<Uint8Array>;
/** Stream a Response body as UTF-8 text with a hard byte ceiling. */
export declare function readResponseTextWithLimit(response: Response, maxBytes: number, target: string | URL, label: string, signal?: AbortSignal): Promise<string>;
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
