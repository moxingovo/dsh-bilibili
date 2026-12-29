/**
 * HTTP transport helpers for Bilibili requests: browser-consistent headers,
 * reverse-proxy-safe URL construction (preserving WBI `%20` signing encoding),
 * single transient-socket retry, TLS interception diagnostics, and
 * caller-isolated Promise coalescing.
 */

import { isIP } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { BilibiliError } from './types.ts'

/** Maximum response bytes for image CDN fetches (16 MiB). */
export const BILIBILI_IMAGE_MAX_BYTES = 16 * 1024 * 1024

/** Maximum response bytes for subtitle CDN JSON fetches (10 MiB). */
export const BILIBILI_SUBTITLE_MAX_BYTES = 10 * 1024 * 1024

/** Maximum response bytes for API JSON/XML/Protobuf fetches (20 MiB). */
export const BILIBILI_API_RESPONSE_MAX_BYTES = 20 * 1024 * 1024

/** Official Bilibili media/CDN domain suffixes permitted for image, subtitle, and stream fetches. */
export const BILIBILI_ALLOWED_MEDIA_HOST_SUFFIXES: readonly string[] = [
  'hdslb.com',
  'biliimg.com',
  'bilivideo.com',
  'bilivideo.cn',
  'bilivideo.net',
  'acgvideo.com',
  'bilibili.com',
  'biliapi.net',
  'biliapi.com',
]

/** Overseas Bilibili Akamai mirror node pattern (avoids trusting arbitrary multi-tenant *.akamaized.net hosts). */
export const BILIBILI_ALLOWED_AKAMAI_HOST_PATTERN = /^[a-z0-9-]+-mirrorakam\.akamaized\.net$/i

/** Expand a leading `~`, `~/`, or `~\` path prefix to the current user's home directory. */
export function expandHomePath(filePath: string): string {
  const trimmed = filePath.trim()
  if (trimmed === '~') return homedir()
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return join(homedir(), trimmed.slice(2))
  }
  return trimmed
}

/** Options controlling media/CDN URL validation (explicit test switch for local mock servers). */
export interface MediaUrlCheckOptions {
  /** Explicit test-only switch allowing non-allowlisted HTTP(S) hosts (never enables non-HTTP schemes). */
  readonly allowUntrustedMediaHosts?: boolean
  /** Additional trusted media domain suffixes (exact match or subdomain). */
  readonly allowedMediaHosts?: readonly string[]
}

/** Default browser-identifying User-Agent header. */
export const BILIBILI_DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

/** Request header profile matching real browser fetch metadata across API, navigation, and media CDN calls. */
export type BrowserHeaderProfile = 'api' | 'navigate' | 'media'

const DEFAULT_UA_CLIENT_HINTS: Readonly<Record<string, string>> = {
  'sec-ch-ua': '"Chromium";v="142", "Google Chrome";v="142", "Not_A Brand";v="99"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"Windows"',
}

/**
 * The headers a real browser sends to bilibili API endpoints beside its default
 * desktop Chrome user agent.
 *
 * Risk control fingerprints the whole header set, not only the user agent: a
 * request carrying `user-agent` alone answers `-412` ("request was banned") or
 * an empty result page even when a valid SESSDATA cookie is attached. Measured
 * on 2026-10-27 against `/x/web-interface/wbi/search/type`: UA only -> 0 rows,
 * UA plus these headers -> 20 rows.
 */
export const BILIBILI_BROWSER_HEADERS: Readonly<Record<string, string>> = {
  referer: 'https://www.bilibili.com/',
  origin: 'https://www.bilibili.com',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  ...DEFAULT_UA_CLIENT_HINTS,
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'cors',
  'sec-fetch-site': 'same-site',
}

const NAVIGATE_BASE_HEADERS: Readonly<Record<string, string>> = {
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'sec-fetch-dest': 'document',
  'sec-fetch-mode': 'navigate',
  'sec-fetch-site': 'none',
  'sec-fetch-user': '?1',
  'upgrade-insecure-requests': '1',
}

const MEDIA_BASE_HEADERS: Readonly<Record<string, string>> = {
  referer: 'https://www.bilibili.com/',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  'sec-fetch-dest': 'empty',
  'sec-fetch-mode': 'no-cors',
  'sec-fetch-site': 'cross-site',
}

/**
 * Build the browser-consistent header set for one request.
 *
 * Emits the pinned Chrome 142 Windows `sec-ch-ua*` hints only when using the
 * built-in default User-Agent so a custom UA (e.g. macOS/Firefox/newer Chrome)
 * never sends contradictory client-hint headers. Selects fetch metadata matching
 * the request profile (`api` CORS, `navigate` document hop, or `media` CDN fetch).
 *
 * @param userAgent - the configured or default user agent.
 * @param extra - per-call headers merged last (for example `accept`).
 * @param profile - request context profile (defaults to `'api'`).
 * @returns a fresh header record every request may mutate.
 */
export function browserHeaders(
  userAgent: string,
  extra: Readonly<Record<string, string>> = {},
  profile: BrowserHeaderProfile = 'api',
): Record<string, string> {
  const hints = userAgent === BILIBILI_DEFAULT_USER_AGENT ? DEFAULT_UA_CLIENT_HINTS : {}
  if (profile === 'navigate') {
    return { 'user-agent': userAgent, ...NAVIGATE_BASE_HEADERS, ...hints, ...extra }
  }
  if (profile === 'media') {
    return { 'user-agent': userAgent, ...MEDIA_BASE_HEADERS, ...hints, ...extra }
  }
  return {
    'user-agent': userAgent,
    referer: 'https://www.bilibili.com/',
    origin: 'https://www.bilibili.com',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    ...hints,
    'sec-fetch-dest': 'empty',
    'sec-fetch-mode': 'cors',
    'sec-fetch-site': 'same-site',
    ...extra,
  }
}

/**
 * Validate and parse an API baseUrl consistently across plugin startup and
 * request building: requires `http:` or `https:`, and rejects embedded
 * credentials (`username`/`password`) and query parameters (`?query`).
 */
export function validateApiBaseUrl(baseUrl: string): URL {
  const trimmedBase = baseUrl.trim()
  let url: URL
  try {
    url = new URL(trimmedBase)
  } catch (cause: unknown) {
    throw new BilibiliError('invalid bilibili API baseUrl: ' + baseUrl, 'BILIBILI_BAD_REQUEST', { cause })
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new BilibiliError('invalid bilibili API baseUrl protocol: ' + url.protocol, 'BILIBILI_BAD_REQUEST')
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new BilibiliError('invalid bilibili API baseUrl (must not contain embedded credentials): ' + url.host, 'BILIBILI_BAD_REQUEST')
  }
  if (url.search.length > 0) {
    throw new BilibiliError('invalid bilibili API baseUrl (must not contain query parameters): ' + url.origin + url.pathname, 'BILIBILI_BAD_REQUEST')
  }
  return url
}

/**
 * Normalize an API baseUrl into a canonical host+path key for state isolation
 * (lowercased host, default port stripped, hash removed, trailing slashes stripped).
 */
export function normalizeBaseUrlHostKey(baseUrl: string): string {
  const trimmed = baseUrl.trim()
  try {
    const parsed = new URL(trimmed)
    return parsed.origin + parsed.pathname.replace(/\/+$/, '')
  } catch {
    return trimmed.replace(/\/+$/, '')
  }
}

/**
 * Join baseUrl and an API path while preserving any reverse-proxy path prefix
 * (e.g. `https://proxy.example/bili` + `/x/web-interface/view`).
 * For WBI-signed requests (`w_rid` present), spaces are encoded as `%20` via
 * `encodeURIComponent` so the wire query matches the signature byte-for-byte.
 */
export function buildApiUrl(
  baseUrl: string,
  path: string,
  params: Readonly<Record<string, string | number>>,
): URL {
  const url = validateApiBaseUrl(baseUrl)
  const normalizedPath = path.startsWith('/') ? path : '/' + path
  url.pathname = url.pathname.replace(/\/+$/, '') + normalizedPath
  url.hash = ''
  url.search = ''
  if (Object.prototype.hasOwnProperty.call(params, 'w_rid')) {
    const encoded = Object.entries(params)
      .map(([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(String(value)))
      .join('&')
    if (encoded.length > 0) url.search = '?' + encoded
  } else {
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))
  }
  return url
}

const RETRYABLE_NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EPIPE',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
])

/** TLS certificate verification codes emitted when a proxy/antivirus re-signs HTTPS. */
export const TLS_INTERCEPTION_CODES: ReadonlySet<string> = new Set([
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_GET_ISSUER_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
])

/** Slice text to at most maxChars UTF-16 code units without splitting a surrogate pair. */
export function safeSlice(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  if (text.length <= maxChars) return text
  const last = text.charCodeAt(maxChars - 1)
  if (last >= 0xd800 && last <= 0xdbff) return text.slice(0, maxChars - 1)
  return text.slice(0, maxChars)
}

/** Standard HTTP redirect status codes (excludes 304 Not Modified and 300 Multiple Choices). */
export function isRedirectStatus(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308
}

/** Safely cancel an unread response body without leaking unhandled rejections. */
export function cancelBody(response: Response): void {
  void response.body?.cancel().catch(() => undefined)
}

function stripBracketsAndTrailingDot(hostname: string): string {
  let host = hostname.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1)
  }
  while (host.endsWith('.')) host = host.slice(0, -1)
  return host
}

/** Return true when hostname points to a local loopback interface (localhost, 127.0.0.0/8, ::1). */
export function isLoopbackHostname(hostname: string): boolean {
  const host = stripBracketsAndTrailingDot(hostname)
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true
  if (/^127(?:\.\d{1,3}){3}$/.test(host)) {
    return host.split('.').every(part => Number(part) >= 0 && Number(part) <= 255)
  }
  return false
}

/**
 * Only attach credentials (Cookie / Authorization) to HTTPS URLs, or explicit
 * local HTTP loopback URLs used by local test/proxy servers.
 */
export function isCredentialSafeUrl(url: URL): boolean {
  return url.protocol === 'https:' || (url.protocol === 'http:' && isLoopbackHostname(url.hostname))
}

function isIpOrPrivateHostname(hostname: string): boolean {
  const host = stripBracketsAndTrailingDot(hostname)
  if (host.length === 0) return true
  if (isIP(host) !== 0) return true
  // Reject integer / hex / octal IPv4 literal variants (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^(?:\d+|0x[0-9a-f]+)(?:\.(?:\d+|0x[0-9a-f]+)){0,3}$/i.test(host)) return true
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.home.arpa')
  ) {
    return true
  }
  return false
}

/**
 * Normalize and validate one custom `allowedMediaHosts` domain suffix:
 * strips optional leading `*.` / `.` and trailing `.`, and rejects single-label
 * TLDs (e.g. `com`), wildcards in the middle, IP literals, and private hosts.
 */
export function normalizeAllowedMediaHost(rawSuffix: string): string | undefined {
  let suffix = rawSuffix.trim().toLowerCase()
  if (suffix.startsWith('*.')) suffix = suffix.slice(2)
  while (suffix.startsWith('.')) suffix = suffix.slice(1)
  suffix = stripBracketsAndTrailingDot(suffix)
  if (suffix.length === 0 || !suffix.includes('.')) return undefined
  if (suffix.includes('..') || !/^[a-z0-9.-]+$/.test(suffix)) return undefined
  const labels = suffix.split('.')
  if (labels.some(label => label.length === 0 || label.startsWith('-') || label.endsWith('-'))) return undefined
  if (isIpOrPrivateHostname(suffix)) return undefined
  return suffix
}

function matchesHostAllowlist(hostname: string, allowlist: readonly string[]): boolean {
  const host = stripBracketsAndTrailingDot(hostname)
  for (const rawSuffix of allowlist) {
    const suffix = normalizeAllowedMediaHost(rawSuffix)
    if (suffix === undefined) continue
    if (host === suffix || host.endsWith('.' + suffix)) return true
  }
  return false
}

function matchesBuiltInMediaHost(hostname: string): boolean {
  const host = stripBracketsAndTrailingDot(hostname)
  if (BILIBILI_ALLOWED_AKAMAI_HOST_PATTERN.test(host)) return true
  return matchesHostAllowlist(host, BILIBILI_ALLOWED_MEDIA_HOST_SUFFIXES)
}

/**
 * Validate a Bilibili media/subtitle/stream URL against SSRF and protocol downgrade:
 * - Normalizes protocol-relative `//...` to `https://...`;
 * - Rejects embedded userinfo, IP literals, and loopback/private/link-local hostnames;
 * - Requires hostname to match official Bilibili media/CDN domains (or explicit `allowedMediaHosts`);
 * - Automatically upgrades default-port `http:` URLs on allowlisted hosts to `https:` (refusing non-default `http:` ports and non-HTTP schemes).
 * Pass `{ allowUntrustedMediaHosts: true }` only in local tests.
 */
export function assertAllowedMediaUrl(rawUrl: string, options: MediaUrlCheckOptions = {}): URL {
  const trimmed = rawUrl.trim()
  if (trimmed.length === 0) {
    throw new BilibiliError('bilibili media URL must be a non-empty string', 'BILIBILI_BAD_REQUEST')
  }
  const normalized = trimmed.startsWith('//') ? 'https:' + trimmed : trimmed
  let parsed: URL
  try {
    parsed = new URL(normalized)
  } catch (cause: unknown) {
    throw new BilibiliError('bilibili media URL is invalid: ' + trimmed, 'BILIBILI_BAD_REQUEST', { cause })
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new BilibiliError('bilibili refused media URL containing embedded credentials', 'BILIBILI_BAD_REQUEST')
  }
  if (options.allowUntrustedMediaHosts === true) {
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new BilibiliError('bilibili refused non-HTTP(S) media URL (' + parsed.protocol + ')', 'BILIBILI_BAD_REQUEST')
    }
    return parsed
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new BilibiliError('bilibili refused non-HTTPS media URL (' + parsed.protocol + ')', 'BILIBILI_BAD_REQUEST')
  }
  if (isIpOrPrivateHostname(parsed.hostname)) {
    throw new BilibiliError('bilibili refused IP or private/loopback media URL (' + parsed.hostname + ')', 'BILIBILI_BAD_REQUEST')
  }
  const extraAllowed = options.allowedMediaHosts !== undefined && options.allowedMediaHosts.length > 0
    ? options.allowedMediaHosts
    : undefined
  if (!matchesBuiltInMediaHost(parsed.hostname) && (extraAllowed === undefined || !matchesHostAllowlist(parsed.hostname, extraAllowed))) {
    throw new BilibiliError('bilibili refused untrusted media host (' + parsed.hostname + ')', 'BILIBILI_BAD_REQUEST')
  }
  if (parsed.protocol === 'http:') {
    if (parsed.port !== '' && parsed.port !== '80') {
      throw new BilibiliError('bilibili refused non-HTTPS media URL on non-default port (' + parsed.host + ')', 'BILIBILI_BAD_REQUEST')
    }
    // 规范升级白名单内官方媒体域名的明文 http URL 至 https（如 /view 封面 http://i0.hdslb.com/...）
    parsed.protocol = 'https:'
    parsed.port = ''
  }
  return parsed
}

/**
 * Stream a Response body into a Uint8Array while enforcing a hard byte ceiling
 * (checks Content-Length upfront and cancels the underlying stream immediately
 * upon overflow).
 */
export async function readResponseBytesWithLimit(
  response: Response,
  maxBytes: number,
  target: string | URL,
  label: string,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const rawLen = response.headers.get('content-length')
  if (rawLen !== null && rawLen.trim().length > 0) {
    const declaredLen = Number(rawLen)
    if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
      cancelBody(response)
      throw new BilibiliError(
        `${label}: response size (${declaredLen} bytes) exceeded the ${maxBytes}-byte limit`,
        'BILIBILI_BAD_RESPONSE',
      )
    }
  }
  if (response.body === null) {
    let buf: Uint8Array
    try {
      buf = new Uint8Array(await response.arrayBuffer())
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      throw requestFailure(cause, target, label)
    }
    if (buf.byteLength > maxBytes) {
      throw new BilibiliError(
        `${label}: response size (${buf.byteLength} bytes) exceeded the ${maxBytes}-byte limit`,
        'BILIBILI_BAD_RESPONSE',
      )
    }
    return buf
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  let finished = false
  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>
      try {
        chunk = await reader.read()
      } catch (cause: unknown) {
        if (signal?.aborted === true) throw cause
        throw requestFailure(cause, target, label)
      }
      if (chunk.done) {
        finished = true
        break
      }
      const value = chunk.value
      if (value === undefined) continue
      received += value.byteLength
      if (received > maxBytes) {
        throw new BilibiliError(
          `${label}: response stream exceeded the ${maxBytes}-byte limit`,
          'BILIBILI_BAD_RESPONSE',
        )
      }
      chunks.push(value)
    }
  } finally {
    if (!finished) await reader.cancel().catch(() => undefined)
  }
  const merged = new Uint8Array(received)
  let offset = 0
  for (const part of chunks) {
    merged.set(part, offset)
    offset += part.byteLength
  }
  return merged
}

/** Stream a Response body as UTF-8 text with a hard byte ceiling. */
export async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number,
  target: string | URL,
  label: string,
  signal?: AbortSignal,
): Promise<string> {
  const bytes = await readResponseBytesWithLimit(response, maxBytes, target, label, signal)
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
}

function networkCauseCode(cause: unknown): string | undefined {
  if (typeof cause !== 'object' || cause === null) return undefined
  const wrapped = cause as Record<string, unknown>
  const inner = typeof wrapped.cause === 'object' && wrapped.cause !== null ? wrapped.cause as Record<string, unknown> : undefined
  const code = inner?.code ?? wrapped.code
  return typeof code === 'string' && code.length > 0 ? code : undefined
}

function targetHost(target: string | URL): string {
  if (target instanceof URL) return target.host
  try {
    return new URL(target).host
  } catch {
    return target
  }
}

/**
 * Convert a transport-layer failure into a structured BilibiliError, surfacing
 * TLS middlebox interception as `BILIBILI_TLS_UNTRUSTED` and appending the
 * underlying error code (e.g. `[ECONNREFUSED]`) on general network failures.
 */
export function requestFailure(cause: unknown, target: string | URL, label = 'bilibili request failed'): BilibiliError {
  const code = networkCauseCode(cause)
  if (code !== undefined && TLS_INTERCEPTION_CODES.has(code)) {
    return new BilibiliError(
      label + ': the HTTPS connection to ' + targetHost(target) + ' was intercepted (' + code + '). ' +
      'A proxy, antivirus scanner, or a local accelerator is re-signing the connection with its own root certificate, ' +
      'and this runtime trusts only its built-in CA list, not the OS certificate store. ' +
      'Either start the runtime with NODE_EXTRA_CA_CERTS pointing at the exported PEM or NODE_OPTIONS=--use-system-ca ' +
      '(never put NODE_OPTIONS or NODE_EXTRA_CA_CERTS in ~/.dsh/.env), or point baseUrl (or BILIBILI_BASE_URL) at an endpoint you control.',
      'BILIBILI_TLS_UNTRUSTED',
      { cause },
    )
  }
  const detail = code === undefined ? String(cause) : String(cause) + ' [' + code + ']'
  return new BilibiliError(label + ': ' + detail, 'BILIBILI_REQUEST_FAILED', { cause })
}

/** Abort-aware delay helper; rejects immediately with `signal.reason` when aborted. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    return signal?.aborted === true ? Promise.reject(signal.reason) : Promise.resolve()
  }
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason)
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Execute one idempotent GET with a per-attempt timeout and one short backoff
 * retry on transient socket failures. Caller cancellation aborts immediately.
 */
export async function fetchWithRetry(
  url: string | URL,
  init: Omit<RequestInit, 'signal'>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    const signals: AbortSignal[] = []
    if (signal !== undefined) signals.push(signal)
    signals.push(AbortSignal.timeout(timeoutMs))
    try {
      return await fetch(url, { ...init, signal: AbortSignal.any(signals) })
    } catch (cause: unknown) {
      if (signal?.aborted === true) throw cause
      lastError = cause
      const code = networkCauseCode(cause)
      if (attempt === 0 && code !== undefined && RETRYABLE_NETWORK_CODES.has(code)) {
        await sleep(300, signal)
        continue
      }
      throw cause
    }
  }
  throw lastError
}

interface CoalescedState<T> {
  readonly promise: Promise<T>
  readonly controller: AbortController
  waiters: number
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
export class CoalescedTask<T> {
  private inflight: CoalescedState<T> | undefined

  /** Whether an in-flight shared execution is currently active. */
  get active(): boolean {
    return this.inflight !== undefined
  }

  run(factory: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted === true) {
      return Promise.reject(signal.reason)
    }
    let state = this.inflight
    if (state === undefined) {
      const controller = new AbortController()
      // Defer factory start to a microtask so every synchronous caller registers
      // its waiter count and AbortSignal listener before factory runs.
      const promise = Promise.resolve().then(() => {
        if (controller.signal.aborted) throw controller.signal.reason
        return factory(controller.signal)
      })
      state = { promise, controller, waiters: 0 }
      this.inflight = state
      const current = state
      // Clear slot on settlement and swallow orphan rejections when all callers abort early.
      const cleanup = (): void => {
        if (this.inflight === current) this.inflight = undefined
      }
      promise.then(cleanup, cleanup)
    }
    const active = state
    active.waiters += 1
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const releaseWaiter = (): void => {
        if (settled) return
        settled = true
        active.waiters -= 1
      }
      const onAbort = (): void => {
        if (settled) return
        releaseWaiter()
        if (active.waiters === 0) {
          if (this.inflight === active) this.inflight = undefined
          active.controller.abort(signal?.reason)
        }
        reject(signal?.reason)
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      active.promise.then(
        (value) => {
          signal?.removeEventListener('abort', onAbort)
          if (settled) return
          releaseWaiter()
          resolve(value)
        },
        (error: unknown) => {
          signal?.removeEventListener('abort', onAbort)
          if (settled) return
          releaseWaiter()
          reject(error)
        },
      )
    })
  }
}

/**
 * Bounded in-memory LRU cache with per-entry TTL.
 * Accessing an unexpired entry refreshes its recency to the tail of the Map.
 */
export class TtlLruCache<K, V> {
  private readonly entries = new Map<K, { value: V; fetchedAt: number }>()
  private readonly maxEntries: number
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(maxEntries: number, ttlMs: number, now: () => number = Date.now) {
    this.maxEntries = Number.isFinite(maxEntries) ? Math.max(1, Math.trunc(maxEntries)) : 1
    this.ttlMs = Number.isFinite(ttlMs) ? Math.max(0, ttlMs) : 0
    this.now = now
  }

  get size(): number {
    return this.entries.size
  }

  get(key: K): V | undefined {
    if (this.ttlMs <= 0) return undefined
    const entry = this.entries.get(key)
    if (entry === undefined) return undefined
    const age = this.now() - entry.fetchedAt
    if (age < 0 || age >= this.ttlMs) {
      this.entries.delete(key)
      return undefined
    }
    this.entries.delete(key)
    this.entries.set(key, entry)
    return entry.value
  }

  set(key: K, value: V): void {
    if (this.ttlMs <= 0) return
    if (this.entries.has(key)) {
      this.entries.delete(key)
    } else if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest !== undefined) this.entries.delete(oldest)
    }
    this.entries.set(key, { value, fetchedAt: this.now() })
  }

  delete(key: K): boolean {
    return this.entries.delete(key)
  }

  clear(): void {
    this.entries.clear()
  }
}

/**
 * Per-key Promise coalescing that preserves CoalescedTask's caller-isolated
 * AbortSignal semantics and cleans up idle key slots automatically.
 */
export class KeyedCoalescedTasks<K, V> {
  private readonly tasks = new Map<K, CoalescedTask<V>>()

  run(key: K, factory: (signal: AbortSignal) => Promise<V>, signal?: AbortSignal): Promise<V> {
    let task = this.tasks.get(key)
    if (task === undefined) {
      task = new CoalescedTask<V>()
      this.tasks.set(key, task)
    }
    const current = task
    const cleanup = (): void => {
      if (!current.active && this.tasks.get(key) === current) {
        this.tasks.delete(key)
      }
    }
    return current.run(factory, signal).finally(cleanup)
  }
}

/**
 * Bounded FIFO async semaphore with AbortSignal-aware queueing so cancelled
 * waiters leave the queue cleanly without leaking concurrency slots.
 */
export class AsyncSemaphore {
  private readonly max: number
  private active = 0
  private readonly waiters: Array<{
    readonly grant: () => void
    cancelled: boolean
  }> = []

  constructor(max: number) {
    this.max = Number.isFinite(max) ? Math.max(1, Math.trunc(max)) : 1
  }

  get inUse(): number {
    return this.active
  }

  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted === true) {
      return Promise.reject(signal.reason ?? Object.assign(new Error('operation aborted'), { name: 'AbortError' }))
    }
    const makeRelease = (): (() => void) => {
      let released = false
      return () => {
        if (released) return
        released = true
        this.active -= 1
        while (this.waiters.length > 0) {
          const next = this.waiters.shift()!
          if (!next.cancelled) {
            this.active += 1
            next.grant()
            return
          }
        }
      }
    }
    if (this.active < this.max) {
      this.active += 1
      return Promise.resolve(makeRelease())
    }
    return new Promise<() => void>((resolve, reject) => {
      const entry = {
        cancelled: false,
        grant: () => {
          signal?.removeEventListener('abort', onAbort)
          resolve(makeRelease())
        },
      }
      const onAbort = (): void => {
        if (entry.cancelled) return
        entry.cancelled = true
        const idx = this.waiters.indexOf(entry)
        if (idx !== -1) this.waiters.splice(idx, 1)
        reject(signal?.reason ?? Object.assign(new Error('operation aborted'), { name: 'AbortError' }))
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      this.waiters.push(entry)
    })
  }
}
